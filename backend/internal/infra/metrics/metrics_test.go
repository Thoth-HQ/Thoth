package inframetrics

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func exercise(m *Metrics) {
	m.IncInFlight()
	m.ObserveHTTP("GET", "/api/words/{id}", 200, 20*time.Millisecond)
	m.IncPanic()
	m.IncLogin("invalid")
	m.IncRateLimited("login_ip")
	m.IncRateLimited("auth_fail_ip")
	m.IncRateLimited("demo_ip")
	m.IncAPIRateLimited("user_export")
	m.IncAPIRateLimited("demo_reset")
	m.IncStudyEvent("learn_graduate")
	m.IncStudyReplay("review_submit")
	m.ObserveUpstream("vision", "ok", 250*time.Millisecond)
	m.IncVision("quota_exceeded")
	m.IncTTSSynthesis("error")
	m.DecInFlight()
}

func scrape(t *testing.T, m *Metrics, want int) string {
	t.Helper()
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	if w.Code != want {
		t.Fatalf("metrics status %d, want %d", w.Code, want)
	}
	return w.Body.String()
}

func TestNilMetrics(t *testing.T) {
	var m *Metrics
	exercise(m)
	m.RegisterDBPool(nil)
	scrape(t, m, 404)
}

func TestExposition(t *testing.T) {
	m := New()
	exercise(m)
	m.ObserveHTTP("private-method", "unmatched", 404, time.Second)
	m.IncLogin("private@example.invalid")
	m.IncAPIRateLimited("private")
	m.IncStudyEvent("private")
	m.IncStudyReplay("private")
	m.ObserveUpstream("private", "ok", time.Second)
	m.ObserveUpstream("vision", "private", time.Second)
	body := scrape(t, m, 200)
	for _, expected := range []string{
		"# TYPE go_goroutines gauge", "# TYPE process_start_time_seconds gauge",
		`thoth_http_requests_total{method="GET",route="/api/words/{id}",status_class="2xx"} 1`,
		`thoth_http_requests_total{method="OTHER",route="unmatched",status_class="4xx"} 1`,
		`thoth_http_request_duration_seconds_bucket{method="GET",route="/api/words/{id}",le="0.025"} 1`,
		"thoth_http_requests_in_flight 0", "thoth_http_panics_total 1",
		`thoth_auth_rate_limited_total{scope="login_ip"} 1`,
		`thoth_auth_rate_limited_total{scope="auth_fail_ip"} 1`,
		`thoth_auth_rate_limited_total{scope="demo_ip"} 1`,
		`thoth_api_rate_limited_total{scope="user_export"} 1`,
		`thoth_api_rate_limited_total{scope="demo_reset"} 1`,
		`thoth_auth_login_total{outcome="invalid"} 1`,
		`thoth_study_events_total{event="learn_graduate"} 1`,
		`thoth_study_replays_total{event="review_submit"} 1`,
		`thoth_upstream_requests_total{outcome="ok",provider="vision"} 1`,
		`thoth_upstream_requests_total{outcome="invalid_response",provider="azure_tts"} 0`,
		`thoth_upstream_duration_seconds_bucket{provider="vision",le="0.25"} 1`,
		`thoth_upstream_duration_seconds_count{provider="vision"} 1`,
		`thoth_upstream_duration_seconds_count{provider="azure_tts"} 0`,
		`thoth_vision_requests_total{outcome="quota_exceeded"} 1`,
		`thoth_tts_syntheses_total{outcome="error"} 1`,
	} {
		if !strings.Contains(body, expected+"\n") {
			t.Errorf("missing %s", expected)
		}
	}
	for name, want := range map[string]int{
		"thoth_auth_rate_limited_total": 5, "thoth_api_rate_limited_total": 4,
		"thoth_upstream_requests_total": 12, "thoth_upstream_duration_seconds_count": 2,
		"thoth_study_events_total": 4, "thoth_study_replays_total": 4,
	} {
		if got := strings.Count(body, "\n"+name+"{"); got != want {
			t.Errorf("%s got %d series, want %d", name, got, want)
		}
	}
	for _, forbidden := range []string{"private", "user_id=", "email=", "path=", "query="} {
		if strings.Contains(body, forbidden) {
			t.Errorf("unexpected label %q", forbidden)
		}
	}
	if strings.Contains(scrape(t, New(), 200), "/api/words/") {
		t.Fatal("registries share request series")
	}
}

func TestPoolCollector(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), "postgres://example.invalid/test?pool_min_conns=0&pool_max_conns=7")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	m := New()
	m.RegisterDBPool(pool)
	body := scrape(t, m, 200)
	for _, line := range []string{
		"acquired_conns 0", "idle_conns 0", "total_conns 0", "max_conns 7",
		"acquire_total 0", "canceled_acquire_total 0", "empty_acquire_wait_seconds_total 0",
		"empty_acquire_total 0", "acquire_duration_seconds_total 0",
	} {
		if !strings.Contains(body, "\nthoth_db_pool_"+line+"\n") {
			t.Errorf("missing pool metric %s", line)
		}
	}
}
