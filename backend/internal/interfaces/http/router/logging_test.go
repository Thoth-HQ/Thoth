package interfaceshttprouter_test

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/interfaces/http/router"
)

func TestRouterTracing(t *testing.T) {
	pool := testPool(t)
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, t.TempDir()), infrastudy.NewProgress(pool), domainsrs.New(), time.UTC)
	var out bytes.Buffer
	logger := infralogging.New(&out, slog.LevelDebug, "json")
	old := slog.Default()
	slog.SetDefault(logger)
	defer slog.SetDefault(old)
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, nil, logger)
	account, err := accounts.Register(t.Context(), strings.ToLower(rand.Text())+"@example.invalid", rand.Text(), "Test")
	check(t, err)
	defer func() {
		_, err := pool.Exec(t.Context(), "DELETE FROM users WHERE id=$1", account.User.ID)
		check(t, err)
	}()
	seen := map[string]bool{}
	idPattern := regexp.MustCompile("^[0-9a-f]{24}$")
	request := func(path, token string, want int) []map[string]any {
		t.Helper()
		out.Reset()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path+"?ignore=private", nil)
		req.Header.Set("X-Request-Id", "trace-01")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		id := rec.Header().Get("X-Request-Id")
		if rec.Code != want || !idPattern.MatchString(id) || seen[id] || strings.Contains(out.String(), "trace-01") ||
			strings.Contains(out.String(), "private") || token != "" && strings.Contains(out.String(), token) {
			t.Fatal("response or logging mismatch")
		}
		seen[id] = true
		var records []map[string]any
		for _, line := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
			var fields map[string]any
			check(t, json.Unmarshal(line, &fields))
			if fields["request_id"] != id || bytes.Count(line, []byte("request_id")) != 1 {
				t.Fatal("request trace mismatch")
			}
			records = append(records, fields)
		}
		return records
	}
	health := request("/api/health", "", 200)
	if len(health) != 1 || health[0]["level"] != "DEBUG" || health[0]["route"] != "/api/health" {
		t.Fatal(health)
	}
	for token, reason := range map[string]string{"": "missing_header", "invalid-token": "invalid_token", "two tokens": "invalid_format"} {
		rejected := request("/api/home", token, 401)
		if len(rejected) != 2 || rejected[0]["msg"] != "auth rejected" || rejected[0]["reason"] != reason || rejected[1]["level"] != "WARN" {
			t.Fatal("auth rejection")
		}
	}
	home := request("/api/home", account.Token, 200)
	found := map[any]any{}
	for _, fields := range home {
		if fields["user_id"] != float64(account.User.ID) {
			t.Fatal("missing user id")
		}
		found[fields["msg"]] = fields["level"]
	}
	if found["home summary computed"] != "DEBUG" || found["http_request"] != "INFO" || home[len(home)-1]["route"] != "/api/home" {
		t.Fatal(found)
	}
}
