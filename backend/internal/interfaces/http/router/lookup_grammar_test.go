package interfaceshttprouter_test

import (
	"crypto/rand"
	"encoding/json"
	"testing"

	dto "thoth/backend/internal/interfaces/http/dictionary"
	"thoth/backend/internal/testdb"
)

func TestLookupGrammar(t *testing.T) {
	pool := testdb.Fresh(t)
	_, err := pool.Exec(t.Context(), `
 INSERT INTO words(lemma,pos,poses,senses,examples,conjugations,collocations) VALUES
 ('uittrekken','verb','["verb"]','[{"pos":"verb","en":"take off"}]','[]',
 '{"is_separable":true,"auxiliary":"hebben/zijn","past_sg":"trok uit","past_pl":"trokken uit","past_participle":"uitgetrokken"}',
 '[{"phrase":"een jas uittrekken","en":"take off a coat"}]');
 INSERT INTO dict_entries(lemma,pos,article,entries) VALUES
 ('fiets','noun','de','[{"pos":"noun","article":"de","senses":["bike"]}]'),
 ('fietsen','verb',null,'[{"pos":"verb","senses":["to cycle"]}]'),
 ('snel','adj',null,'[{"pos":"adj","degrees":{"comparative":"sneller","superlative":"snelst"},"senses":["fast"]}]'),
 ('eten','verb',null,'[{"pos":"verb","senses":["eat"]},{"pos":"noun","article":"het","senses":["food"]}]');
 INSERT INTO dict_forms(form,lemma) VALUES ('fietsen','fiets');`)
	check(t, err)
	c := startWithPool(t, true, pool).register(t, rand.Text())
	v := get[dto.Result](t, c, "lookup?word=uittrekken")
	if v.Auxiliary != "hebben / zijn" || v.Separable != "sep" || v.Conjugation == nil || v.Conjugation.PastSG != "trok uit" || v.Conjugation.PastPL != "trokken uit" || v.Conjugation.PastParticiple != "uitgetrokken" || len(v.Collocations) != 1 || v.Collocations[0] != "een jas uittrekken" || len(v.Senses) != 1 {
		t.Fatal(v)
	}
	a := get[dto.Result](t, c, "lookup?word=snel")
	if a.Degrees == nil || a.Degrees.Comparative != "sneller" || a.Degrees.Superlative != "snelst" {
		t.Fatal(a)
	}
	e := get[dto.Result](t, c, "lookup?word=eten")
	if len(e.RelatedLemmas) != 1 || e.RelatedLemmas[0].Pos != "noun" || e.RelatedLemmas[0].Article == nil || *e.RelatedLemmas[0].Article != "het" {
		t.Fatal(e)
	}
	f := get[dto.Result](t, c, "lookup?word=fietsen")
	if len(f.RelatedLemmas) != 1 || len(f.Alternatives) != 1 || f.RelatedLemmas[0].Lemma != f.Alternatives[0] || f.RelatedLemmas[0].Lemma == f.Lemma {
		t.Fatal(f)
	}
	plain := get[map[string]json.RawMessage](t, c, "lookup?word=fiets")
	for _, key := range []string{"auxiliary", "separable", "conjugation", "degrees", "collocations", "related_lemmas"} {
		if _, ok := plain[key]; ok {
			t.Errorf("unexpected %s", key)
		}
	}
	if plain["entries"] == nil || plain["article"] == nil {
		t.Fatal(plain)
	}
}
