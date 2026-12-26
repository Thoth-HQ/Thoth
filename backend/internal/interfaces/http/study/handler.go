package interfaceshttpstudy

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/interfaces/http/respond"
)

type Handler struct {
	metrics *inframetrics.Metrics
	service *applicationstudy.Service
}

func New(service *applicationstudy.Service) Handler {
	return Handler{service: service}
}

func (h Handler) WithMetrics(m *inframetrics.Metrics) Handler {
	h.metrics = m
	return h
}

func (h Handler) countMutation(event string, replayed bool) {
	if replayed {
		h.metrics.IncStudyReplay(event)
	} else {
		h.metrics.IncStudyEvent(event)
	}
}

func (h Handler) Home(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	result, err := h.service.Home(r.Context(), uid)
	return homeSummary(result), err
}

func (h Handler) ListDecks(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	decks, err := h.service.ListDecks(r.Context(), uid)
	return DeckList{Decks: mapSlice(decks, deckSummary)}, err
}

func (h Handler) UpdateDeckSettings(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	var patch DeckSettingsPatch
	if err != nil || !interfaceshttprespond.DecodeStrict(w, r, &patch) {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.UpdateDeckSettings(r.Context(), uid, id, domainstudy.DeckSettingsPatch(patch))
	return deckSummary(result), err
}

func (h Handler) LearnSession(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	result, err := h.service.LearnSession(r.Context(), uid)
	return learnSession(result), err
}

func (h Handler) GraduateLearn(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in graduateRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) || len(r.Header.Values("Idempotency-Key")) != 1 || in.WordID <= 0 || in.HadErrors == nil {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.GraduateLearn(r.Context(), applicationstudy.GraduateInput{
		UserID: uid, WordID: in.WordID, HadErrors: *in.HadErrors, DeckID: in.DeckID, SessionVersion: in.SessionVersion, DurationMS: in.DurationMS.value,
		OccurredAt: time.Now(), OperationKey: r.Header.Get("Idempotency-Key"),
	})
	if err == nil {
		h.countMutation("learn_graduate", result.Replayed || result.AlreadyGraduated)
	}
	return graduateResult(result), err
}

func (h Handler) ReviewSession(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	result, err := h.review(r, uid, false)
	return reviewSession(result), err
}

func (h Handler) SubmitReview(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in reviewRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) || len(r.Header.Values("Idempotency-Key")) != 1 || in.WordID <= 0 || in.ScheduleVersion == nil {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.SubmitReview(r.Context(), applicationstudy.ReviewInput{
		UserID: uid, WordID: in.WordID, Rating: in.Rating, ScheduleVersion: *in.ScheduleVersion, DurationMS: in.DurationMS.value,
		OccurredAt: time.Now(), OperationKey: r.Header.Get("Idempotency-Key"),
	})
	if err == nil {
		h.countMutation("review_submit", result.Replayed || result.AlreadyReviewed)
	}
	return reviewResult(result), err
}

func (h Handler) ListWords(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q := r.URL.Query()
	deck, err := interfaceshttprespond.OptionalDeckID(q)
	page, validPage := interfaceshttprespond.QueryInt(q, "page", 0)
	limit, validLimit := interfaceshttprespond.QueryInt(q, "limit", 0)
	if err != nil || !validPage || !validLimit || len(q["filter"]) != 1 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.ListWords(r.Context(), uid, q.Get("filter"), deck, page, limit)
	return WordListResult{Items: mapSlice(result.Items, word), Total: result.Total, Page: result.Page, Limit: result.Limit}, err
}

func (h Handler) UpdateWordFlags(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	var patch WordFlagsPatch
	if err != nil || !interfaceshttprespond.DecodeStrict(w, r, &patch) {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.UpdateWordFlags(r.Context(), uid, id, domainstudy.WordFlagsPatch(patch))
	return WordFlagsResult(result), err
}

func (h Handler) Stats(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	days, valid := interfaceshttprespond.QueryInt(r.URL.Query(), "days", 30)
	if !valid {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.Stats(r.Context(), uid, days)
	return statsResult(result), err
}
