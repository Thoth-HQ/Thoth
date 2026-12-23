package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/domain/srs"
	images "thoth/backend/internal/infra/capture"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/persistence/account"
	captures "thoth/backend/internal/infra/persistence/capture"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/account"
	"thoth/backend/internal/interfaces/http/router"
)

type countingTTS struct {
	calls atomic.Int32
}

func (c *countingTTS) Synthesize(context.Context, string) ([]byte, error) {
	c.calls.Add(1)
	return []byte("synthesized"), nil
}

type enabledVision struct{}

func (enabledVision) Enabled() bool { return true }
func (enabledVision) Analyze(context.Context, []byte) (d.Analysis, error) {
	return d.Analysis{}, nil
}

func TestRouterDemoSandbox(t *testing.T) {
	pool := testPool(t)
	ctx := t.Context()
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)

	// Disabled demo returns demo_enabled=false and 404 on POST /api/auth/demo.
	disabled := startWithPool(t, false, pool)
	var health map[string]any
	disabled.request(t, "GET", "health", "", 200, &health)
	if health["demo_enabled"] != false {
		t.Fatalf("expected demo_enabled=false, got %+v", health)
	}
	disabled.request(t, "POST", "auth/demo", "", 404, nil)

	// Enabled demo setup with fake clock and counting TTS / enabled Vision.
	now := time.Now().UTC().Truncate(time.Second)
	m := inframetrics.New()
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	demoEmail := "demo-router-" + strings.ToLower(rand.Text()) + "@example.invalid"
	demoStore := infraaccount.NewDemo(pool, domainsrs.New(), loc)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true).
		WithClock(func() time.Time { return now }).
		WithDemo(demoStore, demoEmail, 15*time.Minute)
	check(t, accounts.EnsureDemoUser(ctx))
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, accounts.DemoUserID())
	})

	studySvc := applicationstudy.New(infrastudy.NewCatalog(pool, t.TempDir()), infrastudy.NewProgress(pool), domainsrs.New(), loc)
	ttsFake := &countingTTS{}
	dictSvc := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), ttsFake)
	capSvc := applicationcapture.New(captures.New(pool), images.NewLocalImageStore(t.TempDir()), enabledVision{}, 10, 50, loc)
	r := interfaceshttprouter.NewRouter(pool, tokens, accounts, studySvc, dictSvc, capSvc, m, slog.New(slog.DiscardHandler))
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	normal := client{pool: pool, server: server}.register(t, rand.Text())
	health = nil
	normal.request(t, "GET", "health", "", 200, &health)
	if health["demo_enabled"] != true {
		t.Fatalf("expected demo_enabled=true, got %+v", health)
	}

	// Demo email cannot authenticate with a password.
	normal.request(t, "POST", "auth/login", `{"email":"`+demoEmail+`","password":"WrongPassword123!"}`, 401, nil)

	// One-click demo login returns a populated golden state.
	var demoAuth interfaceshttpaccount.DemoAuthResult
	client{server: server}.request(t, "POST", "auth/demo", "", 200, &demoAuth)
	if !demoAuth.User.IsDemo || demoAuth.Token == "" || demoAuth.User.ID != accounts.DemoUserID() {
		t.Fatalf("unexpected demo auth: %+v", demoAuth)
	}
	demo := client{pool: pool, server: server, token: demoAuth.Token, id: demoAuth.User.ID, email: demoAuth.User.Email}

	var home struct {
		LearnRemaining int  `json:"learn_remaining"`
		ReviewDue      int  `json:"review_due"`
		StreakDays     int  `json:"streak_days"`
		CheckedInToday bool `json:"checked_in_today"`
	}
	demo.request(t, "GET", "home", "", 200, &home)
	if home.LearnRemaining == 0 || home.ReviewDue == 0 || home.StreakDays != 4 || home.CheckedInToday {
		t.Fatalf("unexpected demo home: %+v", home)
	}

	var mistakes struct {
		Total int `json:"total"`
	}
	demo.request(t, "GET", "practice/mistakes", "", 200, &mistakes)
	if mistakes.Total == 0 {
		t.Fatal("expected seeded demo mistakes")
	}
	var notes struct {
		Total int `json:"total"`
	}
	demo.request(t, "GET", "notes", "", 200, &notes)
	if notes.Total == 0 {
		t.Fatal("expected seeded demo notes")
	}
	var sents struct {
		Total int `json:"total"`
	}
	demo.request(t, "GET", "sentences", "", 200, &sents)
	if sents.Total == 0 {
		t.Fatal("expected seeded demo sentences")
	}

	// Capture upload, Vision enhance, and uncached TTS are blocked in demo mode.
	var caps map[string]any
	demo.request(t, "GET", "captures/capabilities", "", 200, &caps)
	if caps["vision_enabled"] != false || caps["daily_limit"] != float64(0) || caps["remaining_today"] != float64(0) {
		t.Fatalf("expected vision disabled in demo mode, got %+v", caps)
	}
	var demoErr map[string]string
	demo.request(t, "POST", "captures", "", 403, &demoErr)
	if demoErr["error"] != "Unavailable in demo mode" {
		t.Fatalf("unexpected capture block payload: %+v", demoErr)
	}
	demoErr = nil
	demo.request(t, "POST", "captures/1/enhance", "", 403, &demoErr)
	if demoErr["error"] != "Unavailable in demo mode" {
		t.Fatalf("unexpected enhance block payload: %+v", demoErr)
	}

	var wordAudio struct {
		Available bool   `json:"available"`
		Cached    bool   `json:"cached"`
		AudioURL  string `json:"audio_url"`
	}
	demo.request(t, "GET", "tts/lookup?word=fiets", "", 200, &wordAudio)
	if !wordAudio.Available || !wordAudio.Cached || wordAudio.AudioURL == "" {
		t.Fatalf("expected existing word audio for fiets, got %+v", wordAudio)
	}
	var missAudio struct {
		Available bool `json:"available"`
	}
	demo.request(t, "GET", "tts/lookup?word=lopen", "", 200, &missAudio)
	if missAudio.Available || ttsFake.calls.Load() != 0 {
		t.Fatalf("expected uncached demo TTS skipped without synthesis: %+v calls=%d", missAudio, ttsFake.calls.Load())
	}

	// Normal user cannot call /api/demo/reset.
	demoErr = nil
	normal.request(t, "POST", "demo/reset", "{}", 403, &demoErr)
	if demoErr["error"] != "Unavailable in demo mode" {
		t.Fatalf("unexpected normal reset block payload: %+v", demoErr)
	}

	// Mutate demo user with a custom deck; verify within idle window keeps it, manual reset clears it,
	// and idle timeout auto-resets it.
	var customDeck struct {
		ID int64 `json:"id"`
	}
	demo.request(t, "POST", "decks", `{"name":"Temp Demo Deck"}`, 201, &customDeck)
	now = now.Add(5 * time.Minute)
	var noReset interfaceshttpaccount.DemoAuthResult
	client{server: server}.request(t, "POST", "auth/demo", "", 200, &noReset)
	if noReset.Reset {
		t.Fatal("did not expect reset within idle window")
	}

	var resetRes map[string]bool
	demo.request(t, "POST", "demo/reset", "{}", 200, &resetRes)
	if !resetRes["reset"] {
		t.Fatalf("expected reset=true, got %+v", resetRes)
	}
	var decksResp struct {
		Decks []struct {
			Name string `json:"name"`
		} `json:"decks"`
	}
	demo.request(t, "GET", "decks", "", 200, &decksResp)
	for _, deck := range decksResp.Decks {
		if deck.Name == "Temp Demo Deck" {
			t.Fatal("custom deck survived manual demo reset")
		}
	}

	// Create another custom deck, advance past idle window, and verify auto-reset.
	demo.request(t, "POST", "decks", `{"name":"Stale Demo Deck"}`, 201, &customDeck)
	now = now.Add(16 * time.Minute)
	var autoReset interfaceshttpaccount.DemoAuthResult
	client{server: server}.request(t, "POST", "auth/demo", "", 200, &autoReset)
	if !autoReset.Reset {
		t.Fatal("expected auto-reset after idle timeout")
	}
	demo.request(t, "GET", "decks", "", 200, &decksResp)
	for _, deck := range decksResp.Decks {
		if deck.Name == "Stale Demo Deck" {
			t.Fatal("custom deck survived idle auto-reset")
		}
	}

	// Verify rate limits on /api/demo/reset (10/min) and /api/auth/demo (30/min).
	doReset := func() int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/demo/reset", strings.NewReader("{}"))
		req.RemoteAddr = "198.51.100.55:1234"
		req.Header.Set("Authorization", "Bearer "+demo.token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	// Earlier manual reset already consumed 1 slot of demo_reset for this user.
	for range 9 {
		if code := doReset(); code != http.StatusOK {
			t.Fatalf("expected 200 before demo_reset limit, got %d", code)
		}
	}
	if code := doReset(); code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on demo_reset limit, got %d", code)
	}

	doDemoLogin := func() int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/demo", nil)
		req.RemoteAddr = "198.51.100.77:1234"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	for range 30 {
		if code := doDemoLogin(); code != http.StatusOK {
			t.Fatalf("expected 200 before demo_ip limit, got %d", code)
		}
	}
	if code := doDemoLogin(); code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on demo_ip limit, got %d", code)
	}

	// Ensure metrics counters incremented without leaking sensitive labels.
	mw := httptest.NewRecorder()
	m.Handler().ServeHTTP(mw, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	metricsBody := mw.Body.String()
	for _, want := range []string{
		`thoth_auth_rate_limited_total{scope="demo_ip"} 1`,
		`thoth_api_rate_limited_total{scope="demo_reset"} 1`,
	} {
		if !strings.Contains(metricsBody, want+"\n") {
			t.Errorf("missing metric %s", want)
		}
	}
	_ = json.Valid
}
