package interfaceshttpmiddleware

import (
	"crypto/sha256"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/go-chi/chi/v5/middleware"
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
