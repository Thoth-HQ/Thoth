package interfaceshttpmiddleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"thoth/backend/internal/infra/security"
)

func TestDemoGuardAndBlockDemo(t *testing.T) {
	for _, tc := range []struct {
		enabled, demo bool
		version       int32
		status        int
		message       string
	}{
		{false, false, 0, 200, ""}, {false, true, 1, 401, "unauthorized"}, {true, false, 0, 401, "demo_session_reset"},
		{true, true, 0, 401, "demo_session_reset"}, {true, true, 1, 401, "demo_session_reset"}, {true, true, 2, 403, "Unavailable in demo mode"},
	} {
		called := false
		h := DemoGuard(tc.enabled, func(_ context.Context, id int64, demo bool, v int32) (bool, error) {
			called = true
			return id == 42 && demo && v == 2, nil
		})(BlockDemo(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })))
		ctx := context.WithValue(t.Context(), claimsKey{}, infrasecurity.TokenClaims{UserID: 42, IsDemo: tc.demo, SessionVersion: tc.version})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequestWithContext(ctx, "GET", "/", nil))
		if called != tc.enabled || w.Code != tc.status || !strings.Contains(w.Body.String(), tc.message) {
			t.Fatal(tc, w.Code, w.Body.String(), called)
		}
	}
}
