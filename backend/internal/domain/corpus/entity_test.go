package domaincorpus

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestNormalizeQuery(t *testing.T) {
	got, err := NormalizeQuery("  ’t\u00a0  cafe\u0301  ")
	if err != nil || got != "'t café" {
		t.Fatal(got, err)
	}
	for _, raw := range []string{"", "  ", "a\x00", "\n", "a\tb", "b\x7f", "\xff", strings.Repeat("é", 101)} {
		if _, err := NormalizeQuery(raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("accepted %q", raw)
		}
	}
	if _, err := NormalizeQuery(strings.Repeat("é", 100)); err != nil {
		t.Fatal(err)
	}
}

func TestRegisters(t *testing.T) {
	for raw, want := range map[string]Register{"": All, "all": All, "spoken": Spoken, "neutral": Neutral, "formal": Formal} {
		if got, err := ParseRegister(raw); err != nil || got != want {
			t.Fatal(raw, got, err)
		}
	}
	for _, raw := range []string{"spoken ", "FORMAL", "other"} {
		if _, err := ParseRegister(raw); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(raw)
		}
	}
}

func TestSearchSyntax(t *testing.T) {
	if got := BuildFTSQuery([]string{"!fiets:*| (boom)", "'été' <-> 2", "&"}); got != "fiets & boom | été & 2" {
		t.Fatal(got)
	}
	if got := BuildFTSQuery([]string{"%_ ! & | :*"}); got != "" {
		t.Fatal(got)
	}
	if got := EscapeLike(`10%\_`); got != `10\%\\\_` {
		t.Fatal(got)
	}
	if got := WordPattern([]string{"a.*", "bel op"}); got != `\m(a\.\*|bel\M.*\mop)\M` {
		t.Fatal(got)
	}
}

func TestFormsAndHighlights(t *testing.T) {
	word := WordContext{Lemma: "opbellen", Conjugations: Conjugations{
		IsSeparable: true, PresentSG: "belt op", PastSG: "belde op", PastPL: "belden op", PastParticiple: "opgebeld",
	}}
	forms := ExpandWordForms(word, []string{"opgebeld", "OPBELLEN", "opbelt", ""})
	if !slices.Equal(forms, []string{"opbellen", "belt op", "belde op", "belden op", "opgebeld", "bel op", "opbelt"}) {
		t.Fatal(forms)
	}
	if got := FindHighlights("Bel je me op? Bel!", nil, forms); !slices.Equal(got, []string{"Bel", "op"}) {
		t.Fatal(got)
	}
	if got := FindHighlights("Ik heb hem op maandag opgebeld.", nil, forms); !slices.Equal(got, []string{"opgebeld"}) {
		t.Fatal(got)
	}
	forms = ExpandWordForms(WordContext{Lemma: "fiets", Plural: "fietsen", Variants: []string{"rijwiel"}}, []string{"fietsje"})
	if got := FindHighlights("’t Rijwiel, de fietser en twee fietsen.", []string{"'t"}, forms); !slices.Equal(got, []string{"’t", "Rijwiel", "fietsen"}) {
		t.Fatal(got)
	}
	if got := FindHighlights("O.a. e-bikes en auto’s.", []string{"o.a.", "auto's", "bikes"}, nil); !slices.Equal(got, []string{"O.a.", "auto’s"}) {
		t.Fatal(got)
	}
	if got := FindHighlights("Fietser.", []string{"fiets"}, nil); got == nil || len(got) > 0 {
		t.Fatal(got)
	}
}
