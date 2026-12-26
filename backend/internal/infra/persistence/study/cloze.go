package infrastudy

import (
	"context"
	"encoding/json"
	"strings"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/persistence"
)

func (r *ProgressRepository) ListClozeItems(ctx context.Context, uid int64, query domainstudy.ClozeQuery) ([]domainstudy.ClozeItem, error) {
	limit := infrapersistence.Count(min(query.Limit, 50) * 3)
	items := make([]domainstudy.ClozeItem, 0, query.Limit)
	add := func(item domainstudy.ClozeItem, forms []string, surface string, syllables *string, separable bool) {
		prefix := domainstudy.SeparablePrefixFromWord(item.Lemma, syllables, separable)
		blanks, degraded, ok := domainstudy.BuildClozeBlanks(item.NL, forms, surface, prefix)
		if !ok {
			return
		}
		item.Blanks, item.DegradedSingleBlank = blanks, degraded
		item.PromptHash = domainstudy.ClozePromptHash(item.SourceType, item.NL, blanks)
		if item.WordID != nil {
			item.TargetKind, item.TargetKey = "word", "word:"+item.Lemma
		} else {
			if item.Lemma == "" {
				item.Lemma = strings.Join(forms, " ")
			}
			item.TargetKind = "phrase"
			item.TargetKey = "phrase:" + domainstudy.ClozePromptHash("phrase", strings.ToLower(item.Lemma), nil)
		}
		items = append(items, item)
	}
	if query.Source != "captures" && (query.CaptureID == nil || query.SentenceID != nil) {
		rows, err := r.queries.ListClozeSentenceCandidates(ctx, sqlcdb.ListClozeSentenceCandidatesParams{
			UserID: uid, WordID: query.WordID, SentenceID: query.SentenceID, CandidateLimit: limit})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			var forms []string
			if err := json.Unmarshal(row.TargetForms, &forms); err != nil {
				return nil, err
			}
			add(domainstudy.ClozeItem{SourceType: "sentence", SourceID: row.SourceID, WordID: row.WordID,
				Lemma: row.Lemma, Article: row.Article, NL: row.Nl, EN: row.EN, AudioURL: row.AudioURL}, forms, row.Lemma, row.Syllables, row.IsSeparable)
			if len(items) == query.Limit {
				return items, nil
			}
		}
	}
	if query.Source != "sentences" && (query.SentenceID == nil || query.CaptureID != nil) {
		rows, err := r.queries.ListClozeCaptureCandidates(ctx, sqlcdb.ListClozeCaptureCandidatesParams{
			UserID: uid, WordID: query.WordID, CaptureID: query.CaptureID, CandidateLimit: limit})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			add(domainstudy.ClozeItem{SourceType: "capture", SourceID: row.SourceID, WordID: row.WordID,
				Lemma: row.Lemma, Article: row.Article, NL: row.Nl}, nil, row.SurfaceForm, row.Syllables, row.IsSeparable)
			if len(items) == query.Limit {
				break
			}
		}
	}
	return items, nil
}
