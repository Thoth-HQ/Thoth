package domaindictionary

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const LookupAudioPrefix = "/audio/lookup/"

var safeName = regexp.MustCompile("^[a-z0-9-]+$")

type WordSense struct {
	Pos         string
	NL          string
	EN          string
	ZH          string
	Article     *string
	IsReflexive *bool
}

type DictPOSEntry struct {
	Pos     string
	Article *string
	IPA     *string
	Senses  []string
}

type Entry struct {
	Auxiliary, Separable string
	Conjugation          *Conjugation
	Degrees              *Degrees
	Collocations         []string
	RelatedLemmas        []RelatedLemma
	IsFavorite           *bool
	Query                string
	Lemma                string
	InWords              bool
	WordID               *int64
	Article              *string
	Plural               *string
	IPA                  *string
	Pos                  *string
	Poses                []string
	Senses               []WordSense
	Entries              []DictPOSEntry
	AudioURL             string
	Alternatives         []string
}

func NormalizeLookupQuery(rawToken string) (primary, fallback string, err error) {
	if !utf8.ValidString(rawToken) || strings.ContainsRune(rawToken, 0) {
		return "", "", ErrInvalidInput
	}
	token := strings.ReplaceAll(norm.NFC.String(rawToken), "’", "'")
	primary = strings.TrimFunc(token, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(`"“”„«»()[]{},;:!?`, r)
	})
	fallback = strings.TrimSpace(strings.Trim(primary, "'."))
	if fallback == "" || utf8.RuneCountInString(primary) > 100 {
		return "", "", ErrInvalidInput
	}
	return primary, fallback, nil
}

func NormalizeAudioLemma(raw string) (string, error) {
	if strings.ContainsAny(raw, `/\`) || strings.Contains(raw, "..") || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return "", ErrInvalidInput
	}
	token := strings.TrimFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) })
	token = strings.ReplaceAll(norm.NFC.String(token), "’", "'")
	if token == "" || !utf8.ValidString(token) || strings.ContainsRune(token, 0) || utf8.RuneCountInString(token) > 300 {
		return "", ErrInvalidInput
	}
	return token, nil
}

func AudioFilename(lemma string) string {
	if safeName.MatchString(lemma) {
		return lemma + ".mp3"
	}
	digest := sha256.Sum256([]byte(lemma))
	return hex.EncodeToString(digest[:10]) + ".mp3"
}

type SearchMatch struct {
	Lemma       string
	InWords     bool
	WordID      *int64
	Article     *string
	Pos         *string
	EN          string
	ZH          string
	MatchedForm *string
}

func NormalizeSearchQuery(raw string) (string, string, error) {
	if !utf8.ValidString(raw) || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return "", "", ErrInvalidInput
	}
	q := strings.ReplaceAll(norm.NFC.String(raw), "’", "'")
	q = strings.TrimFunc(q, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) && !strings.ContainsRune(`%_\'`, r) })
	if strings.Trim(q, "' ") == "" || utf8.RuneCountInString(q) > 64 {
		return "", "", ErrInvalidInput
	}
	return q, strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q) + "%", nil
}

func ValidateSearchLimit(raw string) (int, error) {
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 30 || raw[0] == '+' {
		return 0, ErrInvalidInput
	}
	return n, nil
}

type Conjugation struct{ PresentSG, PastSG, PastPL, PastParticiple string }
type Degrees struct{ Comparative, Superlative string }
type RelatedLemma struct {
	Lemma, Pos string
	Article    *string
	Separable  string
}
