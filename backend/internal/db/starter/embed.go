package starter

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

//go:embed dutch_essentials.json
var rawDataset []byte

// Dataset defines the embedded starter public deck and companion lookup/corpus entries.
type Dataset struct {
	Deck            Deck             `json:"deck"`
	Words           []Word           `json:"words"`
	DictEntries     []DictEntry      `json:"dict_entries"`
	DictForms       []DictForm       `json:"dict_forms"`
	CorpusSentences []CorpusSentence `json:"corpus_sentences"`
}

// Deck describes the starter public deck metadata.
type Deck struct {
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Series      string `json:"series"`
	Level       string `json:"level"`
	SourceType  string `json:"source_type"`
}

// Word describes a single starter vocabulary entry.
type Word struct {
	Section      string        `json:"section"`
	Lemma        string        `json:"lemma"`
	Syllables    string        `json:"syllables"`
	Variants     []string      `json:"variants"`
	IsReflexive  bool          `json:"is_reflexive"`
	IPA          string        `json:"ipa"`
	POS          string        `json:"pos"`
	Poses        []string      `json:"poses"`
	Article      *string       `json:"article"`
	Plural       *string       `json:"plural"`
	Conjugations *Conjugations `json:"conjugations"`
	Senses       []Sense       `json:"senses"`
	Examples     []Example     `json:"examples"`
	Collocations []Collocation `json:"collocations"`
	Derivatives  []Derivative  `json:"derivatives"`
	Morphology   *Morphology   `json:"morphology"`
	Synonyms     []Synonym     `json:"synonyms"`
	AudioWordURL string        `json:"audio_word_url"`
}

// Conjugations stores Dutch verb inflection forms.
type Conjugations struct {
	IsSeparable    bool   `json:"is_separable"`
	Auxiliary      string `json:"auxiliary"`
	PresentSG      string `json:"present_sg"`
	PastSG         string `json:"past_sg"`
	PastPL         string `json:"past_pl"`
	PastParticiple string `json:"past_participle"`
}

// Sense holds one bilingual meaning scoped to a part of speech.
type Sense struct {
	POS         string  `json:"pos"`
	NL          string  `json:"nl"`
	EN          string  `json:"en"`
	ZH          string  `json:"zh"`
	Article     *string `json:"article"`
	IsReflexive bool    `json:"is_reflexive"`
}

// Example stores one bilingual sentence with highlighted target tokens.
type Example struct {
	ID          int      `json:"id"`
	NL          string   `json:"nl"`
	EN          string   `json:"en"`
	ZH          string   `json:"zh"`
	TargetForms []string `json:"target_forms"`
	AudioURL    *string  `json:"audio_url"`
}

// Collocation stores a frequent phrase containing the word.
type Collocation struct {
	Phrase string `json:"phrase"`
	EN     string `json:"en"`
	ZH     string `json:"zh"`
}

// Derivative stores a related word form.
type Derivative struct {
	Word string `json:"word"`
	POS  string `json:"pos"`
	EN   string `json:"en"`
	ZH   string `json:"zh"`
}

// Morphology breaks a word into morphemes with a bilingual summary.
type Morphology struct {
	Parts     []MorphPart `json:"parts"`
	Summary   string      `json:"summary"`
	SummaryZH string      `json:"summary_zh"`
}

// MorphPart describes one morpheme.
type MorphPart struct {
	Piece     string `json:"piece"`
	Type      string `json:"type"`
	Meaning   string `json:"meaning"`
	MeaningZH string `json:"meaning_zh"`
}

// Synonym stores a related word and its nuance.
type Synonym struct {
	Word     string `json:"word"`
	POS      string `json:"pos"`
	EN       string `json:"en"`
	ZH       string `json:"zh"`
	Nuance   string `json:"nuance"`
	NuanceZH string `json:"nuance_zh"`
}

// DictEntry mirrors a dict_entries row.
type DictEntry struct {
	Lemma     string    `json:"lemma"`
	IPA       *string   `json:"ipa"`
	POS       string    `json:"pos"`
	Article   *string   `json:"article"`
	ENMeaning string    `json:"en_meaning"`
	Entries   []DictPOS `json:"entries"`
}

// DictPOS stores one part-of-speech sense block inside dict_entries.entries.
type DictPOS struct {
	POS     string   `json:"pos"`
	Article *string  `json:"article"`
	IPA     *string  `json:"ipa"`
	Senses  []string `json:"senses"`
}

// DictForm mirrors a dict_forms inflection mapping.
type DictForm struct {
	Form  string `json:"form"`
	Lemma string `json:"lemma"`
}

// CorpusSentence mirrors a corpus_sentences row.
type CorpusSentence struct {
	NL           string `json:"nl"`
	EN           string `json:"en"`
	Source       string `json:"source"`
	Register     string `json:"register"`
	WordCount    int    `json:"word_count"`
	QualityScore int    `json:"quality_score"`
}

// Load decodes the embedded starter dataset.
func Load() (Dataset, error) {
	var ds Dataset
	if err := json.Unmarshal(rawDataset, &ds); err != nil {
		return Dataset{}, fmt.Errorf("decode starter dataset: %w", err)
	}
	return ds, nil
}

// Validate checks structural and content invariants on the starter dataset.
func Validate(ds Dataset) error {
	if ds.Deck.Slug != "dutch-essentials" {
		return fmt.Errorf("invalid starter deck slug %q", ds.Deck.Slug)
	}
	if strings.TrimSpace(ds.Deck.Name) == "" || strings.TrimSpace(ds.Deck.Description) == "" {
		return errors.New("starter deck name and description are required")
	}
	if ds.Deck.Series != "starter" || ds.Deck.Level != "mixed" || ds.Deck.SourceType != "curated" {
		return fmt.Errorf("invalid starter deck metadata: series=%q level=%q source_type=%q", ds.Deck.Series, ds.Deck.Level, ds.Deck.SourceType)
	}
	if len(ds.Words) != 100 {
		return fmt.Errorf("expected 100 starter words, got %d", len(ds.Words))
	}

	seenLemmas := make(map[string]bool, len(ds.Words))
	articleNouns := 0
	fullVerbs := 0
	separableVerbs := 0
	multiPOS := 0

	for i, w := range ds.Words {
		if strings.TrimSpace(w.Section) == "" {
			return fmt.Errorf("word %d (%q): missing section", i, w.Lemma)
		}
		if strings.TrimSpace(w.Lemma) == "" || seenLemmas[w.Lemma] {
			return fmt.Errorf("word %d: invalid or duplicate lemma %q", i, w.Lemma)
		}
		seenLemmas[w.Lemma] = true
		if w.Variants == nil || len(w.Variants) != 0 {
			return fmt.Errorf("word %q: variants must be an empty array", w.Lemma)
		}
		if strings.ReplaceAll(w.Syllables, "·", "") != w.Lemma || strings.TrimSpace(w.IPA) == "" {
			return fmt.Errorf("word %q: invalid syllables or ipa", w.Lemma)
		}
		if err := validateIPA(w.Lemma, w.IPA); err != nil {
			return err
		}
		if w.AudioWordURL != "/audio/words/"+w.Lemma+".mp3" {
			return fmt.Errorf("word %q: unexpected audio_word_url %q", w.Lemma, w.AudioWordURL)
		}
		if len(w.Poses) == 0 || !slices.Contains(w.Poses, w.POS) {
			return fmt.Errorf("word %q: pos %q must be present in poses %v", w.Lemma, w.POS, w.Poses)
		}
		if len(w.Poses) >= 2 {
			multiPOS++
		}
		isNoun := w.POS == "noun" || slices.Contains(w.Poses, "noun")
		if isNoun {
			if w.Article == nil || (*w.Article != "de" && *w.Article != "het" && *w.Article != "de/het") {
				return fmt.Errorf("word %q: noun requires valid article", w.Lemma)
			}
			if w.Plural == nil || strings.TrimSpace(*w.Plural) == "" {
				return fmt.Errorf("word %q: noun requires plural", w.Lemma)
			}
			if *w.Article == "de" || *w.Article == "het" {
				articleNouns++
			}
		}
		isVerb := w.POS == "verb" || slices.Contains(w.Poses, "verb")
		if isVerb {
			c := w.Conjugations
			if c == nil {
				return fmt.Errorf("word %q: verb requires conjugations", w.Lemma)
			}
			if c.Auxiliary != "hebben" && c.Auxiliary != "zijn" && c.Auxiliary != "hebben/zijn" {
				return fmt.Errorf("word %q: invalid auxiliary %q", w.Lemma, c.Auxiliary)
			}
			if strings.TrimSpace(c.PresentSG) == "" || strings.TrimSpace(c.PastSG) == "" ||
				strings.TrimSpace(c.PastPL) == "" || strings.TrimSpace(c.PastParticiple) == "" {
				return fmt.Errorf("word %q: incomplete conjugations", w.Lemma)
			}
			fullVerbs++
			if c.IsSeparable {
				separableVerbs++
			}
		}
		for _, pos := range w.Poses {
			if !slices.ContainsFunc(w.Senses, func(s Sense) bool { return s.POS == pos }) {
				return fmt.Errorf("word %q: missing sense for %q", w.Lemma, pos)
			}
		}
		for _, s := range w.Senses {
			if !slices.Contains(w.Poses, s.POS) || strings.TrimSpace(s.NL) == "" || strings.TrimSpace(s.EN) == "" {
				return fmt.Errorf("word %q: incomplete sense", w.Lemma)
			}
		}
		if len(w.Examples) < 2 {
			return fmt.Errorf("word %q: requires at least 2 examples", w.Lemma)
		}
		for _, ex := range w.Examples {
			if ex.ID <= 0 || strings.TrimSpace(ex.NL) == "" || strings.TrimSpace(ex.EN) == "" {
				return fmt.Errorf("word %q: incomplete example", w.Lemma)
			}
			if ex.AudioURL != nil {
				return fmt.Errorf("word %q: starter example audio_url must be nil", w.Lemma)
			}
			if len(ex.TargetForms) == 0 {
				return fmt.Errorf("word %q: example %d missing target_forms", w.Lemma, ex.ID)
			}
			nlLower := strings.ToLower(ex.NL)
			for _, form := range ex.TargetForms {
				if strings.TrimSpace(form) == "" || !strings.Contains(nlLower, strings.ToLower(form)) {
					return fmt.Errorf("word %q: example %d target_form %q not found in %q", w.Lemma, ex.ID, form, ex.NL)
				}
			}
		}
		if len(w.Collocations) < 2 || len(w.Derivatives) < 2 || len(w.Synonyms) == 0 {
			return fmt.Errorf("word %q: requires two collocations, two derivatives and a synonym", w.Lemma)
		}
		if w.Morphology == nil || len(w.Morphology.Parts) == 0 || strings.TrimSpace(w.Morphology.Summary) == "" {
			return fmt.Errorf("word %q: morphology must be non-empty", w.Lemma)
		}
	}

	if articleNouns < 40 {
		return fmt.Errorf("expected at least 40 de/het nouns, got %d", articleNouns)
	}
	if fullVerbs < 35 {
		return fmt.Errorf("expected at least 35 verbs with conjugations, got %d", fullVerbs)
	}
	if separableVerbs < 10 {
		return fmt.Errorf("expected at least 10 separable verbs, got %d", separableVerbs)
	}
	if multiPOS < 5 {
		return fmt.Errorf("expected at least 5 multi-POS words, got %d", multiPOS)
	}

	dictLemmas := make(map[string]bool, len(ds.DictEntries))
	for _, entry := range ds.DictEntries {
		if strings.TrimSpace(entry.Lemma) == "" || dictLemmas[entry.Lemma] {
			return fmt.Errorf("invalid or duplicate dict entry %q", entry.Lemma)
		}
		if strings.TrimSpace(entry.POS) == "" || strings.TrimSpace(entry.ENMeaning) == "" || len(entry.Entries) == 0 {
			return fmt.Errorf("incomplete dict entry %q", entry.Lemma)
		}
		dictLemmas[entry.Lemma] = true
	}
	for lemma := range seenLemmas {
		if !dictLemmas[lemma] {
			return fmt.Errorf("starter word %q missing from dict_entries", lemma)
		}
	}
	forms := make(map[DictForm]bool, len(ds.DictForms))
	for _, form := range ds.DictForms {
		if strings.TrimSpace(form.Form) == "" || !dictLemmas[form.Lemma] || forms[form] {
			return fmt.Errorf("invalid dict form %q -> %q", form.Form, form.Lemma)
		}
		forms[form] = true
	}
	for lemma := range dictLemmas {
		if !forms[DictForm{Form: lemma, Lemma: lemma}] {
			return fmt.Errorf("missing base form for %q", lemma)
		}
	}

	seenSentences := make(map[string]bool, len(ds.CorpusSentences))
	for _, s := range ds.CorpusSentences {
		nl := strings.TrimSpace(s.NL)
		if nl == "" || strings.TrimSpace(s.EN) == "" || seenSentences[nl] {
			return fmt.Errorf("invalid or duplicate corpus sentence %q", s.NL)
		}
		seenSentences[nl] = true
		if s.Source != "curated" {
			return fmt.Errorf("corpus sentence %q: invalid source %q", nl, s.Source)
		}
		if s.Register != "spoken" && s.Register != "neutral" && s.Register != "formal" {
			return fmt.Errorf("corpus sentence %q: invalid register %q", nl, s.Register)
		}
		words := len(strings.Fields(nl))
		if s.WordCount != words || s.WordCount < 1 || s.WordCount > 40 {
			return fmt.Errorf("corpus sentence %q: word_count=%d does not match %d tokens", nl, s.WordCount, words)
		}
		if s.QualityScore < 82 || s.QualityScore > 97 {
			return fmt.Errorf("corpus sentence %q: invalid quality_score %d", nl, s.QualityScore)
		}
	}
	return nil
}

func validateIPA(lemma, ipa string) error {
	if strings.Contains(ipa, "/") {
		return fmt.Errorf("word %q: ipa %q must not contain slashes", lemma, ipa)
	}
	return nil
}
