package interfaceshttpmiddleware

import (
	"crypto/sha256"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/go-chi/chi/v5/middleware"

	"thoth/backend/internal/infra/metrics"
)

const maxRateKeys = 16384

type RateLimiter struct {
	mu      sync.Mutex
	windows map[[32]byte][]time.Time
	sweepAt time.Time
}

func NewRateLimiter() *RateLimiter {
	return &RateLimiter{windows: make(map[[32]byte][]time.Time)}
}

// retryAfter records accepted attempts in a rolling one-minute window.
func (l *RateLimiter) retryAfter(key string, limit int, now time.Time) time.Duration {
	digest := sha256.Sum256([]byte(key))
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := now.Add(-time.Minute)
	if !now.Before(l.sweepAt) {
		for k, window := range l.windows {
			if !window[len(window)-1].After(cutoff) {
				delete(l.windows, k)
			}
		}
		l.sweepAt = now.Add(5 * time.Second)
	}
	window := l.windows[digest]
	if window == nil && len(l.windows) >= maxRateKeys {
		return l.sweepAt.Sub(now)
	}
	for len(window) > 0 && !window[0].After(cutoff) {
		window = window[1:]
	}
	if len(window) >= limit {
		return window[0].Sub(cutoff)
	}
	l.windows[digest] = append(window, now)
	return 0
}

func (l *RateLimiter) Allow(w http.ResponseWriter, key string, limit int) bool {
	wait := l.retryAfter(key, limit, time.Now())
	if wait == 0 {
		return true
	}
	w.Header().Set("Retry-After", strconv.Itoa(int((wait+time.Second-1)/time.Second)))
	return false
}

func ClientIP(r *http.Request) string {
	if ip := middleware.GetClientIP(r.Context()); ip != "" {
		return ip
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func LimitByUser(limiter *RateLimiter, scope string, limit int, metrics *inframetrics.Metrics) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			uid, ok := UserIDFromContext(r.Context())
			if !ok || limiter == nil || limit <= 0 {
				next.ServeHTTP(w, r)
				return
			}
			key := fmt.Sprintf("%s:%d", scope, uid)
			if !limiter.Allow(w, key, limit) {
				metrics.IncAPIRateLimited(scope)
				slog.WarnContext(r.Context(), "rate limit exceeded", "scope", scope, "retry_after", w.Header().Get("Retry-After"))
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = w.Write([]byte(`{"error":"Too Many Requests"}`))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
