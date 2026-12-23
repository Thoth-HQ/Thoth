package domainsrs

import (
	"encoding/json"
	"math"
	"strconv"
	"time"

	fsrs "github.com/open-spaced-repetition/go-fsrs/v4"
)

type Rating string

const (
	RatingGood  Rating = "good"
	RatingHard  Rating = "hard"
	RatingAgain Rating = "again"
	day                = 24 * time.Hour
)

func (r Rating) grade() (fsrs.Rating, error) {
	switch r {
	case RatingGood:
		return fsrs.Good, nil
	case RatingHard:
		return fsrs.Hard, nil
	case RatingAgain:
		return fsrs.Again, nil
	default:
		return 0, ErrInvalidRating
	}
}

func ParseRating(raw string) (Rating, error) {
	r := Rating(raw)
	if _, err := r.grade(); err != nil {
		return "", err
	}
	return r, nil
}

type Result struct {
	Rating       Rating
	CardJSON     json.RawMessage
	DueAt        time.Time
	Reps         int
	Lapses       int
	IntervalDays int
}

type IntervalPreview struct {
	DueAt           time.Time
	IntervalSeconds int64
	Label           string
}

type Preview struct {
	Good  IntervalPreview
	Hard  IntervalPreview
	Again IntervalPreview
}

type Engine struct {
	scheduler *fsrs.FSRS
}

func New() *Engine {
	params := fsrs.DefaultParam()
	params.EnableShortTerm = false
	return &Engine{scheduler: fsrs.NewFSRS(params)}
}

func (e *Engine) shortTermEnabled() bool {
	return e.scheduler.EnableShortTerm
}

func (e *Engine) Graduate(now time.Time, hadErrors bool) (Result, error) {
	rating := RatingGood
	if hadErrors {
		rating = RatingHard
	}
	return e.schedule(fsrs.NewCard(now.UTC()), now, rating)
}

func decodeCard(raw []byte) (fsrs.Card, error) {
	var card fsrs.Card
	if err := json.Unmarshal(raw, &card); err != nil || card.State != fsrs.Review ||
		card.Due.IsZero() || card.LastReview.IsZero() || card.ScheduledDays == 0 ||
		card.Reps == 0 || card.Reps >= math.MaxInt || card.Lapses >= card.Reps {
		return fsrs.Card{}, ErrInvalidCard
	}
	return card, nil
}

func (e *Engine) Review(cardJSON []byte, now time.Time, rating Rating) (Result, error) {
	card, err := decodeCard(cardJSON)
	if err != nil {
		return Result{}, err
	}
	if now.Before(card.LastReview) {
		now = card.LastReview
	}
	return e.schedule(card, now, rating)
}

func (e *Engine) schedule(card fsrs.Card, now time.Time, rating Rating) (Result, error) {
	grade, err := rating.grade()
	if err != nil {
		return Result{}, err
	}

	info, err := e.scheduler.Next(card, now.UTC(), grade)
	if err != nil || info.Card.Due.Sub(now) < day {
		return Result{}, ErrInvalidCard
	}
	next := info.Card
	if next.Reps > math.MaxInt || next.Lapses > math.MaxInt || next.ScheduledDays > math.MaxInt {
		return Result{}, ErrInvalidCard
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return Result{}, ErrInvalidCard
	}
	return Result{
		Rating: rating, CardJSON: raw, DueAt: next.Due.UTC(), Reps: int(next.Reps),
		Lapses: int(next.Lapses), IntervalDays: int(next.ScheduledDays),
	}, nil
}

func (e *Engine) PreviewIntervals(cardJSON []byte, now time.Time) (Preview, error) {
	card, err := decodeCard(cardJSON)
	if err != nil {
		return Preview{}, err
	}
	if now.Before(card.LastReview) {
		now = card.LastReview
	}
	options, err := e.scheduler.Repeat(card, now.UTC())
	if err != nil {
		return Preview{}, ErrInvalidCard
	}
	interval := func(grade fsrs.Rating) IntervalPreview {
		due := options[grade].Card.Due.UTC()
		delta := due.Sub(now)
		return IntervalPreview{DueAt: due, IntervalSeconds: int64(delta / time.Second), Label: intervalLabel(delta)}
	}
	return Preview{Good: interval(fsrs.Good), Hard: interval(fsrs.Hard), Again: interval(fsrs.Again)}, nil
}

func intervalLabel(delta time.Duration) string {
	days := int(delta / day)
	switch {
	case days < 1:
		return "<1d"
	case days < 7:
		return strconv.Itoa(days) + "d"
	case days < 30:
		return strconv.Itoa(days/7) + "w"
	case days < 365:
		return strconv.Itoa(days/30) + "mo"
	default:
		return strconv.Itoa(days/365) + "y"
	}
}
