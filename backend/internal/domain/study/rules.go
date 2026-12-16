package domainstudy

import (
	"math"
	"math/rand/v2"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"thoth/backend/internal/domain/srs"
)

func LocalDay(now time.Time, loc *time.Location) DayWindow {
	y, m, d := now.In(loc).Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, loc)
	return DayWindow{Date: start.Format(time.DateOnly), Start: start.UTC(), End: start.AddDate(0, 0, 1).UTC()}
}

func ValidateIdempotencyKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if len(key) > 128 || !utf8.ValidString(key) || strings.IndexFunc(key, unicode.IsControl) >= 0 {
		return "", ErrInvalidInput
	}
	return key, nil
}

func SelectChoices(target Choice, synonyms []string, pool []Candidate) []Choice {
	excluded := make(map[string]bool, len(synonyms))
	for _, word := range synonyms {
		lemma := strings.ToLower(strings.TrimSpace(word))
		excluded[lemma] = true
		excluded[strings.TrimSuffix(strings.TrimPrefix(lemma, "zich "), " (zich)")] = true
	}
	var tiers [4][]Choice
	for _, i := range rand.Perm(len(pool)) {
		c := pool[i]
		if c.EN == "" || c.WordID == target.WordID || excluded[strings.ToLower(c.Lemma)] {
			continue
		}
		tier := 0
		if !c.SameDeck {
			tier += 2
		}
		if target.POS != c.POS {
			tier++
		}
		if len(tiers[tier]) < 3 {
			tiers[tier] = append(tiers[tier], c.Choice)
		}
		if len(tiers[0]) == 3 {
			break
		}
	}
	out := []Choice{target}
	for _, tier := range tiers {
		out = append(out, tier[:min(4-len(out), len(tier))]...)
	}
	rand.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

func ValidateDeckSettingsPatch(p DeckSettingsPatch) error {
	invalid := func(n *int) bool { return n != nil && (*n < 1 || *n > math.MaxInt32) }
	if p == (DeckSettingsPatch{}) || invalid(p.DailyNewLimit) || invalid(p.DailyReviewLimit) {
		return ErrInvalidInput
	}
	return nil
}

func ValidateWordFlagsPatch(p WordFlagsPatch) error {
	if p == (WordFlagsPatch{}) {
		return ErrInvalidInput
	}
	return nil
}

func ValidateWordListQuery(filter string, page, limit int) (int, int, error) {
	if page == 0 {
		page = 1
	}
	if limit == 0 {
		limit = 20
	}
	switch filter {
	case "favorites", "mastered", "learned", "weak":
		return page, limit, ValidatePage(page, limit)
	}
	return page, limit, ErrInvalidInput
}

func ValidatePage(page, limit int) error {
	if limit >= 1 && limit <= 100 && page >= 1 && page-1 <= math.MaxInt/limit {
		return nil
	}
	return ErrInvalidInput
}

func ValidateStatsDays(days int) (int, error) {
	if days == 0 {
		days = 30
	}
	if days < 1 || days > 365 {
		return 0, ErrInvalidInput
	}
	return days, nil
}

func ResolveUnmasterStatus(hasCard bool) string {
	if hasCard {
		return "learned"
	}
	return "new"
}

// A nil schedule on success leaves progress, logs and checkins unchanged.
func PlanGraduation(state ProgressSnapshot, learnedToday, dailyNewLimit int, now time.Time, hadErrors bool, engine *domainsrs.Engine) (GraduateResult, *domainsrs.Result, error) {
	result := GraduateResult{WordID: state.WordID, Status: "learned"}
	switch state.Status {
	case "mastered":
		return GraduateResult{}, nil, ErrWordMastered
	case "learned":
		if state.DueAt == nil {
			return GraduateResult{}, nil, domainsrs.ErrInvalidCard
		}
		result.DueAt, result.Reps, result.Lapses = state.DueAt.UTC(), state.Reps, state.Lapses
		result.SyncSeq = state.SyncSeq
		result.AlreadyGraduated = true
		return result, nil, nil
	}
	if learnedToday >= dailyNewLimit {
		return GraduateResult{}, nil, ErrDailyLimitReached
	}
	next, err := engine.Graduate(now, hadErrors)
	if err != nil {
		return GraduateResult{}, nil, err
	}
	result.DueAt, result.Reps, result.Lapses = next.DueAt, next.Reps, next.Lapses
	return result, &next, nil
}

func PlanReview(state ProgressSnapshot, latestSameDayRating *domainsrs.Rating, now time.Time, rating domainsrs.Rating, allowEarly bool, engine *domainsrs.Engine) (ReviewResult, *domainsrs.Result, error) {
	if state.Status != "learned" {
		return ReviewResult{}, nil, ErrNotLearned
	}
	result := ReviewResult{WordID: state.WordID, Status: state.Status}
	early := allowEarly && state.ConsecutiveLapses >= 2
	if state.DueAt == nil || (state.DueAt.After(now) && !early) {
		if latestSameDayRating == nil || (allowEarly && *latestSameDayRating != domainsrs.RatingAgain) {
			return ReviewResult{}, nil, ErrNotDue
		}
		if *latestSameDayRating != domainsrs.RatingAgain {
			if state.DueAt == nil {
				return ReviewResult{}, nil, domainsrs.ErrInvalidCard
			}
			result.DueAt, result.Reps, result.Lapses = state.DueAt.UTC(), state.Reps, state.Lapses
			result.SyncSeq = state.SyncSeq
			result.AlreadyReviewed = true
			return result, nil, nil
		}
	}
	next, err := engine.Review(state.CardJSON, now, rating)
	if err != nil {
		return ReviewResult{}, nil, err
	}
	if rating == domainsrs.RatingAgain {
		preview, err := engine.PreviewIntervals(next.CardJSON, now)
		if err != nil {
			return ReviewResult{}, nil, err
		}
		result.Intervals = &preview
	}
	result.DueAt, result.Reps, result.Lapses = next.DueAt, next.Reps, next.Lapses
	return result, &next, nil
}
