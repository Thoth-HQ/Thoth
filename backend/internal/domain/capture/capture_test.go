package domaincapture

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestExtract(t *testing.T) {
	got := Extract("Fiets fiets foto’s!\nA " + strings.Repeat("x", 65) + " café")
	if len(got) != 3 || got[0].Surface != "Fiets" || got[1].Lemma != "foto's" || got[2].Lemma != "café" || got[0].Sentence != "Fiets fiets foto's!" {
		t.Fatal(got)
	}
}

func TestExtractBounds(t *testing.T) {
	long := strings.Repeat("a", 400) + " " + strings.Repeat("b", 400) + " fiets"
	got := Extract(long)
	if len(got) != 1 || got[0].Lemma != "fiets" || utf8.RuneCountInString(got[0].Sentence) > 500 || !strings.Contains(got[0].Sentence, "fiets") {
		t.Fatal(got)
	}
	if got := Extract(strings.Repeat("x", 65) + "\nA\nfiets\nFIETS fiets"); len(got) != 1 || got[0].Lemma != "fiets" || got[0].Surface != "fiets" || got[0].Sentence != "fiets" {
		t.Fatal(got)
	}
}

func TestCategoryAndValid(t *testing.T) {
	for _, c := range []string{"packaging", "street_sign", "menu", "document", "other"} {
		if !Category(c) {
			t.Fatal(c)
		}
	}
	for _, c := range []string{"", "Packaging", "unknown", "menu "} {
		if Category(c) {
			t.Fatal(c)
		}
	}
	if Valid("a\x00b", 10) || Valid(string([]byte{0xff}), 10) || !Valid(strings.Repeat("é", 5), 5) || Valid(strings.Repeat("é", 6), 5) {
		t.Fatal("validity rules")
	}
}

func TestDutchShortForms(t *testing.T) {
	for _, quote := range []string{"'", "’"} {
		got := Extract(quote + "t " + quote + "s, o.a. A.U.B. d.w.z. m.b.t. t.o.v. z.s.m. 'straat' foto’s")
		want := strings.Fields("'t 's o.a. a.u.b. d.w.z. m.b.t. t.o.v. z.s.m. straat foto's")
		if len(got) != len(want) {
			t.Fatal(got)
		}
		for i, tok := range got {
			if tok.Lemma != want[i] {
				t.Fatal(tok)
			}
		}
	}
}
