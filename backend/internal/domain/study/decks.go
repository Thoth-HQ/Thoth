package domainstudy

import (
	"strings"
	"unicode/utf8"
)

type CustomDeck struct {
	Name, Description, Level string
}

func validText(s string, maxRunes int) bool {
	return utf8.ValidString(s) && !strings.ContainsRune(s, 0) && utf8.RuneCountInString(s) <= maxRunes
}

func (d CustomDeck) Normalize() (CustomDeck, error) {
	d.Name = strings.TrimSpace(d.Name)
	d.Description = strings.TrimSpace(d.Description)
	if d.Name == "" || !validText(d.Name, 80) || !validText(d.Description, 400) {
		return CustomDeck{}, ErrInvalidInput
	}
	switch d.Level {
	case "":
		d.Level = "mixed"
	case "a0", "a1", "a2", "b1", "b2", "c1", "c2", "a0-a1", "b1-b2", "c1-c2", "mixed":
	default:
		return CustomDeck{}, ErrInvalidInput
	}
	return d, nil
}

func NormalizeSection(section string) (string, error) {
	section = strings.TrimSpace(section)
	if !validText(section, 80) {
		return "", ErrInvalidInput
	}
	return section, nil
}

func ValidateShelfRemoval(owned, active bool) error {
	if owned || active {
		return ErrInvalidInput
	}
	return nil
}

type PackInfo struct {
	DeckID                    int64
	Slug, Name, Series, Level string
	IsPublic                  bool
	ContentVersion, WordCount int
	PackURL, SHA256           string
	Bytes                     *int64
}

type PackWord struct {
	Word    Word
	Section string
}

type DeckPack struct {
	DeckID         int64
	Slug           string
	ContentVersion int
	NotModified    bool
	Words          []PackWord
}
