package domainstudy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"unicode"
)

// ClozeBlank uses UTF-8 rune offsets in NL, inclusive at Start and exclusive at End.
type ClozeBlank struct {
	Start, End   int
	Answer, Kind string
}

type ClozeQuery struct {
	Source                        string
	Limit                         int
	SentenceID, CaptureID, WordID *int64
}

type ClozeItem struct {
	SourceType                   string
	SourceID                     int64
	WordID                       *int64
	TargetKind, TargetKey, Lemma string
	Article                      *string
	EN, NL                       string
	Blanks                       []ClozeBlank
	AudioURL                     *string
	PromptHash                   string
	DegradedSingleBlank          bool
}

func ValidateClozeQuery(q ClozeQuery) (ClozeQuery, error) {
	if q.Source == "" {
		q.Source = "all"
	}
	if q.Limit == 0 {
		q.Limit = 10
	}
	if (q.Source != "all" && q.Source != "sentences" && q.Source != "captures") || q.Limit < 1 || q.Limit > 50 {
		return ClozeQuery{}, ErrInvalidInput
	}
	for _, id := range []*int64{q.SentenceID, q.CaptureID, q.WordID} {
		if id != nil && *id <= 0 {
			return ClozeQuery{}, ErrInvalidInput
		}
	}
	return q, nil
}

func SeparablePrefixFromWord(lemma string, syllables *string, isSeparable bool) string {
	if !isSeparable {
		return ""
	}
	lemma = strings.ToLower(lemma)
	if syllables != nil {
		first, _, ok := strings.Cut(strings.ToLower(*syllables), "·")
		if ok && first != "" && len(first) < len(lemma) && strings.HasPrefix(lemma, first) &&
			strings.IndexFunc(first, func(r rune) bool { return !unicode.IsLetter(r) }) < 0 {
			return first
		}
	}
	best := ""
	for _, prefix := range []string{"aan", "af", "bij", "door", "in", "mee", "na", "om", "onder", "op", "over", "samen", "tegen", "terug", "toe", "uit", "vast", "voor", "weg"} {
		if len(prefix) > len(best) && len(prefix) < len(lemma) && strings.HasPrefix(lemma, prefix) {
			best = prefix
		}
	}
	return best
}

func BuildClozeBlanks(nl string, explicitTargetForms []string, fallbackSurface, separablePrefix string) ([]ClozeBlank, bool, bool) {
	original, lower := []rune(nl), []rune(strings.ToLower(nl))
	word := func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }
	find := func(form string, from int) (ClozeBlank, bool) {
		needle := []rune(strings.ToLower(strings.TrimSpace(form)))
		if len(needle) == 0 {
			return ClozeBlank{}, false
		}
		for i := from; i+len(needle) <= len(lower); i++ {
			end := i + len(needle)
			if (i == 0 || !word(lower[i-1])) && (end == len(lower) || !word(lower[end])) && slices.Equal(lower[i:end], needle) {
				return ClozeBlank{Start: i, End: end, Answer: string(original[i:end]), Kind: "target"}, true
			}
		}
		return ClozeBlank{}, false
	}
	if len(explicitTargetForms) > 0 {
		blanks := make([]ClozeBlank, 0, len(explicitTargetForms))
		from := 0
		for _, form := range explicitTargetForms {
			blank, ok := find(form, from)
			if !ok {
				return nil, false, false
			}
			blanks = append(blanks, blank)
			from = blank.End
		}
		if len(blanks) == 2 && separablePrefix != "" && strings.EqualFold(blanks[1].Answer, separablePrefix) {
			blanks[0].Kind, blanks[1].Kind = "stem", "particle"
		}
		return blanks, false, true
	}
	stem, ok := find(fallbackSurface, 0)
	if !ok {
		return nil, false, false
	}
	if separablePrefix == "" {
		return []ClozeBlank{stem}, false, true
	}
	stem.Kind = "stem"
	// The first occurrence must be clause-final, ruling out earlier prepositions.
	particle, found := find(separablePrefix, 0)
	if found && particle.Start >= stem.End && strings.Trim(string(original[particle.End:]), " \t\r\n.!?,;:\"'»”’)") == "" {
		particle.Kind = "particle"
		return []ClozeBlank{stem, particle}, false, true
	}
	return []ClozeBlank{stem}, true, true
}

func ClozePromptHash(sourceType, nl string, blanks []ClozeBlank) string {
	raw, _ := json.Marshal([]any{sourceType, nl, blanks})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
