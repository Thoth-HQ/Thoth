package auth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/joho/godotenv"
	"golang.org/x/crypto/bcrypt"
	"thoth/backend/internal/db"
)

func randomString(t *testing.T) string {
	t.Helper()
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b[:])
}

func testAccount(t *testing.T, allow bool) (*Service, string) {
	t.Helper()
	_ = godotenv.Load("../../.env")
	_ = godotenv.Load("../../../.env")
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL unset")
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	email := "auth-test-" + randomString(t) + "@example.com"
	t.Cleanup(func() {
		tag, err := pool.Exec(ctx, "DELETE FROM users WHERE email = $1", email)
		if err != nil || tag.RowsAffected() != 1 {
			t.Error("expected cleanup of one test account")
		}
	})
	return New(pool, randomString(t), allow), email
}

func TestSeedAdminAndLogin(t *testing.T) {
	ctx := context.Background()
	s, email := testAccount(t, false)
	password := randomString(t)
	if err := s.EnsureSeedAdmin(ctx, " "+strings.ToUpper(email)+" ", password); err != nil {
		t.Fatal(err)
	}
	readHash := func() string {
		t.Helper()
		var hash string
		if err := s.pool.QueryRow(ctx, "SELECT password_hash FROM users WHERE email = $1", email).Scan(&hash); err != nil {
			t.Fatal(err)
		}
		return hash
	}
	before := readHash()
	if err := s.EnsureSeedAdmin(ctx, email, randomString(t)); err != nil {
		t.Fatal(err)
	}
	if readHash() != before {
		t.Fatal("seed changed existing hash")
	}
	result, err := s.Login(ctx, " "+strings.ToUpper(email)+" ", password)
	if err != nil {
		t.Fatal(err)
	}
	if result.User.Email != email || result.User.DisplayName != "Admin" || result.User.Role != "admin" || result.User.ID <= 0 {
		t.Fatal("incorrect admin profile")
	}
	claims, err := s.ParseToken(result.Token)
	if err != nil || claims.UserID != result.User.ID || claims.Role != "admin" {
		t.Fatal("incorrect admin token")
	}
	if _, err := s.Login(ctx, email, randomString(t)); err != ErrInvalidCredentials {
		t.Fatalf("wrong password: %v", err)
	}
	if _, err := s.Login(ctx, "missing-"+email, password); err != ErrInvalidCredentials {
		t.Fatalf("unknown email: %v", err)
	}
}

func TestRegister(t *testing.T) {
	ctx := context.Background()
	s, email := testAccount(t, true)
	if !s.AllowRegistration() {
		t.Fatal("registration disabled")
	}
	password := strings.Repeat(randomString(t), 3)[:72]
	result, err := s.Register(ctx, " "+strings.ToUpper(email)+" ", password, " Learner ")
	if err != nil {
		t.Fatal(err)
	}
	u := result.User
	if u.ID <= 0 || u.Email != email || u.Role != "user" || u.DisplayName != "Learner" || u.CreatedAt.IsZero() {
		t.Fatal("incorrect registered profile")
	}
	claims, err := s.ParseToken(result.Token)
	if err != nil || claims.UserID != u.ID || claims.Role != u.Role {
		t.Fatal("incorrect registration token")
	}
	if _, err := s.Register(ctx, email, randomString(t), ""); err != ErrEmailTaken {
		t.Fatalf("duplicate email: %v", err)
	}
	if err := s.EnsureSeedAdmin(ctx, email, randomString(t)); err != nil {
		t.Fatal(err)
	}
	login, err := s.Login(ctx, email, password)
	if err != nil || login.User != u {
		t.Fatal("seed changed registered account")
	}
	if _, err := s.Login(ctx, email, password+"x"); err != ErrInvalidCredentials {
		t.Fatal("accepted overlong password")
	}
}

func TestValidation(t *testing.T) {
	ctx := context.Background()
	s := New(nil, randomString(t), false)
	if s.AllowRegistration() {
		t.Fatal("registration enabled")
	}
	if _, err := s.Register(ctx, "", "", ""); err != ErrRegistrationDisabled {
		t.Fatalf("registration gate: %v", err)
	}
	if err := s.EnsureSeedAdmin(ctx, "  ", ""); err != nil {
		t.Fatal(err)
	}
	email := "auth-test-" + randomString(t) + "@example.com"
	if err := s.EnsureSeedAdmin(ctx, email, "changeme"); err != ErrInvalidInput {
		t.Fatal("accepted seed placeholder")
	}
	s = New(nil, randomString(t), true)
	password := randomString(t)
	for i, tc := range []struct{ email, password string }{
		{"", password}, {"bad", password}, {"a@localhost", password}, {"a b@example.com", password}, {"Name <" + email + ">", password},
		{email, strings.Repeat("界", 7)}, {email, strings.Repeat("界", 25)}, {email, strings.Repeat("a", 73)},
	} {
		if _, err := s.Register(ctx, tc.email, tc.password, ""); err != ErrInvalidInput {
			t.Errorf("register case %d: %v", i, err)
		}
		if err := s.EnsureSeedAdmin(ctx, tc.email, tc.password); tc.email != "" && err != ErrInvalidInput {
			t.Errorf("seed case %d: %v", i, err)
		}
	}
	if err := bcrypt.CompareHashAndPassword([]byte(dummyHash), []byte(password)); err != bcrypt.ErrMismatchedHashAndPassword {
		t.Fatal("invalid dummy hash")
	}
}

func TestMiddleware(t *testing.T) {
	s := New(nil, randomString(t), false)
	now := time.Unix(1700000000, 0)
	s.now = func() time.Time { return now }
	result, err := s.issue(User{ID: 42, Role: "user"})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := s.ParseToken(result.Token)
	if err != nil || claims.IssuedAt == nil || !claims.IssuedAt.Equal(now) || claims.ExpiresAt == nil || !claims.ExpiresAt.Equal(now.Add(7*24*time.Hour)) {
		t.Fatal("incorrect token lifetime")
	}
	signed := func(method jwt.SigningMethod, key any, c Claims) string {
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
	valid := "bEaReR " + result.Token
	for name, headers := range map[string][]string{
		"valid": {valid}, "missing": nil, "empty": {"Bearer "}, "scheme": {"Basic " + result.Token}, "duplicate": {valid, valid},
		"malformed": {"Bearer invalid"}, "extra": {valid + " extra"},
		"wrong secret":   {signed(jwt.SigningMethodHS256, []byte(randomString(t)), claims)},
		"HS384":          {signed(jwt.SigningMethodHS384, s.jwtSecret, claims)},
		"none":           {signed(jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, claims)},
		"expired":        {signed(jwt.SigningMethodHS256, s.jwtSecret, expired)},
		"missing expiry": {signed(jwt.SigningMethodHS256, s.jwtSecret, noExpiry)},
		"invalid ID":     {signed(jwt.SigningMethodHS256, s.jwtSecret, badID)},
		"missing role":   {signed(jwt.SigningMethodHS256, s.jwtSecret, noRole)},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/?user_id=99", nil)
			if _, ok := UserIDFromContext(req.Context()); ok {
				t.Fatal("unexpected user ID")
			}
			for _, h := range headers {
				req.Header.Add("Authorization", h)
			}
			rec := httptest.NewRecorder()
			s.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
