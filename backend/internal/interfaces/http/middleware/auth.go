package interfaceshttpmiddleware

import (
	"context"
	"net/http"
	"strings"

	"thoth/backend/internal/infra/security"
)

type TokenVerifier interface {
	ParseToken(raw string) (infrasecurity.TokenClaims, error)
}

type userIDKey struct{}

func UserIDFromContext(ctx context.Context) (int64, bool) {
	id, ok := ctx.Value(userIDKey{}).(int64)
	return id, ok
}

func bearerUserID(verifier TokenVerifier, headers []string) (int64, bool) {
	if len(headers) != 1 {
		return 0, false
	}
	scheme, raw, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || raw == "" || strings.ContainsAny(raw, " \t\r\n") {
		return 0, false
	}
	claims, err := verifier.ParseToken(raw)
	return claims.UserID, err == nil && claims.UserID > 0
}

func Auth(verifier TokenVerifier) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, ok := bearerUserID(verifier, r.Header.Values("Authorization"))
			if !ok {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
				return
			}
			ctx := context.WithValue(r.Context(), userIDKey{}, id)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}
