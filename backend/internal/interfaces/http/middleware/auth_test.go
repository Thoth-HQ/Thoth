package interfaceshttpmiddleware

import (
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/security"
)

func TestMiddleware(t *testing.T) {
	now := time.Unix(1700000000, 0)
	const ttl = 7 * 24 * time.Hour
	secret := rand.Text()
	manager := infrasecurity.NewJWTManager(secret, ttl).WithClock(func() time.Time { return now })
	token, err := manager.Issue(domainaccount.User{ID: 42, Role: "user"})
	if err != nil {
		t.Fatal(err)
	}
	type testClaims struct {
		infrasecurity.TokenClaims
		jwt.RegisteredClaims
	}
	var claims testClaims
	if _, _, err := jwt.NewParser().ParseUnverified(token, &claims); err != nil {
		t.Fatal(err)
	}
	if claims.IssuedAt == nil || !claims.IssuedAt.Equal(now) || claims.ExpiresAt == nil || !claims.ExpiresAt.Equal(now.Add(ttl)) {
		t.Fatal("incorrect token lifetime")
	}
	signed := func(method jwt.SigningMethod, key any, c testClaims) string {
		t.Helper()
		raw, err := jwt.NewWithClaims(method, c).SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return "Bearer " + raw
	}
	expired, noExpiry, badID, noRole := claims, claims, claims, claims
	expired.ExpiresAt = jwt.NewNumericDate(now)
	noExpiry.ExpiresAt = nil
	badID.UserID = 0
	noRole.Role = ""
	valid := "bEaReR " + token
	for name, headers := range map[string][]string{
		"valid": {valid}, "missing": nil, "empty": {"Bearer "}, "scheme": {"Basic " + token}, "duplicate": {valid, valid},
		"malformed": {"Bearer invalid"}, "extra": {valid + " extra"},
		"wrong secret":   {signed(jwt.SigningMethodHS256, []byte(rand.Text()), claims)},
		"HS384":          {signed(jwt.SigningMethodHS384, []byte(secret), claims)},
		"none":           {signed(jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, claims)},
		"expired":        {signed(jwt.SigningMethodHS256, []byte(secret), expired)},
		"missing expiry": {signed(jwt.SigningMethodHS256, []byte(secret), noExpiry)},
		"invalid ID":     {signed(jwt.SigningMethodHS256, []byte(secret), badID)},
		"missing role":   {signed(jwt.SigningMethodHS256, []byte(secret), noRole)},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/?user_id=99", nil)
			if _, ok := UserIDFromContext(req.Context()); ok {
				t.Fatal("unexpected user ID")
			}
			for _, h := range headers {
				req.Header.Add("Authorization", h)
			}
			rec := httptest.NewRecorder()
			Auth(manager)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if id, ok := UserIDFromContext(r.Context()); !ok || id != 42 {
					t.Error("incorrect context user")
				}
				w.WriteHeader(http.StatusNoContent)
			})).ServeHTTP(rec, req)
			if name == "valid" {
				if rec.Code != http.StatusNoContent {
					t.Fatal("valid token rejected")
				}
			} else if rec.Code != http.StatusUnauthorized || rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != `{"error":"unauthorized"}` {
				t.Fatal("expected JSON 401")
			}
		})
	}
}

func TestAuthWithRateLimit(t *testing.T) {
	secret := rand.Text()
	manager := infrasecurity.NewJWTManager(secret, time.Hour)
	token, err := manager.Issue(domainaccount.User{ID: 7, Role: "user"})
	if err != nil {
		t.Fatal(err)
	}
	m := inframetrics.New()
	handler := AuthWithRateLimit(manager, NewRateLimiter(), 2, m, true)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	call := func(auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/home", nil)
		req.RemoteAddr = "198.51.100.5:1234"
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	legacy, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"user_id": 7, "role": "user", "is_demo": true, "exp": time.Now().Add(time.Hour).Unix()}).SignedString([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if rec := call("Bearer " + legacy); rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":"demo_session_reset"}` {
			t.Fatal(rec.Code, rec.Body.String())
		}
	}
	for range 2 {
		if rec := call("Bearer invalid"); rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", rec.Code)
		}
	}
	rec := call("Bearer invalid")
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After, got %d %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	if validRec := call("Bearer " + token); validRec.Code != http.StatusNoContent {
		t.Fatalf("valid token from same IP blocked: got %d", validRec.Code)
	}
	mw := httptest.NewRecorder()
	m.Handler().ServeHTTP(mw, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	if !strings.Contains(mw.Body.String(), `thoth_auth_rate_limited_total{scope="auth_fail_ip"} 1`+"\n") {
		t.Fatalf("missing auth_fail_ip metric in:\n%s", mw.Body.String())
	}
}
