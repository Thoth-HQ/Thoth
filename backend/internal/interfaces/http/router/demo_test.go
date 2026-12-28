package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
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
	"thoth/backend/internal/application/studio"
	"thoth/backend/internal/application/study"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/domain/srs"
	images "thoth/backend/internal/infra/capture"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/admin"
	captures "thoth/backend/internal/infra/persistence/capture"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/studio"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/studio"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/account"
	"thoth/backend/internal/interfaces/http/router"
	"thoth/backend/internal/testdb"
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
	pool := testdb.Fresh(t)
	_, seedErr := infraadmin.New(pool).SeedStarter(t.Context(), true)
	check(t, seedErr)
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
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, false).
		WithClock(func() time.Time { return now }).
		WithDemo(demoStore, demoEmail)
	check(t, accounts.EnsureDemoUser(ctx))
	studySvc := applicationstudy.New(infrastudy.NewCatalog(pool, t.TempDir()), infrastudy.NewProgress(pool), domainsrs.New(), loc)
	ttsFake := &countingTTS{}
	dictSvc := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), ttsFake)
	capSvc := applicationcapture.New(captures.New(pool), images.SanitizeImage, enabledVision{}, 10, loc)
	studio := applicationstudio.New(infrapersistencestudio.New(pool), nil, infrastudio.NewCache(), true)
	r := interfaceshttprouter.NewRouter(pool, tokens, accounts, studySvc, dictSvc, capSvc, studio, m, slog.New(slog.DiscardHandler))
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	guest := client{pool: pool, server: server}
	health = nil
	guest.request(t, "GET", "health", "", 200, &health)
	if health["allow_registration"] != false || health["demo_enabled"] != true {
		t.Fatalf("expected demo_enabled=true, got %+v", health)
	}

	// Demo email cannot authenticate with a password.
	guest.request(t, "POST", "auth/login", `{"email":"`+demoEmail+`","password":"WrongPassword123!"}`, 403, &map[string]string{})

	// One-click demo login returns a populated golden state.
	var demoAuth interfaceshttpaccount.DemoAuthResult
	client{server: server}.request(t, "POST", "auth/demo", "", 200, &demoAuth)
	if !demoAuth.User.IsDemo || demoAuth.Token == "" || demoAuth.User.ID <= 0 || demoAuth.Reset {
		t.Fatalf("unexpected demo auth: %+v", demoAuth)
	}
	demo := client{pool: pool, server: server, token: demoAuth.Token, id: demoAuth.User.ID, email: demoAuth.User.Email}

	_, err = pool.Exec(ctx, `INSERT INTO studio_media_items (id,source,external_id,title,url,published_at) VALUES (42,'nos_news','42','Test','https://nos.nl/l/42',now())`)
	check(t, err)
	for method, path := range map[string]string{"GET": "studio/items/42/content", "PUT": "studio/items/42/progress", "POST": "studio/fetch-url"} {
		var blocked map[string]string
		demo.request(t, method, path, "{}", 403, &blocked)
		if blocked["error"] != "Unavailable in demo mode" {
			t.Fatal(blocked)
		}
	}
	demo.request(t, "POST", "studio/fetch-url", `{"url":"https://youtu.be/Abcd1234-xy"}`, 403, &map[string]string{})
	demo.request(t, "POST", "words/promote", "{}", 403, &map[string]string{})
	demo.request(t, "GET", "studio/items?source=nos_news", "", 200, &map[string]any{})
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

	var notes struct {
		Total int `json:"total"`
	}
	demo.request(t, "GET", "notes", "", 200, &notes)
	if notes.Total != 2 {
		t.Fatal("expected seeded demo notes")
	}
	var sents struct {
		Total int `json:"total"`
	}
	demo.request(t, "GET", "sentences", "", 200, &sents)
	if sents.Total != 3 {
		t.Fatal("expected seeded demo sentences")
	}

	// Capture upload, Vision enhance, and uncached TTS are blocked in demo mode.
	var caps map[string]any
	demo.request(t, "GET", "captures/capabilities", "", 200, &caps)
	if caps["vision_enabled"] != false || caps["daily_limit"] != float64(0) || caps["remaining_today"] != float64(0) {
		t.Fatalf("expected vision disabled in demo mode, got %+v", caps)
	}
	var demoErr map[string]string
	demo.request(t, "POST", "captures/enhance", "", 403, &demoErr)
	if demoErr["error"] != "Unavailable in demo mode" {
		t.Fatalf("unexpected enhance block payload: %+v", demoErr)
	}

	var wordAudio struct {
		Available bool   `json:"available"`
		Cached    bool   `json:"cached"`
		AudioURL  string `json:"audio_url"`
	}
	demo.request(t, "GET", "tts/lookup?word=fiets", "", 200, &wordAudio)
	if wordAudio.Available || wordAudio.Cached || wordAudio.AudioURL != "" {
		t.Fatalf("expected missing audio for fiets, got %+v", wordAudio)
	}
	var missAudio struct {
		Available bool `json:"available"`
	}
	demo.request(t, "GET", "tts/lookup?word=lopen", "", 200, &missAudio)
	if missAudio.Available || ttsFake.calls.Load() != 0 {
		t.Fatalf("expected uncached demo TTS skipped without synthesis: %+v calls=%d", missAudio, ttsFake.calls.Load())
	}

	demo.request(t, "POST", "demo/reset", "", 404, nil)
	for _, path := range []string{"PUT words/1/note", "POST decks", "DELETE decks/1", "POST decks/1/words", "DELETE decks/1/words/1", "POST sentences", "DELETE sentences/1"} {
		method, url, _ := strings.Cut(path, " ")
		var body map[string]string
		demo.request(t, method, url, "", 403, &body)
		if body["error"] != "Unavailable in demo mode" {
			t.Fatal(path, body)
		}
	}
	external := infraaccount.NewDemo(pool, domainsrs.New(), loc)
	version, err := external.ResetDemo(ctx, demo.id, now)
	check(t, err)
	for range 121 {
		var body map[string]string
		demo.request(t, "GET", "home", "", 401, &body)
		if body["error"] != "demo_session_reset" {
			t.Fatal(body)
		}
	}
	guest.request(t, "GET", "home", "", 401, nil)
	guest.request(t, "POST", "auth/demo", "", 200, &demoAuth)
	claims, err := tokens.ParseToken(demoAuth.Token)
	check(t, err)
	if !claims.IsDemo || claims.SessionVersion != version || demoAuth.Reset {
		t.Fatal(claims)
	}
	demo.token = demoAuth.Token
	demo.request(t, "GET", "home", "", 200, &home)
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
	} {
		if !strings.Contains(metricsBody, want+"\n") {
			t.Errorf("missing metric %s", want)
		}
	}

}
