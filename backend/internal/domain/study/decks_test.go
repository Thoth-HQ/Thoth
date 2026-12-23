package domainstudy

import (
	"errors"
	"strings"
	"testing"
)

func TestCustomDeckValidation(t *testing.T) {
	name, description := strings.Repeat("字", 80), strings.Repeat("é", 400)
	for _, level := range strings.Fields("a0 a1 a2 b1 b2 c1 c2 a0-a1 b1-b2 c1-c2 mixed") {
		d, err := (CustomDeck{Name: " " + name + " ", Description: " " + description + " ", Level: level}).Normalize()
		if err != nil || d.Name != name || d.Description != description || d.Level != level {
			t.Fatal(d, err)
		}
	}
	d, err := (CustomDeck{Name: "A"}).Normalize()
	if err != nil || d.Level != "mixed" {
		t.Fatal(d, err)
	}
	for _, d := range []CustomDeck{{Name: "  "}, {Name: name + "x"}, {Name: "A", Description: description + "x"}, {Name: "A", Level: "b3"}, {Name: "a\x00b"}} {
		if _, err := d.Normalize(); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(d, err)
		}
	}
	if section, err := NormalizeSection(" " + name + " "); err != nil || section != name {
		t.Fatal(section, err)
	}
	if _, err := NormalizeSection(name + "x"); !errors.Is(err, ErrInvalidInput) {
		t.Fatal(err)
	}
	for _, owned := range []bool{false, true} {
		for _, active := range []bool{false, true} {
			if (errors.Is(ValidateShelfRemoval(owned, active), ErrInvalidInput)) != (owned || active) {
				t.Fatal(owned, active)
			}
		}
	}
}

func TestPullLimits(t *testing.T) {
	for _, n := range []int{-1, 0, 1, 500, 1000, 1001} {
		if (ValidatePull(0, n) == nil) != (n >= 1 && n <= 1000) || !errors.Is(ValidatePull(-1, n), ErrInvalidInput) {
			t.Fatal(n)
		}
	}
}
