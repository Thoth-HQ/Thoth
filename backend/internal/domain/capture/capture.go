package domaincapture

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

var (
	ErrInvalid     = errors.New("invalid capture")
	ErrUnavailable = errors.New("vision unavailable")
	ErrQuota       = errors.New("capture limit reached")
	ErrTooLarge    = errors.New("image too large")
)

type Token struct{ Lemma, Surface, Sentence string }

type Analysis struct {
	Category, Text, Context string
	Lemmas                  []Token
}

type Word struct {
	Token
	WordID                       *int64
	Article, POS, EN, ZH, Status string
}

func Category(s string) bool {
	switch s {
	case "packaging", "street_sign", "menu", "document", "other":
		return true
	}
	return false
}

func Valid(s string, n int) bool {
	return utf8.ValidString(s) && !strings.ContainsRune(s, 0) && utf8.RuneCountInString(s) <= n
}

var tokenPattern = regexp.MustCompile(`(?i)o\.a\.|a\.u\.b\.|d\.w\.z\.|m\.b\.t\.|t\.o\.v\.|z\.s\.m\.|'[ts]\b|[\p{L}]+(?:['-][\p{L}]+)*`)

// Extract accepts NFC text and keeps the first occurrence of each token.
func Extract(text string) []Token {
	var out []Token
	seen := map[string]bool{}
	for line := range strings.SplitSeq(strings.ReplaceAll(text, "’", "'"), "\n") {
		line = strings.TrimSpace(line)
		for _, span := range tokenPattern.FindAllStringIndex(line, -1) {
			surface := line[span[0]:span[1]]
			lemma := strings.ToLower(surface)
			if seen[lemma] || utf8.RuneCountInString(lemma) < 2 || !Valid(lemma, 64) {
				continue
			}
			seen[lemma] = true
			sentence := line
			if !Valid(line, 500) {
				start := max(0, utf8.RuneCountInString(line[:span[1]])-500)
				runes := []rune(line)
				sentence = string(runes[start:min(start+500, len(runes))])
			}
			out = append(out, Token{lemma, surface, sentence})
		}
	}
	return out
}
