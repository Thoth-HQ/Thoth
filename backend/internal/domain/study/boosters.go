package domainstudy

import (
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Preferences struct {
	AutoPlay                      string
	ArticleColors, SyllableBreaks bool
	ReviewBatchSize               int
	Language                      string
}

type PreferencesPatch struct {
	AutoPlay                      *string
	ArticleColors, SyllableBreaks *bool
	ReviewBatchSize               *int
	Language                      *string
}

func ValidatePreferencesPatch(p PreferencesPatch) error {
	if p == (PreferencesPatch{}) || (p.AutoPlay != nil && *p.AutoPlay != "all" && *p.AutoPlay != "off") {
		return ErrInvalidInput
	}
	if p.Language != nil && *p.Language != "en" && *p.Language != "zh" {
		return ErrInvalidInput
	}
	if p.ReviewBatchSize != nil {
		switch *p.ReviewBatchSize {
		case 0, 10, 20, 50:
		default:
			return ErrInvalidInput
		}
	}
	return nil
}

type WordNote struct {
	WordID    int64
	Note      string
	UpdatedAt *time.Time
}

type WordNoteItem struct {
	WordID       int64
	Lemma        string
	Article      *string
	EN           string
	ZH           string
	AudioWordURL *string
	Note         string
	UpdatedAt    time.Time
}

func NormalizeWordNote(raw string) (string, error) {
	note := strings.TrimSpace(raw)
	if !validText(note, 1000) {
		return "", ErrInvalidInput
	}
	return note, nil
}

type FavoriteExampleInput struct {
	WordID                             *int64
	NL, EN, ZH                         string
	AudioURL                           *string
	SourceType, SourceTitle, SourceURL string
	TargetForms                        []string
}

type FavoriteExample struct {
	ID int64
	FavoriteExampleInput
	CreatedAt time.Time
}

func NormalizeFavoriteExample(in FavoriteExampleInput) (FavoriteExampleInput, error) {
	in.SourceTitle, in.SourceURL = strings.TrimSpace(in.SourceTitle), strings.TrimSpace(in.SourceURL)
	if !validText(in.SourceTitle, 200) || !validText(in.SourceURL, 500) {
		return FavoriteExampleInput{}, ErrInvalidInput
	}
	if in.SourceURL != "" {
		u, err := url.Parse(in.SourceURL)
		if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return FavoriteExampleInput{}, ErrInvalidInput
		}
	}
	in.ZH = strings.TrimSpace(in.ZH)
	in.NL, in.EN = strings.TrimSpace(in.NL), strings.TrimSpace(in.EN)
	if in.NL == "" || !validText(in.NL, 500) || !validText(in.EN, 500) || !validText(in.ZH, 500) || (in.WordID != nil && *in.WordID <= 0) {
		return FavoriteExampleInput{}, ErrInvalidInput
	}
	forms := make([]string, 0, min(len(in.TargetForms), 8))
	for _, raw := range in.TargetForms {
		form := strings.TrimSpace(raw)
		if form == "" || slices.Contains(forms, form) {
			continue
		}
		if len(forms) >= 8 || !validText(form, 80) || strings.IndexFunc(form, unicode.IsControl) >= 0 {
			return FavoriteExampleInput{}, ErrInvalidInput
		}
		forms = append(forms, form)
	}
	in.TargetForms = forms
	switch in.SourceType {
	case "":
		in.SourceType = "word_example"
	case "word_example", "corpus", "manual", "studio":
	default:
		return FavoriteExampleInput{}, ErrInvalidInput
	}
	if in.AudioURL != nil {
		path := strings.TrimSpace(*in.AudioURL)
		switch {
		case path == "":
			in.AudioURL = nil
		case !utf8.ValidString(path) || !strings.HasPrefix(path, "/audio/") || strings.Contains(path, "..") || strings.IndexFunc(path, unicode.IsControl) >= 0:
			return FavoriteExampleInput{}, ErrInvalidInput
		default:
			in.AudioURL = &path
		}
	}
	return in, nil
}

type SpellingPracticeWord struct {
	WordID             int64
	Lemma              string
	Variants           []string
	Syllables, Article *string
	POS, EN, ZH        string
	AudioWordURL       *string
}

type ArticlePracticeWord struct {
	WordID             int64
	Lemma              string
	Syllables, Article *string
	EN                 string
	ZH                 string
	AudioWordURL       *string
}

func ValidateDurationMS(ms *int) (*int, int, error) {
	if ms == nil {
		return nil, 0, nil
	}
	if *ms < 0 || *ms > 600000 {
		return nil, 0, ErrInvalidInput
	}
	return ms, (*ms + 500) / 1000, nil
}

func ValidateSprintFinish(total, correct, durationMS int) error {
	if total < 0 || total > 500 || correct < 0 || correct > total {
		return ErrInvalidInput
	}
	_, _, err := ValidateDurationMS(&durationMS)
	return err
}

func ValidateReviewOptions(mode string, limit int) (string, int, error) {
	if mode == "" {
		mode = "due"
	}
	if mode != "due" || limit < 0 || limit > 300 {
		return "", 0, ErrInvalidInput
	}
	return mode, limit, nil
}

type VerbConjugation struct {
	IsSeparable    bool
	Auxiliary      string
	PresentSG      string
	PastSG         string
	PastPL         string
	PastParticiple string
}

type VerbPracticeWord struct {
	WordID       int64
	Lemma        string
	Syllables    *string
	IsReflexive  bool
	EN           string
	ZH           string
	AudioWordURL *string
	Conjugations VerbConjugation
}
