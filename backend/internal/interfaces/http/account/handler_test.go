package interfaceshttpaccount

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/infra/logging"
)

func TestRateLimitLogs(t *testing.T) {
	old := slog.Default()
	defer slog.SetDefault(old)
	var logs bytes.Buffer
	slog.SetDefault(infralogging.New(&logs, slog.LevelDebug, "json"))
	const email = "private@example.invalid"
	password := rand.Text()
	for _, tc := range []struct {
		scope, key string
		limit      int
	}{
		{"login_email", "email:" + email, 10},
		{"login_ip", "login:192.0.2.1", 20},
		{"register_ip", "register:192.0.2.1", 10},
	} {
		logs.Reset()
		h := New(applicationaccount.New(nil, nil, nil, false))
		w := httptest.NewRecorder()
		for range tc.limit {
			h.limits.Allow(w, tc.key, tc.limit)
		}
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", strings.NewReader(fmt.Sprintf(`{"email":%q,"password":%q}`, email, password)))
		req.RemoteAddr = "192.0.2.1:1234"
		if tc.scope == "register_ip" {
			h.Register(w, req)
		} else {
			h.Login(w, req)
		}
		var record map[string]any
		if w.Code != 429 || json.Unmarshal(logs.Bytes(), &record) != nil || record["msg"] != "rate limit exceeded" || record["level"] != "WARN" || record["scope"] != tc.scope ||
			record["client_ip"] != "192.0.2.1" || record["retry_after"] != w.Header().Get("Retry-After") || strings.Contains(logs.String(), email) || strings.Contains(logs.String(), password) {
			t.Fatal(tc.scope)
		}
	}
}
