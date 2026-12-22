package interfaceshttpstudy

import (
	"net/http"
	"net/url"

	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/interfaces/http/respond"
)

func (h Handler) RecordPracticeAttempt(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in practiceAttemptRequest
	if len(r.Header.Values("Idempotency-Key")) != 1 || !interfaceshttprespond.DecodeStrict(w, r, &in) || in.Correct == nil {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.RecordPracticeAttempt(r.Context(), uid, domainstudy.PracticeAttemptInput{
		TargetKind: string(in.TargetKind), TargetKey: string(in.TargetKey), WordID: in.WordID, Skill: string(in.Skill),
		ExerciseType: string(in.ExerciseType), PromptHash: string(in.PromptHash), Correct: *in.Correct,
		HintUsed: in.HintUsed.value != nil && *in.HintUsed.value, ErrorCode: string(in.ErrorCode),
		DurationMS: in.DurationMS.value, SamplePrompt: in.SamplePrompt,
	}, r.Header.Get("Idempotency-Key"))
	if err == nil && !result.AlreadyRecorded {
		h.metrics.IncStudyEvent("practice_attempt")
	}
	return PracticeAttemptResult(result), err
}

func (h Handler) ListActiveMistakes(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 10)
	q.Del("limit")
	if err != nil || !valid || len(q) != 0 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.ListActiveMistakes(r.Context(), uid, limit)
	return MistakeListResult{Total: result.Total, Items: mapSlice(result.Items, mistakeItem)}, err
}

func (h Handler) DismissMistake(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in dismissMistakeRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.DismissMistake(r.Context(), uid, in.TargetID, string(in.Skill))
	return DismissMistakeResult(result), err
}

func (h Handler) ClozePractice(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 10)
	if err != nil || !valid || len(q["source"]) > 1 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	query := domainstudy.ClozeQuery{Source: q.Get("source"), Limit: limit}
	q.Del("source")
	q.Del("limit")
	for key, values := range q {
		if len(values) != 1 {
			return nil, interfaceshttprespond.ErrBadRequest
		}
		id, err := interfaceshttprespond.PositiveID(values[0])
		if err != nil {
			return nil, err
		}
		switch key {
		case "sentence_id":
			query.SentenceID = &id
		case "capture_id":
			query.CaptureID = &id
		case "word_id":
			query.WordID = &id
		default:
			return nil, interfaceshttprespond.ErrBadRequest
		}
	}
	items, err := h.service.ListClozePractice(r.Context(), uid, query)
	return ClozePracticeResult{Items: mapSlice(items, clozeItem)}, err
}
