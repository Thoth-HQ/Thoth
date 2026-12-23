package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/router"
)

type healthyDB struct{}

func (healthyDB) Ping(context.Context) error { return nil }

func TestRouterMetrics(t *testing.T) {
	m := inframetrics.New()
	accounts := applicationaccount.New(nil, nil, nil, false)
	r := interfaceshttprouter.NewRouter(healthyDB{}, nil, accounts, nil, nil, m, slog.New(slog.DiscardHandler)).(chi.Router)
	r.Get("/panic/{id}", func(http.ResponseWriter, *http.Request) { panic("test") })
	r.Get("/empty", func(http.ResponseWriter, *http.Request) {})
	request := func(method, path, body string, status int) {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body)))
		if w.Code != status || w.Header().Get("X-Request-Id") == "" {
			t.Fatalf("%s %s: got %d, want %d with request ID", method, path, w.Code, status)
		}
	}
	request("GET", "/metrics", "", 404)
	request("GET", "/api/health?query=private", "", 200)
	request("GET", "/api/home", "", 401)
	request("GET", "/panic/private-id", "", 500)
	request("GET", "/empty", "", 200)
	body := `{"email":"private@example.invalid","password":"` + strings.Repeat("x", domainaccount.MaxPasswordBytes+1) + `"}`
	for range 10 {
		request("POST", "/api/auth/login", body, 401)
	}
	request("POST", "/api/auth/login", body, 429)

	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	text := w.Body.String()
	for _, line := range []string{
		`thoth_http_requests_total{method="GET",route="unmatched",status_class="4xx"} 1`,
		`thoth_http_requests_total{method="GET",route="/api/health",status_class="2xx"} 1`,
		`thoth_http_requests_total{method="POST",route="/api/auth/login",status_class="4xx"} 11`,
		`thoth_http_requests_total{method="GET",route="/api/home",status_class="4xx"} 1`,
		`thoth_http_requests_total{method="GET",route="/panic/{id}",status_class="5xx"} 1`,
		`thoth_http_requests_total{method="GET",route="/empty",status_class="2xx"} 1`,
		`thoth_auth_login_total{outcome="invalid"} 10`,
		`thoth_auth_rate_limited_total{scope="login_email"} 1`,
		"thoth_http_panics_total 1", "thoth_http_requests_in_flight 0",
	} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing %s", line)
		}
	}
	if strings.Contains(text, "private") {
		t.Error("raw request data in metrics")
	}
}

func checkMetrics(t *testing.T, m *inframetrics.Metrics, lines ...string) {
	t.Helper()
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	for _, line := range lines {
		if !strings.Contains(w.Body.String(), "\n"+line+"\n") {
			t.Errorf("missing %s", line)
		}
	}
}

func TestStudyMutationMetrics(t *testing.T) {
	pool := testPool(t)
	m := inframetrics.New()
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, ""), infrastudy.NewProgress(pool), domainsrs.New(), time.UTC)
	server := httptest.NewServer(interfaceshttprouter.NewRouter(pool, tokens, accounts, study, nil, m))
	t.Cleanup(server.Close)
	c := client{pool: pool, server: server}.register(t, rand.Text())
	var id int64
	check(t, pool.QueryRow(t.Context(), "SELECT id FROM words WHERE lemma='fiets'").Scan(&id))
	graduate := fmt.Sprintf(`{"word_id":%d,"had_errors":false}`, id)
	review := fmt.Sprintf(`{"word_id":%d,"rating":"good"}`, id)
	for _, tc := range []struct{ event, path, body string }{
		{"learn_graduate", "learn/graduate", graduate},
		{"review_submit", "review/submit", review},
		{"sprint_finish", "practice/sprint/finish", `{"total":3,"correct":2,"duration_ms":1500}`},
		{"practice_attempt", "practice/attempts", `{"target_kind":"grammar","target_key":"grammar:v2","skill":"word_order","exercise_type":"token_order","prompt_hash":"p","correct":true}`},
	} {
		if tc.event == "review_submit" {
			c.due(t, id)
		}
		c.key = tc.event
		for range 2 {
			var result json.RawMessage
			c.request(t, "POST", tc.path, tc.body, 200, &result)
			if strings.Contains(strings.ToLower(string(result)), "replayed") {
				t.Fatalf("internal replay flag exposed by %s", tc.path)
			}
		}
		checkMetrics(t, m, `thoth_study_events_total{event="`+tc.event+`"} 1`,
			`thoth_study_replays_total{event="`+tc.event+`"} 1`)
	}
	c.key = ""
	var result json.RawMessage
	c.request(t, "POST", "learn/graduate", graduate, 200, &result)
	c.request(t, "POST", "review/submit", review, 200, &result)
	checkMetrics(t, m,
		`thoth_study_events_total{event="learn_graduate"} 1`, `thoth_study_replays_total{event="learn_graduate"} 2`,
		`thoth_study_events_total{event="review_submit"} 1`, `thoth_study_replays_total{event="review_submit"} 2`)
}

type audioRepo struct{ domaindictionary.Repository }

func (audioRepo) FindWordAudio(_ context.Context, lemma string) (string, error) {
	if lemma == "dbfailure" {
		return "", errors.New("database unavailable")
	}
	return "", domaindictionary.ErrNotFound
}

type audioTransport struct{ calls atomic.Int32 }

func (a *audioTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	defer func() { _ = req.Body.Close() }()
	a.calls.Add(1)
	time.Sleep(time.Second)
	w := httptest.NewRecorder()
	_, _ = w.WriteString("audio")
	return w.Result(), nil
}

func TestLookupAudioSingleflightMetrics(t *testing.T) {
	m := inframetrics.New()
	transport := &audioTransport{}
	previous := http.DefaultTransport
	http.DefaultTransport = transport
	defer func() { http.DefaultTransport = previous }()
	provider := infratts.NewAzureProvider(rand.Text(), "westeurope", "").WithMetrics(m)
	dictionary := applicationdictionary.New(audioRepo{}, infratts.NewLocalAudioStore(t.TempDir()), provider)
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(nil, nil, tokens, false)
	router := interfaceshttprouter.NewRouter(healthyDB{}, tokens, accounts, nil, dictionary, m, slog.New(slog.DiscardHandler))
	synctest.Test(t, func(t *testing.T) {
		token, err := tokens.Issue(domainaccount.User{ID: 1, Role: "user"})
		check(t, err)
		lookup := func(word string, status int) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/tts/lookup?word="+word, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != status || status == 200 && !strings.Contains(w.Body.String(), `"cached":false`) {
				t.Errorf("unexpected audio lookup response, status %d", w.Code)
			}
		}
		var wg sync.WaitGroup
		for range 5 {
			wg.Go(func() { lookup("huis", 200) })
		}
		wg.Wait()
		lookup("dbfailure", 500)
	})
	if got := transport.calls.Load(); got != 1 {
		t.Fatalf("got %d synthesis requests", got)
	}
	checkMetrics(t, m, `thoth_upstream_requests_total{outcome="ok",provider="azure_tts"} 1`,
		`thoth_tts_syntheses_total{outcome="ok"} 1`, `thoth_tts_syntheses_total{outcome="error"} 0`)
}

func TestRouterRateLimits(t *testing.T) {
	pool := testPool(t)
	m := inframetrics.New()
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, ""), infrastudy.NewProgress(pool), domainsrs.New(), time.UTC)
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	r := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, m, slog.New(slog.DiscardHandler))
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)
	u1 := client{pool: pool, server: server}.register(t, rand.Text()).token
	u2 := client{pool: pool, server: server}.register(t, rand.Text()).token
	do := func(path, bearer string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		req.RemoteAddr = "203.0.113.10:4321"
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	for range 120 {
		if w := do("/api/home", "invalid.token"); w.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 before limit, got %d", w.Code)
		}
	}
	if w := do("/api/home", "invalid.token"); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After on invalid JWT flood, got %d", w.Code)
	}
	if w := do("/api/home", u1); w.Code != http.StatusOK {
		t.Fatalf("valid token blocked by auth_fail_ip: got %d", w.Code)
	}
	for range 10 {
		if w := do("/api/export", u1); w.Code != http.StatusOK {
			t.Fatalf("expected 200 on export, got %d", w.Code)
		}
	}
	if w := do("/api/export", u1); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 on export limit, got %d", w.Code)
	}
	if w := do("/api/export", u2); w.Code != http.StatusOK {
		t.Fatalf("other user export impacted: got %d", w.Code)
	}
	for range 30 {
		if w := do("/api/tts/lookup?word=fiets", u1); w.Code != http.StatusOK {
			t.Fatalf("expected 200 on tts, got %d", w.Code)
		}
	}
	if w := do("/api/tts/lookup?word=fiets", u1); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 on tts limit, got %d", w.Code)
	}
	for range 60 {
		if w := do("/api/dictionary/search?q=fiets", u1); w.Code != http.StatusOK {
			t.Fatalf("expected 200 on search, got %d", w.Code)
		}
	}
	if w := do("/api/dictionary/search?q=fiets", u1); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 on search limit, got %d", w.Code)
	}
	checkMetrics(t, m,
		`thoth_auth_rate_limited_total{scope="auth_fail_ip"} 1`,
		`thoth_api_rate_limited_total{scope="user_export"} 1`,
		`thoth_api_rate_limited_total{scope="user_tts"} 1`,
		`thoth_api_rate_limited_total{scope="user_search"} 1`,
	)
}
