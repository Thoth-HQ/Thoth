package interfaceshttpmiddleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDemoGuardAndBlockDemo(t *testing.T) {
	var touched []int64
	var seenDemo bool
	guarded := DemoGuard(
		func(id int64) bool { return id == 42 },
		func(id int64) { touched = append(touched, id) },
	)(BlockDemo(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenDemo = IsDemoFromContext(r.Context())
		w.WriteHeader(http.StatusOK)
	})))

	// Normal user passes through untouched.
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/captures/enhance", nil)
	req = req.WithContext(context.WithValue(req.Context(), userIDKey{}, int64(7)))
	w := httptest.NewRecorder()
	guarded.ServeHTTP(w, req)
	if w.Code != http.StatusOK || seenDemo || len(touched) != 0 {
		t.Fatalf("normal user blocked or marked demo: code=%d demo=%v touched=%v", w.Code, seenDemo, touched)
	}

	// Demo user is marked, activity touched, and blocked on BlockDemo routes.
	req = httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/captures/enhance", nil)
	req = req.WithContext(context.WithValue(req.Context(), userIDKey{}, int64(42)))
	w = httptest.NewRecorder()
	guarded.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "Unavailable in demo mode") || len(touched) != 1 || touched[0] != 42 {
		t.Fatalf("demo user not guarded properly: code=%d body=%s touched=%v", w.Code, w.Body.String(), touched)
	}
}
