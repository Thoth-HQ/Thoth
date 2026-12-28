package infradictionary

import (
	"encoding/json"
	"testing"

	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/dictionary"
)

func TestGrammarDualVerb(t *testing.T) {
	e := d.Entry{Lemma: "voorkomen", Pos: new("verb")}
	addGrammar(&e, db.LookupTokenRow{Entries: json.RawMessage(`[
 {"pos":"verb","separable":"insep","auxiliary":"hebben","conjugation":{"past_sg":"voorkwam"}},
 {"pos":"verb","separable":"sep","auxiliary":"zijn","conjugation":{"past_sg":"kwam voor"}},
 {"pos":"verb","separable":"sep"}]`)})
	if e.Auxiliary != "hebben" || e.Separable != "insep" || e.Conjugation == nil || e.Conjugation.PastSG != "voorkwam" || len(e.RelatedLemmas) != 1 || e.RelatedLemmas[0].Separable != "sep" {
		t.Fatal(e)
	}
}

func TestGrammarAbsent(t *testing.T) {
	var e d.Entry
	addGrammar(&e, db.LookupTokenRow{Conjugations: json.RawMessage(`{"auxiliary":"unknown"}`), Collocations: json.RawMessage(`[null,{"phrase":"  "},{}]`), Morphology: json.RawMessage(`{"degrees":{}}`)})
	if e.Conjugation != nil || e.Degrees != nil || e.Separable != "" || e.Auxiliary != "" || len(e.Collocations) != 0 || len(e.RelatedLemmas) != 0 {
		t.Fatal(e)
	}
}

func TestRelatedVerbFromCuratedPoses(t *testing.T) {
	e := d.Entry{Lemma: "wagen", Pos: new("noun"), Poses: []string{"noun", "verb"}, Senses: []d.WordSense{{Pos: "verb"}}}
	addGrammar(&e, db.LookupTokenRow{Conjugations: json.RawMessage(`{"is_separable":false}`)})
	if len(e.RelatedLemmas) != 1 || e.RelatedLemmas[0].Separable != "insep" {
		t.Fatal(e)
	}
}
