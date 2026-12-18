package interfaceshttpmiddleware

import (
	"testing"
	"time"
)

func TestSlidingWindow(t *testing.T) {
	start := time.Now()
	l := NewRateLimiter()
	for _, tc := range []struct {
		key      string
		at, want int
	}{
		{"a", 0, 0}, {"a", 30, 0}, {"a", 31, 29}, {"b", 31, 0}, {"a", 60, 0}, {"a", 61, 29}, {"a", 121, 0},
	} {
		if got := l.retryAfter(tc.key, 2, start.Add(time.Duration(tc.at)*time.Second)); got != time.Duration(tc.want)*time.Second {
			t.Fatal(tc, got)
		}
	}
	if len(l.windows) != 1 {
		t.Fatal("expired keys retained")
	}
}
