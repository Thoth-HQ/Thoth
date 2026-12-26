package infrastudy

import (
	"slices"
	"strings"
	"testing"

	"thoth/backend/internal/domain/study"
)

func TestClozeSourcesAndOwnership(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	id := idFor(t, s, "opbellen")
	sentence, _, err := s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Ik bel je op.", WordID: &id,
		TargetForms: []string{" bel ", "op", "bel"}, AudioURL: new("/audio/example.mp3"), EN: "I call you."})
	check(t, err)
	_, _, err = s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Geen doel."})
	check(t, err)
	_, _, err = s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Geen match.", WordID: &id})
	check(t, err)
	for _, cursor := range []bool{false, true} {
		var items []domainstudy.FavoriteExample
		if cursor {
			items, _, err = s.ListFavoriteExamplesAfter(ctx, a, 0, 10)
		} else {
			items, _, err = s.ListFavoriteExamples(ctx, a, 1, 10)
		}
		check(t, err)
		if !slices.ContainsFunc(items, func(e domainstudy.FavoriteExample) bool {
			return e.ID == sentence.ID && slices.Equal(e.TargetForms, []string{"bel", "op"})
		}) {
			t.Fatal(items)
		}
	}
	for _, tc := range []struct {
		query    domainstudy.ClozeQuery
		source   string
		id       int64
		degraded bool
	}{
		{domainstudy.ClozeQuery{Source: "sentences", Limit: 1}, "sentence", sentence.ID, false},
		{domainstudy.ClozeQuery{SentenceID: &sentence.ID}, "sentence", sentence.ID, false},
	} {
		items, err := s.ListClozePractice(ctx, a, tc.query)
		check(t, err)
		if len(items) != 1 {
			t.Fatal(tc, items)
		}
		item := items[0]
		if item.SourceType != tc.source || item.SourceID != tc.id || item.TargetKey != "word:opbellen" || item.TargetKind != "word" ||
			item.DegradedSingleBlank != tc.degraded || item.PromptHash == "" || len(item.Blanks) == 0 || item.Blanks[0].Answer != "bel" ||
			(tc.degraded && len(item.Blanks) != 1) || (!tc.degraded && (len(item.Blanks) != 2 || item.Blanks[1].Kind != "particle")) {
			t.Fatal(tc, item)
		}
		if item.SourceType == "sentence" && (item.EN != sentence.EN || item.AudioURL == nil || *item.AudioURL != *sentence.AudioURL) {
			t.Fatal(item)
		}
		other, err := s.ListClozePractice(ctx, b, tc.query)
		check(t, err)
		assertEmptyArray(t, other)
	}
	items, err := s.ListClozePractice(ctx, a, domainstudy.ClozeQuery{WordID: &id})
	check(t, err)
	if len(items) != 1 {
		t.Fatal(items)
	}
}

func TestPracticeUnlinkedTargets(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	_, _, err := s.SaveFavoriteExample(ctx, uid, domainstudy.FavoriteExampleInput{NL: "Één café.", TargetForms: []string{"café"}})
	check(t, err)
	items, err := s.ListClozePractice(ctx, uid, domainstudy.ClozeQuery{})
	check(t, err)
	if len(items) != 1 {
		t.Fatal(items)
	}
	for _, item := range items {
		if item.WordID != nil || item.TargetKind != "phrase" || item.Lemma == "" || strings.Contains(item.TargetKey, item.Lemma) || len(item.Blanks) != 1 {
			t.Fatal(item)
		}
	}
}
