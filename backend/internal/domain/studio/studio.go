package domainstudio

import (
	"context"
	"errors"
	"time"

	"thoth/backend/internal/domain/study"
)

var (
	ErrPublicDeck = errors.New("cannot promote to a public deck")
	ErrUpstream   = errors.New("upstream media unavailable")
)

type Progress struct {
	Status      string
	ProgressSec int32
	ScrollRatio float32
}

func ValidStatus(s string) bool { return s == "unread" || s == "in_progress" || s == "done" }

type Item struct {
	ID                                      int64
	Source, ExternalID, Channel, Title, URL string
	PublishedAt                             time.Time
	DurationSec                             *int32
	YouTubeID                               *string
	Summary                                 string
	Progress                                Progress
}

type Filter struct {
	Source, Channel, Status, Search  string
	MonthStart, MonthEnd, BeforeTime *time.Time
	BeforeID                         int64
	Limit                            int32
}

type Paragraph struct{ Type, Text string }
type Cue struct {
	StartMS, DurationMS int64
	Text                string
}

type Content struct {
	Paragraphs []Paragraph
	Cues       []Cue
}

type Highlight struct {
	Lemma      string
	WordID     int64
	Status     string
	Lapses     int32
	IsFavorite bool
}

type Promotion struct {
	Lemma    string
	DeckID   *int64
	Sentence *domainstudy.FavoriteExampleInput
}

type Word struct {
	ID                int64
	Lemma             string
	Article, IPA, POS *string
	Source, EN, ZH    string
}

type Sentence struct {
	ID                                     int64
	NL, SourceType, SourceTitle, SourceURL string
}

type Result struct {
	Word           Word
	DeckID         int64
	DeckName       string
	Created, Added bool
	Saved          *Sentence
}

type Repository interface {
	List(context.Context, int64, Filter) ([]Item, error)
	Get(context.Context, int64, int64) (Item, error)
	Save(context.Context, Item) (int64, error)
	SetProgress(context.Context, int64, int64, Progress) (time.Time, error)
	Highlights(context.Context, int64) ([]Highlight, error)
	Promote(context.Context, int64, Promotion) (Result, error)
}
