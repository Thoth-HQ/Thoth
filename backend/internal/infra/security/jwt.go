package infrasecurity

import (
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"thoth/backend/internal/domain/account"
)

type TokenClaims struct {
	UserID int64  `json:"user_id"`
	Role   string `json:"role"`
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

func (m *JWTManager) Issue(user domainaccount.User) (string, error) {
	now := m.now()
	claims := signedClaims{
		TokenClaims: TokenClaims{UserID: user.ID, Role: user.Role},
		RegisteredClaims: jwt.RegisteredClaims{
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.ttl)),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(m.secret)
}

func (m *JWTManager) ParseToken(raw string) (TokenClaims, error) {
	var claims signedClaims
	token, err := jwt.ParseWithClaims(raw, &claims, func(*jwt.Token) (any, error) { return m.secret, nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithTimeFunc(m.now))
	if err != nil || !token.Valid || claims.UserID <= 0 || strings.TrimSpace(claims.Role) == "" {
		return TokenClaims{}, domainaccount.ErrUnauthorized
	}
	return claims.TokenClaims, nil
}
