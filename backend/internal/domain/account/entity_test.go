package domainaccount

import (
	"errors"
	"strings"
	"testing"
)

func TestEmail(t *testing.T) {
	email := NormalizeEmail("  Learner+NL@Example.COM\t")
	if email != "learner+nl@example.com" || ValidateEmail(email) != nil {
		t.Fatal("valid email rejected")
	}
	for _, input := range []string{"", "bad", "a@localhost", "a b@example.com", "Name <a@example.com>", "a@exa\u2003mple.com"} {
		if !errors.Is(ValidateEmail(input), ErrInvalidInput) {
			t.Errorf("accepted %q", input)
		}
	}
}

func TestPasswordLimits(t *testing.T) {
	for _, tc := range []struct {
		password string
		valid    bool
	}{
		{strings.Repeat("界", 7), false}, {strings.Repeat("界", 8), true},
		{strings.Repeat("界", 24), true}, {strings.Repeat("界", 25), false},
		{strings.Repeat("a", 72), true}, {strings.Repeat("a", 73), false},
	} {
		var want error
		if !tc.valid {
			want = ErrInvalidInput
		}
		if !errors.Is(ValidatePassword(tc.password), want) || !errors.Is(ValidateSeedPassword(tc.password), want) {
			t.Errorf("incorrect validation for %d bytes", len(tc.password))
		}
	}
	if ValidatePassword("changeme") != nil || !errors.Is(ValidateSeedPassword("changeme"), ErrInvalidInput) {
		t.Fatal("placeholder rule must apply only to seed credentials")
	}
}
