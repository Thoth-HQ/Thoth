package domaindictionary

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeLookupQuery(t *testing.T) {
	for _, tc := range []struct{ raw, primary, fallback string }{
		{" «LIEPEN!» ", "LIEPEN", "LIEPEN"},
		{"’t", "'t", "t"}, {"'s", "'s", "s"}, {"o.a.", "o.a.", "o.a"}, {"a.u.b.", "a.u.b.", "a.u.b"},
		{"'lopen'", "'lopen'", "lopen"}, {"liepen.", "liepen.", "liepen"},
		{" «cafe\u0301-auto’s!» ", "café-auto's", "café-auto's"},
		{strings.Repeat("é", 100), strings.Repeat("é", 100), strings.Repeat("é", 100)},
	} {
		primary, fallback, err := NormalizeLookupQuery(tc.raw)
		if err != nil || primary != tc.primary || fallback != tc.fallback {
			t.Errorf("%q: got %q, %q, %v", tc.raw, primary, fallback, err)
		}
	}
	for _, raw := range []string{"", " ", "...", "?!", "\xff", "a\x00b", strings.Repeat("é", 101)} {
		if _, _, err := NormalizeLookupQuery(raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestAudioLemma(t *testing.T) {
	if _, err := NormalizeAudioLemma(strings.Repeat("é", 300)); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{"../etc/passwd", "a/b", "/huis", "huis\\", "..huis", "a\nb", "\twoord", "a\x00b", "\xff", "", "?!", strings.Repeat("é", 301)} {
		if _, err := NormalizeAudioLemma(raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("accepted %q", raw)
		}
	}
	lemma, err := NormalizeAudioLemma(" «cafe\u0301-auto’s!» ")
	if err != nil || lemma != "café-auto's" {
		t.Fatal(lemma, err)
	}
	if AudioFilename("café") != "850f7dc43910ff890f88.mp3" || AudioFilename("auto-2") != "auto-2.mp3" {
		t.Fatal("incorrect audio filename")
	}
	for _, lemma := range []string{"Amsterdam", "fiets/bel", "a.b", ""} {
		if got := AudioFilename(lemma); len(got) != 24 || !strings.HasSuffix(got, ".mp3") || strings.ContainsAny(got, `/\`) {
			t.Errorf("unsafe filename %q", got)
		}
	}
}

func TestSearchInput(t *testing.T) {
	q, p, err := NormalizeSearchQuery(" «cafe\u0301’s%_\\!» ")
	if err != nil || q != `café's%_\` || p != `café's\%\_\\%` {
		t.Fatal(q, p, err)
	}
	for _, raw := range []string{"", "   ", "\u00a0", " !! ", "a\x00", "\xff", "\na", "a\u007f", strings.Repeat("é", 65)} {
		if _, _, err := NormalizeSearchQuery(raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("accepted %q", raw)
		}
	}
	if _, _, err := NormalizeSearchQuery(strings.Repeat("é", 64)); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{"", "0", "31", "1.5", "-1", "+1", " 1", "1 ", "999999999999999999999"} {
		if _, err := ValidateSearchLimit(raw); !errors.Is(err, ErrInvalidInput) {
			t.Error(raw)
		}
	}
	for _, raw := range []string{"1", "30"} {
		if _, err := ValidateSearchLimit(raw); err != nil {
			t.Fatal(err)
		}
	}
}
