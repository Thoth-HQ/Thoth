package domainstudy

import (
	"errors"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/domain/srs"
)

func TestDurationAndSprintBounds(t *testing.T) {
	if ms, seconds, err := ValidateDurationMS(nil); ms != nil || seconds != 0 || err != nil {
		t.Fatal(ms, seconds, err)
	}
	for n, want := range map[int]int{0: 0, 499: 0, 500: 1, 1499: 1, 1500: 2, 599999: 600, 600000: 600} {
		ms, seconds, err := ValidateDurationMS(&n)
		if err != nil || ms == nil || *ms != n || seconds != want || ValidateSprintFinish(500, 500, n) != nil {
			t.Fatal(n, ms, seconds, err)
		}
	}
	for _, n := range []int{-1, 600001} {
		if _, _, err := ValidateDurationMS(&n); !errors.Is(err, ErrInvalidInput) || !errors.Is(ValidateSprintFinish(1, 0, n), ErrInvalidInput) {
			t.Fatal(n, err)
		}
	}
	for _, pair := range [][2]int{{-1, 0}, {501, 0}, {0, 1}, {5, -1}, {5, 6}} {
		if !errors.Is(ValidateSprintFinish(pair[0], pair[1], 0), ErrInvalidInput) {
			t.Fatal(pair)
		}
	}
	if ValidateSprintFinish(0, 0, 0) != nil {
		t.Fatal("empty sprint rejected")
	}
}

func TestPreferencesPatch(t *testing.T) {
	for _, p := range []PreferencesPatch{{}, {AutoPlay: new("")}, {AutoPlay: new("on")}, {ReviewBatchSize: new(-1)}, {ReviewBatchSize: new(30)}} {
		if !errors.Is(ValidatePreferencesPatch(p), ErrInvalidInput) {
			t.Fatal(p)
		}
	}
	for _, n := range []int{0, 10, 20, 50} {
		if ValidatePreferencesPatch(PreferencesPatch{ReviewBatchSize: &n}) != nil {
			t.Fatal(n)
		}
	}
	for _, p := range []PreferencesPatch{{AutoPlay: new("all")}, {AutoPlay: new("off")}, {ArticleColors: new(false)}, {SyllableBreaks: new(false)}} {
		if err := ValidatePreferencesPatch(p); err != nil {
			t.Fatal(p, err)
		}
	}
}

func TestNormalizeWordNote(t *testing.T) {
	maxNote := strings.Repeat("字", 1000)
	for raw, want := range map[string]string{" \t\n": "", " " + maxNote + " ": maxNote, " A\nB ": "A\nB"} {
		if note, err := NormalizeWordNote(raw); err != nil || note != want {
			t.Fatal(note, err)
		}
	}
	for _, raw := range []string{"a\x00b", "\xff", maxNote + "!"} {
		if _, err := NormalizeWordNote(raw); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}

func TestNormalizeFavoriteExample(t *testing.T) {
	maxText := strings.Repeat("é", 500)
	in := FavoriteExampleInput{WordID: new(int64(1)), NL: " " + maxText, EN: maxText + " ", AudioURL: new(" /audio/example.mp3 ")}
	out, err := NormalizeFavoriteExample(in)
	if err != nil || out.NL != maxText || out.EN != maxText || out.SourceType != "word_example" || out.AudioURL == nil || *out.AudioURL != "/audio/example.mp3" || *in.AudioURL == *out.AudioURL {
		t.Fatal(out, err)
	}
	for _, source := range []string{"word_example", "corpus", "manual"} {
		out, err := NormalizeFavoriteExample(FavoriteExampleInput{NL: "ok", SourceType: source, AudioURL: new(" ")})
		if err != nil || out.SourceType != source || out.AudioURL != nil {
			t.Fatal(out, err)
		}
	}
	for _, bad := range []FavoriteExampleInput{
		{NL: " "}, {NL: "\xff"}, {NL: "\x00"}, {NL: maxText + "x"}, {NL: "x", EN: "\xff"}, {NL: "x", EN: "\x00"}, {NL: "x", EN: maxText + "x"},
		{NL: "x", WordID: new(int64(0))}, {NL: "x", WordID: new(int64(-1))}, {NL: "x", SourceType: "unknown"},
	} {
		if _, err := NormalizeFavoriteExample(bad); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(bad, err)
		}
	}
	for _, path := range []string{"https://example.invalid/audio/x", "/audio", "/audio/../x", "/audio/a\tb", "/audio/\xff", "/audio/\x00"} {
		in.AudioURL = &path
		if _, err := NormalizeFavoriteExample(in); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(path, err)
		}
	}
}

func TestReviewOptions(t *testing.T) {
	for raw, want := range map[string]string{"": "due", "due": "due", "weak": "weak"} {
		for _, n := range []int{0, 1, 300} {
			mode, limit, err := ValidateReviewOptions(raw, n)
			if err != nil || mode != want || limit != n {
				t.Fatal(mode, limit, err)
			}
		}
	}
	for _, n := range []int{-1, 301} {
		if _, _, err := ValidateReviewOptions("weak", n); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(n, err)
		}
	}
	if _, _, err := ValidateReviewOptions("all", 1); !errors.Is(err, ErrInvalidInput) {
		t.Fatal(err)
	}
	if _, _, err := ValidateWordListQuery("weak", 0, 0); err != nil {
		t.Fatal(err)
	}
}

func TestPlanEarlyReview(t *testing.T) {
	now, engine := time.Unix(100000, 0).UTC(), domainsrs.New()
	card, err := engine.Graduate(now, false)
	if err != nil {
		t.Fatal(err)
	}
	state := ProgressSnapshot{WordID: 1, Status: "learned", DueAt: &card.DueAt, CardJSON: card.CardJSON}
	for _, n := range []int{0, 1, 2, 3} {
		state.ConsecutiveLapses = n
		for _, allow := range []bool{false, true} {
			r, next, err := PlanReview(state, nil, now, domainsrs.RatingGood, allow, engine)
			if allow && n >= 2 {
				if err != nil || next == nil || r.Reps != 2 || r.AlreadyReviewed {
					t.Fatal(n, r, err)
				}
			} else if !errors.Is(err, ErrNotDue) || next != nil {
				t.Fatal(n, allow, r, err)
			}
		}
	}
	state.ConsecutiveLapses = 1
	if _, _, err := PlanReview(state, new(domainsrs.RatingGood), now, domainsrs.RatingHard, true, engine); !errors.Is(err, ErrNotDue) {
		t.Fatal(err)
	}
	if _, next, err := PlanReview(state, new(domainsrs.RatingAgain), now, domainsrs.RatingHard, true, engine); err != nil || next == nil {
		t.Fatal(err)
	}
}
