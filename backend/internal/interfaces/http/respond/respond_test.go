package interfaceshttprespond

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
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
