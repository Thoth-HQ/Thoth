package domainstudy

import "time"

type ActiveDeck struct {
	SessionVersion          int64
	ID                      int64
	Slug                    string
	Name                    string
	Series                  string
	Level                   string
	IsPublic                bool
	ContentVersion          int
	DailyNewLimit           int
	HideArticleBeforeAnswer bool
}

type DeckSummary struct {
	ActiveDeck
	InShelf       bool
	SourceType    string
	Description   string
	TotalWords    int
	LearnedWords  int
	MasteredWords int
	IsActive      bool
}

type DeckSettingsPatch struct {
	DailyNewLimit           *int
	HideArticleBeforeAnswer *bool
	IsActive                *bool
}

type Word struct {
	ID           int64
	Lemma        string
	Syllables    *string
	Variants     []string
	IsReflexive  bool
	IPA          *string
	POS          string
	Poses        []string
	Article      *string
	Plural       *string
	Conjugations []byte
	Senses       []byte
	Examples     []byte
	Collocations []byte
	Derivatives  []byte
	Morphology   []byte
	Synonyms     []byte
	AudioWordURL *string
	Status       string
	IsFavorite   bool
	DueAt        *time.Time
	Reps         int
	Lapses       int
}

type Choice struct {
	WordID int64
	POS    string
	EN     string
	ZH     string
}

type Candidate struct {
	Choice
	Lemma    string
	SameDeck bool
}

type LearnQuestion struct {
	Word
	EN       string
	ZH       string
	Excluded []string
}

type ReviewCandidate struct {
	ScheduleVersion int64
	Word
	CardJSON []byte
}
