package starter

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLoadAndValidate(t *testing.T) {
	ds, err := Load()
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if err := Validate(ds); err != nil {
		t.Fatalf("Validate failed: %v", err)
	}

	raw, err := json.Marshal(ds)
	if err != nil {
		t.Fatalf("Marshal failed: %v", err)
	}
	text := strings.ToLower(string(raw))
	for _, banned := range []string{"testwoord", "testlemma", "routledge"} {
		if strings.Contains(text, banned) {
			t.Fatalf("starter dataset contains unexpected placeholder/source string %q", banned)
		}
	}
	for _, w := range ds.Words {
		if strings.TrimSpace(strings.ToLower(w.Morphology.Summary)) == "wait" {
			t.Fatalf("word %q has placeholder morphology summary", w.Lemma)
		}
	}

	if len(ds.CorpusSentences) < 50 {
		t.Fatalf("expected at least 50 corpus sentences, got %d", len(ds.CorpusSentences))
	}

	var sepCount, multiCount int
	verbChecked := false
	for _, w := range ds.Words {
		if w.Conjugations != nil && w.Conjugations.IsSeparable {
			sepCount++
		}
		if len(w.Poses) >= 2 {
			multiCount++
		}
		if w.Lemma == "voorbereiden" {
			verbChecked = true
			if w.Conjugations == nil || w.Conjugations.PastParticiple != "voorbereid" || !w.Conjugations.IsSeparable {
				t.Fatalf("unexpected voorbereiden conjugations: %+v", w.Conjugations)
			}
		}
	}
	if !verbChecked {
		t.Fatal("missing voorbereiden in starter dataset")
	}
	if sepCount != 10 {
		t.Fatalf("expected 10 separable verbs, got %d", sepCount)
	}
	if multiCount < 5 {
		t.Fatalf("expected at least 5 multi-POS words, got %d", multiCount)
	}
}

func TestStarterInflections(t *testing.T) {
	ds, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	forms := make(map[DictForm]bool)
	for _, f := range ds.DictForms {
		forms[f] = true
	}
	for _, w := range ds.Words {
		check := func(form string) {
			t.Helper()
			if !forms[DictForm{Form: form, Lemma: w.Lemma}] {
				t.Errorf("missing form %q for %q", form, w.Lemma)
			}
		}
		if w.Plural != nil && *w.Plural != "uncountable" {
			check(*w.Plural)
		}
		if c := w.Conjugations; c != nil {
			check(c.PresentSG)
			check(c.PastSG)
			check(c.PastPL)
			check(c.PastParticiple)
		}
		for _, ex := range w.Examples {
			check(strings.ToLower(strings.Join(ex.TargetForms, " ")))
		}
	}
}

func TestChineseTranslations(t *testing.T) {
	ds, err := Load()
	if err != nil || len(ds.Words) != 100 {
		t.Fatal(len(ds.Words), err)
	}
	for _, w := range ds.Words {
		check := func(text string) {
			t.Helper()
			if strings.TrimSpace(text) == "" {
				t.Errorf("%s missing Chinese translation", w.Lemma)
			}
		}
		for _, s := range w.Senses {
			check(s.ZH)
		}
		for _, s := range w.Examples {
			check(s.ZH)
		}
		for _, s := range w.Collocations {
			check(s.ZH)
		}
		for _, s := range w.Derivatives {
			check(s.ZH)
		}
		for _, s := range w.Synonyms {
			check(s.ZH)
			check(s.NuanceZH)
		}
		if w.Morphology == nil {
			t.Fatal(w.Lemma)
		}
		check(w.Morphology.SummaryZH)
		for _, s := range w.Morphology.Parts {
			check(s.MeaningZH)
		}
	}
}
