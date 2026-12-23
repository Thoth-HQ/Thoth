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
		kind   string
	}{
		{fmt.Errorf("private failure"), 500, "internal_error"},
		{fmt.Errorf("private timeout: %w", context.DeadlineExceeded), 503, "timeout"},
		{fmt.Errorf("private input: %w", ErrBadRequest), 400, ""},
	} {
		var out bytes.Buffer
		w := httptest.NewRecorder()
		interfaceshttpmiddleware.AccessLog(infralogging.New(&out, slog.LevelInfo, "json"))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			RespondContext(r.Context(), w, 200, nil, tc.err)
		})).ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/private?query=hidden", nil))
		var fields struct {
			Route string `json:"route"`
			Kind  string `json:"error_kind"`
		}
		if w.Code != tc.status || strings.Contains(w.Body.String(), "private") || strings.Contains(out.String(), "hidden") ||
			strings.Contains(out.String(), "private") || json.Unmarshal(out.Bytes(), &fields) != nil ||
			fields.Route != "unmatched" || fields.Kind != tc.kind {
			t.Fatal(w.Code, w.Body, out.String())
		}
	}
}
