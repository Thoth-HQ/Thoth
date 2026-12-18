package domainstudy

import "time"

func NormalizeExportScope(scope string) (string, error) {
	switch scope {
	case "":
		return "all", nil
	case "all", "favorites", "learned", "weak", "mastered", "notes", "sentences":
		return scope, nil
	default:
		return "", ErrInvalidInput
	}
}

type ExportSnapshot struct {
	Words     []ExportWord
	Notes     []ExportNote
	Sentences []ExportSentence
	Truncated bool
}

type ExportWord struct {
	WordID            int64
	Lemma             string
	Article           *string
	Pos               *string
	Plural            *string
	EN                string
	NL                string
	ExampleNL         string
	ExampleEN         string
	Status            string
	IsFavorite        bool
	Reps              int32
	Lapses            int32
	ConsecutiveLapses int32
	Note              string
	UpdatedAt         time.Time
}

type ExportNote struct {
	WordID    int64
	Lemma     string
	Article   *string
	EN        string
	Note      string
	UpdatedAt time.Time
}

type ExportSentence struct {
	ID         int64
	WordID     *int64
	NL         string
	EN         string
	SourceType string
	CreatedAt  time.Time
}
