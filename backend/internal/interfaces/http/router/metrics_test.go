package interfaceshttprouter_test

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/metrics"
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
		r.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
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
	m.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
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
