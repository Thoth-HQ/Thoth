package infradictionary

import (
	"encoding/json"
	"strings"

	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/dictionary"
)

type forms struct {
	PresentSG      string `json:"present_sg"`
	PastSG         string `json:"past_sg"`
	PastPL         string `json:"past_pl"`
	PastParticiple string `json:"past_participle"`
}

type grammar struct {
	Lemma, Pos, Auxiliary, Separable string
	Article                          *string
	IsSeparable                      *bool `json:"is_separable"`
	Conjugation                      forms
	Degrees                          d.Degrees
	Collocations                     []json.RawMessage
}

func (g grammar) separation() string {
	if g.IsSeparable != nil {
		if *g.IsSeparable {
			return "sep"
		}
		return "insep"
	}
	if g.Separable == "sep" || g.Separable == "insep" {
		return g.Separable
	}
	return ""
}

func (g grammar) apply(e *d.Entry) {
	if e.Separable == "" {
		e.Separable = g.separation()
	}
	if e.Auxiliary == "" {
		switch g.Auxiliary {
		case "hebben", "zijn":
			e.Auxiliary = g.Auxiliary
		case "hebben/zijn", "hebben / zijn":
			e.Auxiliary = "hebben / zijn"
		}
	}
	if e.Conjugation == nil && g.Conjugation != (forms{}) {
		e.Conjugation = new(d.Conjugation(g.Conjugation))
	}
	if e.Degrees == nil && g.Degrees != (d.Degrees{}) {
		e.Degrees = &g.Degrees
	}
	if len(e.Collocations) == 0 {
		for _, raw := range g.Collocations {
			var c struct{ Phrase string }
			if json.Unmarshal(raw, &c) != nil && json.Unmarshal(raw, &c.Phrase) != nil {
				continue
			}
			if phrase := strings.TrimSpace(c.Phrase); phrase != "" {
				e.Collocations = append(e.Collocations, phrase)
			}
		}
	}
}

// Optional metadata is decoded separately so legacy entries remain readable.
func addGrammar(e *d.Entry, row db.LookupTokenRow) {
	var curated grammar
	if len(row.Conjugations) > 0 {
		_ = json.Unmarshal(row.Conjugations, &curated)
		_ = json.Unmarshal(row.Conjugations, &curated.Conjugation)
	}
	if len(row.Collocations) > 0 {
		_ = json.Unmarshal(row.Collocations, &curated.Collocations)
	}
	curated.apply(e)
	var morphology grammar
	if json.Unmarshal(row.Morphology, &morphology) == nil {
		morphology.apply(e)
	}
	var entries []grammar
	if len(row.Entries) > 0 {
		_ = json.Unmarshal(row.Entries, &entries)
	}
	primary := ""
	if e.Pos != nil {
		primary = *e.Pos
	}
	if primary == "" && len(entries) > 0 {
		primary = entries[0].Pos
	}
	add := func(g grammar) {
		if g.Pos == "" {
			return
		}
		if g.Lemma == "" {
			g.Lemma = e.Lemma
		}
		sep := g.separation()
		if g.Lemma == e.Lemma && g.Pos == primary && (sep == "" || e.Separable == "" || sep == e.Separable) {
			g.apply(e)
			return
		}
		if g.Lemma == e.Lemma && g.Pos == "verb" && sep == "" {
			sep = curated.separation()
		}
		if g.Pos != "noun" {
			g.Article = nil
		}
		for i := range e.RelatedLemmas {
			r := &e.RelatedLemmas[i]
			if r.Lemma != g.Lemma || r.Pos != g.Pos || sep != "" && r.Separable != "" && r.Separable != sep {
				continue
			}
			if r.Article == nil {
				r.Article = g.Article
			}
			if r.Separable == "" {
				r.Separable = sep
			}
			return
		}
		e.RelatedLemmas = append(e.RelatedLemmas, d.RelatedLemma{Lemma: g.Lemma, Pos: g.Pos, Article: g.Article, Separable: sep})
	}
	for _, g := range entries {
		add(g)
	}
	for _, sense := range e.Senses {
		add(grammar{Pos: sense.Pos, Article: sense.Article})
	}
	for _, pos := range e.Poses {
		g := grammar{Pos: pos}
		if pos == "noun" {
			g.Article = e.Article
		}
		add(g)
	}
	for _, raw := range row.Related {
		var g grammar
		if json.Unmarshal([]byte(raw), &g) == nil {
			add(g)
		}
	}
}
