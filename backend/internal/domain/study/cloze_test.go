package domainstudy

import (
	"errors"
	"slices"
	"testing"
)

func TestBuildClozeBlanks(t *testing.T) {
	stem := ClozeBlank{3, 6, "bel", "stem"}
	double := []ClozeBlank{stem, {17, 19, "op", "particle"}}
	for _, tc := range []struct {
		nl              string
		forms           []string
		surface, prefix string
		want            []ClozeBlank
		degraded        bool
	}{
		{"Ik bel je morgen op.", []string{"bel", "op"}, "", "op", double, false},
		{"Ik bel je morgen op.", nil, "BEL", "op", double, false},
		{"Ik bel je morgen OP!”)", nil, "bel", "op", []ClozeBlank{stem, {17, 19, "OP", "particle"}}, false},
		{"Ik bel je op maandag op.", nil, "bel", "op", []ClozeBlank{stem}, true},
		{"Ik bel je op maandag.", nil, "bel", "op", []ClozeBlank{stem}, true},
		{"Ik bel je morgen.", nil, "bel", "op", []ClozeBlank{stem}, true},
		{"Ik bel je morgen.", nil, "bel", "", []ClozeBlank{{3, 6, "bel", "target"}}, false},
		{"Ik bel je op.", nil, "op", "op", []ClozeBlank{{10, 12, "op", "stem"}}, true},
		{"Één café.", []string{"één", "CAFÉ"}, "", "", []ClozeBlank{{0, 3, "Één", "target"}, {4, 8, "café", "target"}}, false},
		{"Één café.", nil, "café", "", []ClozeBlank{{4, 8, "café", "target"}}, false},
		{"Ik bel je op.", []string{"op", "bel"}, "bel", "op", nil, false},
		{"Ik bel je op.", []string{"bel", "bel"}, "", "", nil, false},
		{"De bel2 gaat.", nil, "bel", "", nil, false},
		{"Ik belde.", nil, "bel", "op", nil, false},
		{"Één café.", nil, "", "", nil, false},
	} {
		got, degraded, ok := BuildClozeBlanks(tc.nl, tc.forms, tc.surface, tc.prefix)
		if !slices.Equal(got, tc.want) || degraded != tc.degraded || ok != (tc.want != nil) {
			t.Errorf("%+v: %v %v %v", tc, got, degraded, ok)
		}
		for _, b := range got {
			if string([]rune(tc.nl)[b.Start:b.End]) != b.Answer {
				t.Fatal(b)
			}
		}
	}
}

func TestSeparablePrefixFromWord(t *testing.T) {
	for _, tc := range []struct {
		lemma     string
		syllables *string
		separable bool
		want      string
	}{
		{"opbellen", nil, true, "op"}, {"opbellen", new("Op·bel·len"), true, "op"}, {"opbellen", new("af·bellen"), true, "op"},
		{"opbellen", new("op·bellen"), false, ""}, {"terugkomen", nil, true, "terug"}, {"meedoen", new("meedoen"), true, "mee"},
		{"klaarmaken", new("klaar·ma·ken"), true, "klaar"}, {"bellen", nil, true, ""}, {"op", nil, true, ""},
	} {
		if got := SeparablePrefixFromWord(tc.lemma, tc.syllables, tc.separable); got != tc.want {
			t.Error(tc, got)
		}
	}
}

func TestClozePromptHash(t *testing.T) {
	blanks := []ClozeBlank{{0, 3, "Één", "target"}}
	hash := ClozePromptHash("sentence", "Één.", blanks)
	if len(hash) != 64 || hash != ClozePromptHash("sentence", "Één.", blanks) || hash == ClozePromptHash("capture", "Één.", blanks) || hash == ClozePromptHash("sentence", "Één!", blanks) || hash == ClozePromptHash("sentence", "Één.", nil) {
		t.Fatal(hash)
	}
}

func TestValidateClozeQuery(t *testing.T) {
	q, err := ValidateClozeQuery(ClozeQuery{})
	if err != nil || q.Source != "all" || q.Limit != 10 {
		t.Fatal(q, err)
	}
	for _, q := range []ClozeQuery{{Source: "all", Limit: 1}, {Source: "sentences", Limit: 50}, {Source: "captures", Limit: 10, CaptureID: new(int64(1))}} {
		if got, err := ValidateClozeQuery(q); got != q || err != nil {
			t.Error(q, got, err)
		}
	}
	for _, q := range []ClozeQuery{{Source: "other"}, {Limit: -1}, {Limit: 51}, {WordID: new(int64(0))}, {SentenceID: new(int64(-1))}, {CaptureID: new(int64(0))}} {
		if _, err := ValidateClozeQuery(q); !errors.Is(err, ErrInvalidInput) {
			t.Error(q, err)
		}
	}
}
