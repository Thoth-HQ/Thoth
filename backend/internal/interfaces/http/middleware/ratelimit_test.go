package interfaceshttpmiddleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/infra/metrics"
)

func TestSlidingWindow(t *testing.T) {
	start := time.Now()
	l := NewRateLimiter()
	for _, tc := range []struct {
		key      string
		at, want int
	}{
		{"a", 0, 0}, {"a", 30, 0}, {"a", 31, 29}, {"b", 31, 0}, {"a", 60, 0}, {"a", 61, 29}, {"a", 121, 0},
	} {
		if got := l.retryAfter(tc.key, 2, start.Add(time.Duration(tc.at)*time.Second)); got != time.Duration(tc.want)*time.Second {
			t.Fatal(tc, got)
		}
	}
	if len(l.windows) != 1 {
		t.Fatal("expired keys retained")
	}
}

func TestLimitByUser(t *testing.T) {
	m := inframetrics.New()
	handler := LimitByUser(NewRateLimiter(), "user_export", 2, m)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	call := func(uid int64) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/export", nil)
		req = req.WithContext(context.WithValue(req.Context(), userIDKey{}, uid))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	for range 2 {
		if rec := call(101); rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
	}
	if rec := call(101); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After, got %d %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	if rec := call(202); rec.Code != http.StatusOK {
		t.Fatalf("other user impacted: got %d", rec.Code)
	}
	mw := httptest.NewRecorder()
	m.Handler().ServeHTTP(mw, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	if !strings.Contains(mw.Body.String(), `thoth_api_rate_limited_total{scope="user_export"} 1`+"\n") {
		t.Fatalf("missing user_export metric in:\n%s", mw.Body.String())
	}
}
