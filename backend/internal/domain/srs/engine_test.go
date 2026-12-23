package domainsrs

import (
	"encoding/json"
	"errors"
	"math"
	"testing"
	"time"

	fsrs "github.com/open-spaced-repetition/go-fsrs/v4"
)

var start = time.Date(2026, 3, 28, 23, 59, 0, 123456789, time.FixedZone("CET", 3600))

func TestGraduate(t *testing.T) {
	e := New()
	if e.shortTermEnabled() {
		t.Fatal("short-term scheduling enabled")
	}
	good, err := e.Graduate(start, false)
	if err != nil {
		t.Fatal(err)
	}
	hard, err := e.Graduate(start, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range []Result{good, hard} {
		if r.DueAt.Sub(start) < 24*time.Hour || r.DueAt.Location() != time.UTC || r.Reps != 1 || r.Lapses != 0 {
			t.Fatalf("unexpected graduation: %+v", r)
		}
		checkCard(t, r, start)
	}
	if good.Rating != RatingGood || hard.Rating != RatingHard {
		t.Fatal(good.Rating, hard.Rating)
	}
	if hard.DueAt.After(good.DueAt) {
		t.Fatalf("hard due %v after good %v", hard.DueAt, good.DueAt)
	}
}

func checkCard(t *testing.T, r Result, now time.Time) {
	t.Helper()
	var card fsrs.Card
	if err := json.Unmarshal(r.CardJSON, &card); err != nil {
		t.Fatal(err)
	}
	if card.Reps > math.MaxInt || card.Lapses > math.MaxInt || card.ScheduledDays > math.MaxInt {
		t.Fatal("card counters out of range")
		return
	}
	if !card.Due.Equal(r.DueAt) || !card.LastReview.Equal(now) || int(card.Reps) != r.Reps ||
		int(card.Lapses) != r.Lapses || int(card.ScheduledDays) != r.IntervalDays ||
		r.DueAt.Sub(now) != time.Duration(r.IntervalDays)*24*time.Hour || card.State != fsrs.Review {
		t.Fatalf("inconsistent result %+v for %s", r, r.CardJSON)
	}
}

func TestReviewAndPreviewRoundTrip(t *testing.T) {
	e := New()
	current, err := e.Graduate(start, false)
	if err != nil {
		t.Fatal(err)
	}
	now := current.DueAt
	for _, chosen := range []Rating{RatingGood, RatingHard, RatingAgain, RatingGood} {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(current.CardJSON, &fields); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		preview, err := e.PreviewIntervals(raw, now)
		if err != nil {
			t.Fatal(err)
		}
		var next Result
		for rating, p := range map[Rating]IntervalPreview{RatingGood: preview.Good, RatingHard: preview.Hard, RatingAgain: preview.Again} {
			r, err := e.Review(raw, now, rating)
			if err != nil {
				t.Fatalf("%s: %v", rating, err)
			}
			checkCard(t, r, now)
			if r.Rating != rating {
				t.Fatal(r.Rating, rating)
			}
			lapses := current.Lapses
			if rating == RatingAgain {
				lapses++
			}
			if r.Reps != current.Reps+1 || r.Lapses != lapses {
				t.Fatalf("%s: reps=%d lapses=%d, want %d and %d", rating, r.Reps, r.Lapses, current.Reps+1, lapses)
			}
			if p.DueAt != r.DueAt || p.DueAt.Location() != time.UTC || p.IntervalSeconds != int64(r.IntervalDays)*86400 || p.Label != intervalLabel(r.DueAt.Sub(now)) {
				t.Fatalf("%s: preview %+v, due %v", rating, p, r.DueAt)
			}
			if rating == chosen {
				next = r
			}
		}
		current = next
		if chosen == RatingAgain {
			now = now.Add(time.Minute)
		} else {
			now = current.DueAt
		}
	}
}

func TestIntervalLabel(t *testing.T) {
	for delta, want := range map[time.Duration]string{
		day - time.Second: "<1d", day: "1d", 4 * day: "4d", 7 * day: "1w", 14 * day: "2w",
		30 * day: "1mo", 90 * day: "3mo", 365 * day: "1y", 730 * day: "2y",
	} {
		if got := intervalLabel(delta); got != want {
			t.Errorf("%v: got %q, want %q", delta, got, want)
		}
	}
}

func TestRatings(t *testing.T) {
	e := New()
	r, err := e.Graduate(start, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{"good", "hard", "again"} {
		if got, err := ParseRating(raw); err != nil || got != Rating(raw) {
			t.Errorf("%q: %q, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"", "easy", "GOOD", " good"} {
		if _, err := ParseRating(raw); !errors.Is(err, ErrInvalidRating) {
			t.Errorf("parse %q: %v", raw, err)
		}
		if _, err := e.Review(r.CardJSON, r.DueAt, Rating(raw)); !errors.Is(err, ErrInvalidRating) {
			t.Errorf("review %q: %v", raw, err)
		}
	}
}

func TestInvalidCard(t *testing.T) {
	e := New()
	for _, raw := range []string{"", " \n ", "null", "[]", "false", "42", `"text"`, "{", "{}", "{}{}", `{"Due":"bad"}`} {
		if _, err := e.PreviewIntervals([]byte(raw), start); !errors.Is(err, ErrInvalidCard) {
			t.Errorf("preview %q: %v", raw, err)
		}
		if _, err := e.Review([]byte(raw), start, RatingGood); !errors.Is(err, ErrInvalidCard) {
			t.Errorf("review %q: %v", raw, err)
		}
	}
}

func TestReviewAndPreviewBeforeLastReview(t *testing.T) {
	e := New()
	graduated, err := e.Graduate(start, false)
	if err != nil {
		t.Fatal(err)
	}
	firstReview := graduated.DueAt
	reviewed, err := e.Review(graduated.CardJSON, firstReview, RatingAgain)
	if err != nil {
		t.Fatal(err)
	}
	earlier := firstReview.Add(-5 * time.Millisecond)

	preview, err := e.PreviewIntervals(reviewed.CardJSON, earlier)
	if err != nil {
		t.Fatalf("preview before LastReview failed: %v", err)
	}
	for rating, p := range map[Rating]IntervalPreview{
		RatingAgain: preview.Again,
		RatingHard:  preview.Hard,
		RatingGood:  preview.Good,
	} {
		res, err := e.Review(reviewed.CardJSON, earlier, rating)
		if err != nil {
			t.Fatalf("review %s before LastReview failed: %v", rating, err)
		}
		checkCard(t, res, firstReview)
		if res.Reps != reviewed.Reps+1 {
			t.Fatalf("%s: reps=%d, want %d", rating, res.Reps, reviewed.Reps+1)
		}
		if p.DueAt != res.DueAt || p.IntervalSeconds != int64(res.IntervalDays)*86400 || p.Label != intervalLabel(res.DueAt.Sub(firstReview)) {
			t.Fatalf("%s: preview %+v does not match review %+v", rating, p, res)
		}
	}
}
