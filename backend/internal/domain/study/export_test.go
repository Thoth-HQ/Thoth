package domainstudy

import (
	"errors"
	"testing"
)

func TestExportScope(t *testing.T) {
	for _, scope := range []string{"all", "favorites", "learned", "weak", "mastered", "notes", "sentences"} {
		if got, err := NormalizeExportScope(scope); got != scope || err != nil {
			t.Fatal(scope, got, err)
		}
	}
	if got, err := NormalizeExportScope(""); got != "all" || err != nil {
		t.Fatal(got, err)
	}
	for _, scope := range []string{"ALL", " notes", "other"} {
		if _, err := NormalizeExportScope(scope); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(scope)
		}
	}
}
