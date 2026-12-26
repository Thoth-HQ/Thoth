package interfaceshttpmiddleware

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/security"
)

type TokenVerifier interface {
	ParseToken(raw string) (infrasecurity.TokenClaims, error)
}

type userIDKey struct{}
type claimsKey struct{}

func ClaimsFromContext(ctx context.Context) (infrasecurity.TokenClaims, bool) {
	c, ok := ctx.Value(claimsKey{}).(infrasecurity.TokenClaims)
	return c, ok
}

func UserIDFromContext(ctx context.Context) (int64, bool) {
	id, ok := ctx.Value(userIDKey{}).(int64)
	return id, ok
}

func bearerClaims(verifier TokenVerifier, headers []string) (infrasecurity.TokenClaims, string) {
	if len(headers) == 0 {
		return infrasecurity.TokenClaims{}, "missing_header"
	}
	if len(headers) != 1 {
		return infrasecurity.TokenClaims{}, "invalid_format"
	}
	scheme, raw, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || raw == "" || strings.ContainsAny(raw, " \t\r\n") {
		return infrasecurity.TokenClaims{}, "invalid_format"
	}
	claims, err := verifier.ParseToken(raw)
	if errors.Is(err, infrasecurity.ErrDemoVersion) {
		return infrasecurity.TokenClaims{}, "demo_version"
	}
	if err != nil || claims.UserID <= 0 {
		return infrasecurity.TokenClaims{}, "invalid_token"
	}
	return claims, ""
}

func Auth(verifier TokenVerifier) func(http.Handler) http.Handler {
	return AuthWithRateLimit(verifier, nil, 0, nil, false)
}

func AuthWithRateLimit(verifier TokenVerifier, limiter *RateLimiter, limit int, metrics *inframetrics.Metrics, demoMode bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, reason := bearerClaims(verifier, r.Header.Values("Authorization"))
			if reason == "demo_version" {
				rejectSession(w, demoMode)
				return
			}
			if reason != "" {
				if limiter != nil && limit > 0 && !limiter.Allow(w, "auth_fail:"+ClientIP(r), limit) {
					metrics.IncRateLimited("auth_fail_ip")
					slog.WarnContext(r.Context(), "rate limit exceeded", "scope", "auth_fail_ip", "client_ip", ClientIP(r), "retry_after", w.Header().Get("Retry-After"))
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_, _ = w.Write([]byte(`{"error":"Too Many Requests"}`))
					return
				}
				slog.DebugContext(r.Context(), "auth rejected", "reason", reason)
				rejectSession(w, false)
				return
			}
			id := claims.UserID
			RecordUserID(r.Context(), id)
			ctx := context.WithValue(infralogging.WithUserID(r.Context(), id), userIDKey{}, id)
			next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, claimsKey{}, claims)))
		})
	}
}
