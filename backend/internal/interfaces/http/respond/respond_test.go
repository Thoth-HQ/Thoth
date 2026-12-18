package interfaceshttprespond

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/interfaces/http/middleware"
)

func TestDeadlineExceededMapsToServiceUnavailable(t *testing.T) {
	rec := httptest.NewRecorder()
	Respond(rec, http.StatusOK, nil, fmt.Errorf("wrapped: %w", context.DeadlineExceeded))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d, want 503", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["error"] != http.StatusText(http.StatusServiceUnavailable) {
		t.Fatalf("body=%s, err=%v", rec.Body.String(), err)
	}
}

func TestRespondContextRecordsInternalErrors(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
	}{
		{fmt.Errorf("private failure"), 500}, {fmt.Errorf("private timeout: %w", context.DeadlineExceeded), 503}, {fmt.Errorf("private input: %w", ErrBadRequest), 400},
	} {
		var out bytes.Buffer
		w := httptest.NewRecorder()
		interfaceshttpmiddleware.AccessLog(infralogging.New(&out, slog.LevelInfo, "json"))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			RespondContext(r.Context(), w, 200, nil, tc.err)
		})).ServeHTTP(w, httptest.NewRequest("GET", "/private?query=hidden", nil))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "private") || strings.Contains(out.String(), "hidden") || !strings.Contains(out.String(), `"route":"unmatched"`) || strings.Contains(out.String(), tc.err.Error()) != (tc.status >= 500) {
			t.Fatal(w.Code, w.Body, out.String())
		}
	}
}
