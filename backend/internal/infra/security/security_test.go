package infrasecurity

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"

	"thoth/backend/internal/domain/account"
)

func TestBcryptHasher(t *testing.T) {
	h := BcryptHasher{}
	password := strings.Repeat(rand.Text(), 3)[:72]
	hash, err := h.Hash(t.Context(), password)
	if err != nil || h.Compare(t.Context(), hash, password) != nil {
		t.Fatal("bcrypt round trip failed")
	}
	if _, err := h.Hash(t.Context(), password+"x"); !errors.Is(err, bcrypt.ErrPasswordTooLong) {
		t.Fatal("accepted overlong password")
	}
	for _, encoded := range []string{hash, dummyHash} {
		if cost, err := bcrypt.Cost([]byte(encoded)); err != nil || cost != bcrypt.DefaultCost {
			t.Fatal("incorrect bcrypt cost")
		}
		if !errors.Is(h.Compare(t.Context(), encoded, rand.Text()), bcrypt.ErrMismatchedHashAndPassword) {
			t.Fatal("invalid bcrypt hash")
		}
	}
	h.CompareDummy(t.Context(), password)
}

func TestJWTManager(t *testing.T) {
	now := time.Unix(1700000000, 0)
	const ttl = 7 * 24 * time.Hour
	secret := rand.Text()
	manager := NewJWTManager(secret, ttl).WithClock(func() time.Time { return now })
	raw, err := manager.Issue(domainaccount.User{ID: 42, Role: domainaccount.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := manager.ParseToken(raw)
	if err != nil || claims != (TokenClaims{UserID: 42, Role: "user"}) {
		t.Fatal("incorrect claims", err)
	}
	var issued jwt.MapClaims
	if _, _, err := jwt.NewParser().ParseUnverified(raw, &issued); err != nil {
		t.Fatal(err)
	}
	if issued["iat"] != float64(now.Unix()) || issued["exp"] != float64(now.Add(ttl).Unix()) {
		t.Fatal("incorrect JWT lifetime")
	}
	if issued["user_id"] != float64(42) || issued["role"] != "user" {
		t.Fatal("incorrect JWT identity")
	}
	expired := manager.WithClock(func() time.Time { return now.Add(ttl) })
	if _, err := expired.ParseToken(raw); !errors.Is(err, domainaccount.ErrUnauthorized) {
		t.Fatal("expired token accepted")
	}
	if _, err := manager.ParseToken(raw); err != nil {
		t.Fatal("clock override mutated original manager")
	}
	signed := func(method jwt.SigningMethod, key any, id int64, role string, expiry *jwt.NumericDate) string {
		t.Helper()
		token, err := jwt.NewWithClaims(method, signedClaims{TokenClaims: TokenClaims{UserID: id, Role: role}, RegisteredClaims: jwt.RegisteredClaims{ExpiresAt: expiry}}).SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	key, exp := []byte(secret), jwt.NewNumericDate(now.Add(ttl))
	for name, invalid := range map[string]string{
		"empty": "", "malformed": "invalid", "scheme": "Basic " + raw, "extra": raw + " extra",
		"wrong secret":   signed(jwt.SigningMethodHS256, []byte(rand.Text()), 42, "user", exp),
		"HS384":          signed(jwt.SigningMethodHS384, key, 42, "user", exp),
		"none":           signed(jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, 42, "user", exp),
		"expired":        signed(jwt.SigningMethodHS256, key, 42, "user", jwt.NewNumericDate(now)),
		"missing expiry": signed(jwt.SigningMethodHS256, key, 42, "user", nil),
		"zero ID":        signed(jwt.SigningMethodHS256, key, 0, "user", exp),
		"negative ID":    signed(jwt.SigningMethodHS256, key, -1, "user", exp),
		"missing role":   signed(jwt.SigningMethodHS256, key, 42, "", exp),
		"blank role":     signed(jwt.SigningMethodHS256, key, 42, " \t", exp),
	} {
		t.Run(name, func(t *testing.T) {
			if got, err := manager.ParseToken(invalid); !errors.Is(err, domainaccount.ErrUnauthorized) || got != (TokenClaims{}) {
				t.Fatal("expected unauthorized")
			}
		})
	}
}

func TestBcryptCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	h := BcryptHasher{}
	if _, err := h.Hash(ctx, ""); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := h.Compare(ctx, dummyHash, ""); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestDemoJWTVersion(t *testing.T) {
	m := NewJWTManager(rand.Text(), time.Hour)
	u := domainaccount.User{ID: 1, Role: "user", IsDemo: true}
	if _, err := m.Issue(u); !errors.Is(err, ErrDemoVersion) {
		t.Fatal(err)
	}
	raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"user_id": 1, "role": "user", "is_demo": true, "exp": time.Now().Add(time.Hour).Unix()}).SignedString(m.secret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.ParseToken(raw); !errors.Is(err, ErrDemoVersion) {
		t.Fatal(err)
	}
	u.DemoSessionVersion = 3
	raw, err = m.Issue(u)
	if err != nil {
		t.Fatal(err)
	}
	c, err := m.ParseToken(raw)
	if err != nil || !c.IsDemo || c.SessionVersion != 3 {
		t.Fatal(c, err)
	}
}
