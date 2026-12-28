package interfaceshttpstudy

import (
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
)

func (h Handler) Preferences(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	p, err := h.service.Preferences(r.Context(), uid)
	return PreferencesResult(p), err
}

func (h Handler) UpdatePreferences(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in preferencesRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	p, err := h.service.UpdatePreferences(r.Context(), uid, domainstudy.PreferencesPatch{
		AutoPlay: in.AutoPlay.value, ArticleColors: in.ArticleColors.value,
		SyllableBreaks: in.SyllableBreaks.value, Language: in.Language.value, ReviewBatchSize: in.ReviewBatchSize.value,
	})
	return PreferencesResult(p), err
}

func (h Handler) WordNote(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	note, err := h.service.WordNote(r.Context(), uid, id)
	return WordNote(note), err
}

func (h Handler) SetWordNote(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	var in noteRequest
	if err != nil || !interfaceshttprespond.DecodeStrict(w, r, &in) || in.Note == nil {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	note, err := h.service.SetWordNote(r.Context(), uid, id, string(*in.Note))
	return WordNote(note), err
}

func listParams(r *http.Request) (page int, afterID *int64, limit int, err error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return 0, nil, 0, interfaceshttprespond.ErrBadRequest
	}
	limit, validLimit := interfaceshttprespond.QueryInt(q, "limit", 20)
	if !validLimit {
		return 0, nil, 0, interfaceshttprespond.ErrBadRequest
	}
	if q.Has("after_id") {
		if q.Has("page") || len(q["after_id"]) != 1 {
			return 0, nil, 0, interfaceshttprespond.ErrBadRequest
		}
		v, parseErr := strconv.ParseInt(q.Get("after_id"), 10, 64)
		if parseErr != nil || v < 0 {
			return 0, nil, 0, interfaceshttprespond.ErrBadRequest
		}
		return 1, &v, limit, nil
	}
	page, validPage := interfaceshttprespond.QueryInt(q, "page", 1)
	if !validPage {
		return 0, nil, 0, interfaceshttprespond.ErrBadRequest
	}
	return page, nil, limit, nil
}

func (h Handler) ListWordNotes(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	page, afterID, limit, err := listParams(r)
	if err != nil {
		return nil, err
	}
	var items []domainstudy.WordNoteItem
	var total int
	if afterID != nil {
		items, total, err = h.service.ListWordNotesAfter(r.Context(), uid, *afterID, limit)
	} else {
		items, total, err = h.service.ListWordNotes(r.Context(), uid, page, limit)
	}
	return Page[WordNoteItem]{Page: page, Limit: limit, Total: total,
		Items: mapSlice(items, func(n domainstudy.WordNoteItem) WordNoteItem { return WordNoteItem(n) })}, err
}

func (h Handler) ListFavoriteExamples(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	page, afterID, limit, err := listParams(r)
	if err != nil {
		return nil, err
	}
	var items []domainstudy.FavoriteExample
	var total int
	if afterID != nil {
		items, total, err = h.service.ListFavoriteExamplesAfter(r.Context(), uid, *afterID, limit)
	} else {
		items, total, err = h.service.ListFavoriteExamples(r.Context(), uid, page, limit)
	}
	return Page[FavoriteExample]{Page: page, Limit: limit, Total: total, Items: mapSlice(items, favoriteExample)}, err
}

func (h Handler) SaveFavoriteExample(w http.ResponseWriter, r *http.Request) {
	uid, ok := interfaceshttpmiddleware.UserIDFromContext(r.Context())
	if !ok {
		interfaceshttprespond.Failure(w, http.StatusUnauthorized)
		return
	}
	var in favoriteExampleRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	var forms []string
	if in.TargetForms.value != nil {
		forms = mapSlice(*in.TargetForms.value, func(form requestText) string { return string(form) })
	}
	item, created, err := h.service.SaveFavoriteExample(r.Context(), uid, domainstudy.FavoriteExampleInput{
		WordID: in.WordID, TargetForms: forms, NL: string(in.NL), EN: string(in.EN), ZH: string(in.ZH), AudioURL: (*string)(in.AudioURL), SourceType: string(in.SourceType), SourceTitle: string(in.SourceTitle), SourceURL: string(in.SourceURL),
	})
	code := http.StatusOK
	if created {
		code = http.StatusCreated
	}
	interfaceshttprespond.RespondContext(r.Context(), w, code, favoriteExample(item), err)
}

func (h Handler) DeleteFavoriteExample(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	return map[string]bool{"deleted": true}, h.service.DeleteFavoriteExample(r.Context(), uid, id)
}

func (h Handler) SpellingPractice(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 15)
	q.Del("limit")
	if err != nil || !valid || len(q) != 0 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	items, err := h.service.SpellingPractice(r.Context(), uid, limit)
	return SpellingPracticeResult{Items: mapSlice(items, func(w domainstudy.SpellingPracticeWord) SpellingPracticeWord {
		if w.Variants == nil {
			w.Variants = []string{}
		}
		return SpellingPracticeWord(w)
	})}, err
}

func (h Handler) ArticlePractice(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 20)
	if err != nil || !valid {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	items, err := h.service.ArticlePractice(r.Context(), uid, limit)
	return ArticlePracticeResult{Items: mapSlice(items, func(w domainstudy.ArticlePracticeWord) ArticlePracticeWord { return ArticlePracticeWord(w) })}, err
}

func (h Handler) FinishSprint(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	var in sprintRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) || in.Total == nil || in.Correct == nil || in.DurationMS == nil || len(r.Header.Values("Idempotency-Key")) != 1 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	result, err := h.service.FinishSprint(r.Context(), applicationstudy.SprintInput{
		UserID: uid, Total: *in.Total, Correct: *in.Correct, DurationMS: *in.DurationMS,
		OccurredAt: time.Now(), OperationKey: r.Header.Get("Idempotency-Key"),
	})
	if err == nil {
		h.countMutation("sprint_finish", result.AlreadyRecorded)
	}
	return SprintResult(result), err
}

func (h Handler) VerbPractice(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 15)
	q.Del("limit")
	if err != nil || !valid || len(q) != 0 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	items, err := h.service.VerbPractice(r.Context(), uid, limit)
	return VerbPracticeResult{Items: mapSlice(items, func(w domainstudy.VerbPracticeWord) VerbPracticeWord {
		return VerbPracticeWord{
			WordID: w.WordID, Lemma: w.Lemma, Syllables: w.Syllables, IsReflexive: w.IsReflexive,
			EN: w.EN, ZH: w.ZH, AudioWordURL: w.AudioWordURL, Conjugations: VerbConjugation(w.Conjugations),
		}
	})}, err
}
