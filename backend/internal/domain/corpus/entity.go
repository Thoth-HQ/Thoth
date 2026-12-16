package domaincorpus

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

type Register string

const (
	All     Register = ""
	Spoken  Register = "spoken"
	Formal  Register = "formal"
	Neutral Register = "neutral"
)

type Sentence struct {
	ID         int64
	NL, EN     string
	Register   Register
	WordCount  int
	Highlights []string
}

type Conjugations struct {
	IsSeparable                               bool
	PresentSG, PastSG, PastPL, PastParticiple string
}

type WordContext struct {
	ID            int64
	Lemma, Plural string
	Variants      []string
	Conjugations  Conjugations
	Examples      []string
}

func normalize(raw string) string {
	return strings.ReplaceAll(norm.NFC.String(raw), "’", "'")
}

func NormalizeQuery(raw string) (string, error) {
	if !utf8.ValidString(raw) || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return "", ErrInvalidInput
	}
	query := strings.Join(strings.Fields(normalize(raw)), " ")
	if query == "" || utf8.RuneCountInString(query) > 100 {
		return "", ErrInvalidInput
	}
	return query, nil
}

func ParseRegister(raw string) (Register, error) {
	switch Register(raw) {
	case All, "all":
		return All, nil
	case Spoken, Formal, Neutral:
		return Register(raw), nil
	default:
		return All, ErrInvalidInput
	}
}

// Each form is an alternative. All tokens within a form must match.
func BuildFTSQuery(terms []string) string {
	var alternatives []string
	for _, term := range terms {
		parts := strings.FieldsFunc(term, func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		})
		if len(parts) != 0 {
			alternatives = append(alternatives, strings.Join(parts, " & "))
		}
	}
	return strings.Join(alternatives, " | ")
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`)

func EscapeLike(raw string) string {
	return likeEscaper.Replace(raw)
}

func ExpandWordForms(word WordContext, dictForms []string) []string {
	var forms []string
	seen := make(map[string]bool)
	add := func(raw string) {
		form, err := NormalizeQuery(raw)
		key := strings.ToLower(form)
		if err == nil && !seen[key] {
			forms = append(forms, form)
			seen[key] = true
		}
	}
	add(word.Lemma)
	if word.Plural != "uncountable" && !strings.HasPrefix(word.Plural, "-") {
		add(word.Plural)
	}
	for _, v := range word.Variants {
		add(v)
	}
	c := word.Conjugations
	add(c.PresentSG)
	add(c.PastSG)
	add(c.PastPL)
	add(c.PastParticiple)
	// Keep the particle attached to each stem, including the first person singular.
	if parts := strings.Fields(c.PresentSG); c.IsSeparable && len(parts) == 2 && strings.HasSuffix(parts[0], "t") {
		add(strings.TrimSuffix(parts[0], "t") + " " + parts[1])
	}
	for _, form := range dictForms {
		add(form)
	}
	return forms
}

// A Dutch infinitive can appear inflected with intervening words before the preposition.
func PhraseForms(query string) []string {
	forms := []string{query}
	first, rest, ok := strings.Cut(query, " ")
	if ok && strings.HasSuffix(strings.ToLower(first), "en") && utf8.RuneCountInString(first) > 4 {
		forms = append(forms, first[:len(first)-2]+" "+rest)
	}
	return forms
}

// PostgreSQL drops stop words from tsquery, including separable particles.
func WordPattern(forms []string) string {
	var alternatives []string
	for _, form := range forms {
		parts := strings.Fields(form)
		if len(parts) == 0 {
			continue
		}
		for i, part := range parts {
			parts[i] = regexp.QuoteMeta(part)
		}
		alternatives = append(alternatives, strings.Join(parts, `\M.*\m`))
	}
	if len(alternatives) == 0 {
		return ""
	}
	return `\m(` + strings.Join(alternatives, "|") + `)\M`
}

var dutchToken = regexp.MustCompile(`(?i)(?:\pL\.){2,}|(?:['’][tsnk]|[\pL\pN][\pL\pM\pN]*)(?:[-'’‐‑][\pL\pN][\pL\pM\pN]*)*`)

func FindHighlights(nl string, queryTerms, expandedForms []string) []string {
	tokens := dutchToken.FindAllString(nl, -1)
	keys := make([]string, len(tokens))
	for i, token := range tokens {
		keys[i] = strings.ToLower(normalize(token))
	}
	wanted := make(map[string]bool)
	for _, terms := range [][]string{queryTerms, expandedForms} {
		for _, term := range terms {
			parts := dutchToken.FindAllString(strings.ToLower(normalize(term)), -1)
			if containsInOrder(keys, parts) {
				for _, part := range parts {
					wanted[part] = true
				}
			}
		}
	}
	highlights := []string{}
	for i, key := range keys {
		if wanted[key] {
			highlights = append(highlights, tokens[i])
			delete(wanted, key)
		}
	}
	return highlights
}

func containsInOrder(tokens, parts []string) bool {
	for _, part := range parts {
		i := slices.Index(tokens, part)
		if i < 0 {
			return false
		}
		tokens = tokens[i+1:]
	}
	return true
}
