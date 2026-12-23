package domainstudy

import (
	"errors"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/domain/srs"
)

func TestChoiceTiers(t *testing.T) {
	target := Choice{1, "noun", "food"}
	pool := []Candidate{
		{target, "eten", true},
		{Choice{2, "noun", "meal"}, "Maaltijd", true},
		{Choice{3, "noun", "book"}, "boek", true},
		{Choice{4, "verb", "to say"}, "zeggen", true},
		{Choice{5, "noun", "chair"}, "stoel", false},
		{Choice{6, "verb", "to work"}, "werken", false},
	}
	for _, tc := range []struct {
		skip int
		want []int64
	}{
		{0, []int64{1, 3, 4, 5}}, {3, []int64{1, 4, 5, 6}}, {4, []int64{1, 5, 6}}, {5, []int64{1, 6}},
	} {
		got := SelectChoices(target, []string{"MAALTIJD"}, slices.Clone(pool[tc.skip:]))
		var ids []int64
		for _, c := range got {
			ids = append(ids, c.WordID)
		}
		slices.Sort(ids)
		if !slices.Equal(ids, tc.want) {
			t.Fatal(ids)
		}
	}
}

func TestReflexiveSynonyms(t *testing.T) {
	target := Choice{1, "verb", "to be ashamed"}
	for _, synonym := range []string{"zich generen", "Generen (zich)"} {
		pool := []Candidate{
			{Choice{2, "verb", "to feel embarrassed"}, "generen", true},
			{Choice{3, "verb", ""}, "werken", true},
		}
		if got := SelectChoices(target, []string{synonym}, pool); !slices.Equal(got, []Choice{target}) {
			t.Fatalf("%s: %v", synonym, got)
		}
	}
}

func TestLocalDay(t *testing.T) {
	loc, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Fatal(err)
	}
	for date, hours := range map[string]int{"2026-03-29": 23, "2026-10-25": 25} {
		start, err := time.ParseInLocation(time.DateOnly, date, loc)
		if err != nil {
			t.Fatal(err)
		}
		day := LocalDay(start.UTC(), loc)
		if day.Date != date || day.Start != start.UTC() || day.End != start.UTC().Add(time.Duration(hours)*time.Hour) ||
			LocalDay(day.End.Add(-time.Microsecond), loc) != day || LocalDay(day.End, loc).Date == date {
			t.Fatal(day)
		}
	}
}

func TestIdempotencyKey(t *testing.T) {
	for _, key := range []string{"", "  key  ", "   ", strings.Repeat("é", 64)} {
		if got, err := ValidateIdempotencyKey(key); err != nil || got != strings.TrimSpace(key) {
			t.Fatalf("%q: %q, %v", key, got, err)
		}
	}
	for _, key := range []string{strings.Repeat("a", 129), strings.Repeat("é", 65), "a\nb", "x\x00", "\xff", "\u007f"} {
		if _, err := ValidateIdempotencyKey(key); !errors.Is(err, ErrInvalidInput) {
			t.Fatalf("%q: %v", key, err)
		}
	}
}

func TestValidation(t *testing.T) {
	if !errors.Is(ValidateDeckSettingsPatch(DeckSettingsPatch{}), ErrInvalidInput) ||
		!errors.Is(ValidateDeckSettingsPatch(DeckSettingsPatch{DailyNewLimit: new(int(math.MaxInt32) + 1)}), ErrInvalidInput) ||
		!errors.Is(ValidateDeckSettingsPatch(DeckSettingsPatch{DailyReviewLimit: new(0)}), ErrInvalidInput) ||
		ValidateDeckSettingsPatch(DeckSettingsPatch{HideArticleBeforeAnswer: new(false)}) != nil ||
		!errors.Is(ValidateWordFlagsPatch(WordFlagsPatch{}), ErrInvalidInput) ||
		ValidateWordFlagsPatch(WordFlagsPatch{Mastered: new(false)}) != nil {
		t.Fatal("incorrect patch validation")
	}
	if page, limit, err := ValidateWordListQuery("favorites", 0, 0); err != nil || page != 1 || limit != 20 {
		t.Fatal(page, limit, err)
	}
	for _, tc := range []struct {
		filter      string
		page, limit int
	}{
		{"all", 1, 1}, {"learned", math.MaxInt, 2}, {"mastered", 1, 101}, {"favorites", -1, 10}, {"learned", 1, -1},
	} {
		if _, _, err := ValidateWordListQuery(tc.filter, tc.page, tc.limit); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(tc, err)
		}
	}
	for days, want := range map[int]int{0: 30, 1: 1, 365: 365, -1: 0, 366: 0} {
		got, err := ValidateStatsDays(days)
		if got != want || (errors.Is(err, ErrInvalidInput)) != (want == 0) {
			t.Fatal(days, got, err)
		}
	}
	if ResolveUnmasterStatus(true) != "learned" || ResolveUnmasterStatus(false) != "new" {
		t.Fatal("unmaster status")
	}
}

func TestPlanGraduation(t *testing.T) {
	now, engine := time.Unix(100000, 0).UTC(), domainsrs.New()
	for _, tc := range []struct {
		status string
		want   error
	}{
		{"mastered", ErrWordMastered}, {"learned", domainsrs.ErrInvalidCard}, {"new", ErrDailyLimitReached},
	} {
		if _, next, err := PlanGraduation(ProgressSnapshot{Status: tc.status}, 1, 1, now, false, engine); !errors.Is(err, tc.want) || next != nil {
			t.Fatal(tc, next, err)
		}
	}
	for hadErrors, want := range map[bool]domainsrs.Rating{false: domainsrs.RatingGood, true: domainsrs.RatingHard} {
		result, next, err := PlanGraduation(ProgressSnapshot{WordID: 7, Status: "new"}, 0, 1, now, hadErrors, engine)
		if err != nil || next == nil || next.Rating != want || result.AlreadyGraduated || result.Reps != 1 || result.WordID != 7 || result.Status != "learned" || result.DueAt != next.DueAt {
			t.Fatal(result, next, err)
		}
		state := ProgressSnapshot{WordID: 7, Status: result.Status, DueAt: &result.DueAt, Reps: 1}
		replay, update, err := PlanGraduation(state, 1, 1, now, !hadErrors, engine)
		result.AlreadyGraduated = true
		if err != nil || update != nil || replay != result {
			t.Fatal(replay, update, err)
		}
	}
}

func TestPlanReview(t *testing.T) {
	now, engine := time.Unix(100000, 0).UTC(), domainsrs.New()
	card, err := engine.Graduate(now, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"new", "mastered"} {
		if _, next, err := PlanReview(ProgressSnapshot{Status: status}, nil, now, domainsrs.RatingGood, false, engine); !errors.Is(err, ErrNotLearned) || next != nil {
			t.Fatal(status, next, err)
		}
	}
	state := ProgressSnapshot{WordID: 7, Status: "learned", DueAt: &card.DueAt, CardJSON: card.CardJSON, Reps: 1}
	if _, next, err := PlanReview(state, nil, now, domainsrs.RatingGood, false, engine); !errors.Is(err, ErrNotDue) || next != nil {
		t.Fatal(next, err)
	}
	now = card.DueAt
	result, again, err := PlanReview(state, nil, now, domainsrs.RatingAgain, false, engine)
	if err != nil || again == nil || result.Intervals == nil || result.AlreadyReviewed || result.Reps != 2 || result.Lapses != 1 {
		t.Fatal(result, again, err)
	}
	preview, err := engine.PreviewIntervals(again.CardJSON, now)
	if err != nil || preview != *result.Intervals {
		t.Fatal(preview, err)
	}
	state.CardJSON, state.DueAt, state.Reps, state.Lapses = again.CardJSON, &again.DueAt, again.Reps, again.Lapses
	passed, next, err := PlanReview(state, &again.Rating, now.Add(time.Minute), domainsrs.RatingGood, false, engine)
	if err != nil || next == nil || passed.Intervals != nil || passed.AlreadyReviewed || passed.Reps != 3 {
		t.Fatal(passed, next, err)
	}
	state.CardJSON, state.DueAt, state.Reps = next.CardJSON, &next.DueAt, next.Reps
	retry, update, err := PlanReview(state, &next.Rating, now.Add(2*time.Minute), domainsrs.RatingHard, false, engine)
	passed.AlreadyReviewed = true
	if err != nil || update != nil || retry != passed {
		t.Fatal(retry, update, err)
	}
}

func TestUniqueGlossAcrossTiers(t *testing.T) {
	target := Choice{1, "noun", "a car"}
	pool := []Candidate{
		{Choice{2, " NOUN ", "A  Car "}, "auto", true},
		{Choice{3, "noun", "a bike"}, "fiets", true},
		{Choice{4, "Noun", " A BIKE"}, "rijwiel", false},
		{Choice{5, "verb", "to say"}, "zeggen", false},
		{Choice{6, "noun", "book"}, "boek", false},
	}
	for range 20 {
		got := SelectChoices(target, nil, pool)
		if len(got) != 4 {
			t.Fatal(got)
		}
		for _, c := range got {
			if c.WordID == 2 || c.WordID == 4 {
				t.Fatal(got)
			}
		}
	}
}
