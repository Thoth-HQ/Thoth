package infrapersistence

import (
	"math"
	"testing"
)

func TestCount(t *testing.T) {
	for n, want := range map[int]int32{-1: 0, 0: 0, 42: 42, math.MaxInt32: math.MaxInt32, math.MaxInt: math.MaxInt32} {
		if got := Count(n); got != want {
			t.Errorf("Count(%d) = %d, want %d", n, got, want)
		}
	}
}
