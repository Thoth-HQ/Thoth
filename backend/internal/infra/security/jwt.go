package infrasecurity

import (
	"errors"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"thoth/backend/internal/domain/account"
)

// ErrDemoVersion indicates a verified, unexpired Demo token without a valid version.
var ErrDemoVersion = errors.New("invalid demo session version")

type TokenClaims struct {
	IsDemo         bool   `json:"is_demo,omitempty"`
	SessionVersion int32  `json:"sv,omitempty"`
	UserID         int64  `json:"user_id"`
	Role           string `json:"role"`
}

type signedClaims struct {
	TokenClaims
	jwt.RegisteredClaims
}

type JWTManager struct {
	secret []byte
	ttl    time.Duration
	now    func() time.Time
}

func NewJWTManager(secret string, ttl time.Duration) *JWTManager {
	return &JWTManager{secret: []byte(secret), ttl: ttl, now: time.Now}
}

func (m JWTManager) WithClock(now func() time.Time) *JWTManager {
	m.now = now
	return &m
}

func (m JWTManager) Issue(user domainaccount.User) (string, error) {
	now := m.now()
	claims := signedClaims{
		TokenClaims: TokenClaims{UserID: user.ID, Role: user.Role},
		RegisteredClaims: jwt.RegisteredClaims{
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.ttl)),
		},
	}
	if user.IsDemo {
		if user.DemoSessionVersion < 1 {
			return "", ErrDemoVersion
		}
		claims.IsDemo = true
		claims.SessionVersion = user.DemoSessionVersion
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(m.secret)
}

func (m JWTManager) ParseToken(raw string) (TokenClaims, error) {
	var claims signedClaims
	token, err := jwt.ParseWithClaims(raw, &claims, func(*jwt.Token) (any, error) { return m.secret, nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithTimeFunc(m.now))
	if err != nil || !token.Valid || claims.UserID <= 0 || strings.TrimSpace(claims.Role) == "" {
		return TokenClaims{}, domainaccount.ErrUnauthorized
	}
	if claims.IsDemo && claims.SessionVersion < 1 {
		return TokenClaims{}, ErrDemoVersion
	}
	return claims.TokenClaims, nil
}
