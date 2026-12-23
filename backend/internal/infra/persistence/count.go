package infrapersistence

import "math"

// Count bounds nonnegative limits and offsets to the PostgreSQL integer range.
func Count(n int) int32 {
	if n < 0 {
		return 0
	}
	if n > math.MaxInt32 {
		return math.MaxInt32
	}
	return int32(n)
}
