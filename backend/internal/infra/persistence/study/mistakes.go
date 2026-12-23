package infrastudy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/persistence"
)

type practiceResponse struct {
	Recorded        bool   `json:"recorded"`
	AlreadyRecorded bool   `json:"already_recorded"`
	TargetID        int64  `json:"target_id"`
	Skill           string `json:"skill"`
	MistakeState    string `json:"mistake_state"`
}

func (r *ProgressRepository) RecordPracticeAttempt(ctx context.Context, uid int64, in domainstudy.PracticeAttemptInput, at time.Time) (domainstudy.PracticeAttemptResult, error) {
	var result practiceResponse
	hash, err := infrapersistence.RequestHash(in.TargetKind, in.TargetKey, in.WordID, in.Skill, in.ExerciseType, in.PromptHash,
		in.Correct, in.HintUsed, in.ErrorCode, in.DurationMS, in.SamplePrompt)
	if err != nil {
		return domainstudy.PracticeAttemptResult{}, err
	}
	err = r.transaction(ctx, func(q *sqlcdb.Queries) error {
		if err := q.LockIdempotencyKey(ctx, sqlcdb.LockIdempotencyKeyParams{UserID: uid, OperationKey: "practice_attempt:" + in.OperationKey}); err != nil {
			return err
		}
		saved, err := q.FindPracticeAttempt(ctx, sqlcdb.FindPracticeAttemptParams{UserID: uid, OperationKey: in.OperationKey})
		if err == nil {
			if saved.RequestHash != hash {
				return domainstudy.ErrConflict
			}
			if err := json.Unmarshal(saved.Response, &result); err != nil {
				return err
			}
			result.AlreadyRecorded = true
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		id, err := practiceTarget(ctx, q, in)
		if err != nil {
			return err
		}
		state, err := recordMistake(ctx, q, uid, id, in, at)
		if err != nil {
			return err
		}
		result = practiceResponse{Recorded: true, TargetID: id, Skill: in.Skill, MistakeState: state}
		raw, err := json.Marshal(result)
		if err != nil {
			return err
		}
		return q.InsertPracticeAttempt(ctx, sqlcdb.InsertPracticeAttemptParams{
			UserID: uid, OperationKey: in.OperationKey, RequestHash: hash, TargetID: id, Skill: in.Skill, ExerciseType: in.ExerciseType,
			PromptHash: in.PromptHash, Correct: in.Correct, HintUsed: in.HintUsed, ErrorCode: in.ErrorCode,
			DurationMs: optionalInt32(in.DurationMS), OccurredAt: at, Response: raw,
		})
	})
	return domainstudy.PracticeAttemptResult(result), err
}

func practiceTarget(ctx context.Context, q *sqlcdb.Queries, in domainstudy.PracticeAttemptInput) (int64, error) {
	if in.WordID != nil {
		exists, err := q.WordExists(ctx, *in.WordID)
		if err != nil {
			return 0, err
		}
		if !exists {
			return 0, domainstudy.ErrNotFound
		}
	}
	target, err := q.UpsertLearningTarget(ctx, sqlcdb.UpsertLearningTargetParams{Kind: in.TargetKind, WordID: in.WordID, TargetKey: in.TargetKey})
	if err != nil {
		return 0, err
	}
	if target.Kind != in.TargetKind || (target.WordID == nil) != (in.WordID == nil) || (in.WordID != nil && *target.WordID != *in.WordID) {
		return 0, domainstudy.ErrInvalidInput
	}
	return target.ID, nil
}

func recordMistake(ctx context.Context, q *sqlcdb.Queries, uid, id int64, in domainstudy.PracticeAttemptInput, at time.Time) (string, error) {
	key := fmt.Sprintf("mistake:%d:%s", id, in.Skill)
	if err := q.LockIdempotencyKey(ctx, sqlcdb.LockIdempotencyKeyParams{UserID: uid, OperationKey: key}); err != nil {
		return "", err
	}
	row, err := q.GetUserMistakeForUpdate(ctx, sqlcdb.GetUserMistakeForUpdateParams{UserID: uid, TargetID: id, Skill: in.Skill})
	var current *domainstudy.MistakeRecord
	if err == nil {
		current = &domainstudy.MistakeRecord{State: row.State, LastErrorCode: row.LastErrorCode, LastPromptHash: row.LastPromptHash,
			SamplePrompt: row.SamplePrompt, LapseCount: int(row.LapseCount), UpdatedAt: row.UpdatedAt}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	next, persist := domainstudy.TransitionMistake(current, domainstudy.AttemptOutcome{
		Correct: in.Correct, HintUsed: in.HintUsed, ErrorCode: in.ErrorCode, PromptHash: in.PromptHash, SamplePrompt: in.SamplePrompt,
	}, at)
	if !persist {
		return row.State, nil
	}
	if next.LapseCount < 0 || next.LapseCount > math.MaxInt32 {
		return "", domainstudy.ErrInvalidInput
	}
	err = q.UpsertUserMistake(ctx, sqlcdb.UpsertUserMistakeParams{UserID: uid, TargetID: id, Skill: in.Skill, State: next.State,
		LastErrorCode: next.LastErrorCode, LastPromptHash: next.LastPromptHash, SamplePrompt: next.SamplePrompt,
		LapseCount: int32(next.LapseCount), UpdatedAt: next.UpdatedAt})
	// JSONB rejects escaped NUL, malformed surrogate pairs and out-of-range numbers.
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && (pgErr.Code == "22P05" || pgErr.Code == "22P02" || pgErr.Code == "22003") {
		return "", domainstudy.ErrInvalidInput
	}
	return next.State, err
}

func (r *ProgressRepository) DismissMistake(ctx context.Context, uid, targetID int64, skill string, at time.Time) (domainstudy.DismissMistakeResult, error) {
	row, err := r.queries.DismissUserMistake(ctx, sqlcdb.DismissUserMistakeParams{UserID: uid, TargetID: targetID, Skill: skill, UpdatedAt: at})
	return domainstudy.DismissMistakeResult(row), notFound(err)
}

func (r *ProgressRepository) ListActiveMistakes(ctx context.Context, uid int64, limit int) (domainstudy.MistakeListResult, error) {
	var result domainstudy.MistakeListResult
	total, err := r.queries.CountActiveMistakes(ctx, uid)
	if err != nil {
		return result, err
	}
	rows, err := r.queries.ListActiveMistakes(ctx, sqlcdb.ListActiveMistakesParams{UserID: uid, Limit: infrapersistence.Count(limit)})
	if err != nil {
		return result, err
	}
	examples, err := r.mistakeExamples(ctx, rows)
	if err != nil {
		return result, err
	}
	result.Total = int(total)
	result.Items = make([]domainstudy.MistakeItem, len(rows))
	for i, row := range rows {
		item := domainstudy.MistakeItem{TargetID: row.TargetID, TargetKind: row.TargetKind, TargetKey: row.TargetKey, Skill: row.Skill,
			WordID: row.WordID, Lemma: row.Lemma, Article: row.Article, EN: row.EN, AudioWordURL: row.AudioWordURL,
			MistakeRecord: domainstudy.MistakeRecord{State: row.State, LastErrorCode: row.LastErrorCode, LastPromptHash: row.LastPromptHash,
				SamplePrompt: row.SamplePrompt, LapseCount: int(row.LapseCount), UpdatedAt: row.UpdatedAt},
			AlternateExamples: []domainstudy.AlternateExample{}}
		if row.WordID != nil {
			item.AlternateExamples = prioritizeExamples(examples[*row.WordID], row.LastPromptHash)
		}
		result.Items[i] = item
	}
	return result, nil
}

type wordExample struct {
	NL          string   `json:"nl"`
	EN          string   `json:"en"`
	TargetForms []string `json:"target_forms"`
	AudioURL    *string  `json:"audio_url"`
}

func (r *ProgressRepository) mistakeExamples(ctx context.Context, rows []sqlcdb.ListActiveMistakesRow) (map[int64][]domainstudy.AlternateExample, error) {
	examples := make(map[int64][]domainstudy.AlternateExample)
	var ids []int64
	for _, row := range rows {
		if row.WordID == nil {
			continue
		}
		if _, exists := examples[*row.WordID]; !exists {
			ids = append(ids, *row.WordID)
			examples[*row.WordID] = nil
		}
	}
	if len(ids) == 0 {
		return examples, nil
	}
	words, err := r.queries.ListWordExamplesForMistakes(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, w := range words {
		var raw []wordExample
		if err := json.Unmarshal(w.Examples, &raw); err != nil {
			return nil, err
		}
		for _, ex := range raw {
			if strings.TrimSpace(ex.NL) == "" {
				continue
			}
			if ex.TargetForms == nil {
				ex.TargetForms = []string{}
			}
			hash, err := infrapersistence.RequestHash("word_example", ex.NL)
			if err != nil {
				return nil, err
			}
			examples[w.ID] = append(examples[w.ID], domainstudy.AlternateExample{NL: ex.NL, EN: ex.EN, TargetForms: ex.TargetForms, AudioURL: ex.AudioURL, PromptHash: hash})
		}
	}
	return examples, nil
}

func prioritizeExamples(examples []domainstudy.AlternateExample, last string) []domainstudy.AlternateExample {
	out := make([]domainstudy.AlternateExample, 0, 3)
	for _, repeat := range []bool{false, true} {
		for _, ex := range examples {
			if (ex.PromptHash == last || ex.NL == last) == repeat {
				out = append(out, ex)
				if len(out) == 3 {
					return out
				}
			}
		}
	}
	return out
}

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
			item.TargetKind, item.TargetKey = domainstudy.TargetWord, "word:"+item.Lemma
		} else {
			if item.Lemma == "" {
				item.Lemma = strings.Join(forms, " ")
			}
			// Keep private sentence and capture text out of the shared target catalog.
			item.TargetKind = domainstudy.TargetPhrase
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
