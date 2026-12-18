package interfaceshttpstudy

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
)

func (h Handler) CreateDeck(w http.ResponseWriter, r *http.Request) {
	uid, ok := interfaceshttpmiddleware.UserIDFromContext(r.Context())
	if !ok {
		interfaceshttprespond.Failure(w, http.StatusUnauthorized)
		return
	}
	var input createDeckRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &input) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	result, err := h.service.CreateDeck(r.Context(), uid, domainstudy.CustomDeck{Name: input.Name, Description: string(input.Description), Level: string(input.Level)})
	interfaceshttprespond.RespondContext(r.Context(), w, http.StatusCreated, deckSummary(result), err)
}

func (h Handler) DeleteDeck(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	return map[string]bool{"deleted": true}, h.service.DeleteDeck(r.Context(), uid, id)
}

func (h Handler) RemoveFromShelf(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	return map[string]bool{"removed": true}, h.service.RemoveFromShelf(r.Context(), uid, id)
}

func (h Handler) AddDeckWord(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	var input deckWordRequest
	if err != nil || !interfaceshttprespond.DecodeStrict(w, r, &input) {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	version, err := h.service.SetDeckWord(r.Context(), uid, id, input.WordID, new(string(input.Section)))
	return DeckWordResult{DeckID: id, WordID: input.WordID, ContentVersion: version}, err
}

func (h Handler) DeleteDeckWord(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	wordID, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "word_id"))
	if err != nil {
		return nil, err
	}
	version, err := h.service.SetDeckWord(r.Context(), uid, id, wordID, nil)
	return DeckWordResult{DeckID: id, WordID: wordID, ContentVersion: version}, err
}

func (h Handler) PacksManifest(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	packs, err := h.service.PacksManifest(r.Context(), uid)
	return PacksManifest{Packs: mapSlice(packs, func(p domainstudy.PackInfo) PackInfo { return PackInfo(p) })}, err
}

func matchesTag(header, etag string) bool {
	for value := range strings.SplitSeq(header, ",") {
		tag := strings.TrimSpace(value)
		if tag == "*" || strings.TrimPrefix(tag, "W/") == etag {
			return true
		}
	}
	return false
}

func (h Handler) DeckPack(w http.ResponseWriter, r *http.Request) {
	uid, ok := interfaceshttpmiddleware.UserIDFromContext(r.Context())
	if !ok {
		interfaceshttprespond.Failure(w, http.StatusUnauthorized)
		return
	}
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	tag := func(version int) string { return fmt.Sprintf(`"deck-%d-v%d"`, id, version) }
	header := strings.Join(r.Header.Values("If-None-Match"), ",")
	pack, err := h.service.DeckPack(r.Context(), uid, id, func(v int) bool { return matchesTag(header, tag(v)) })
	if err != nil {
		interfaceshttprespond.RespondContext(r.Context(), w, http.StatusOK, nil, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", tag(pack.ContentVersion))
	if pack.NotModified {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	interfaceshttprespond.WriteJSON(w, http.StatusOK, deckPack(pack))
}

func (h Handler) PullProgress(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 500)
	if err != nil || !valid || len(q["since_seq"]) > 1 {
		return nil, interfaceshttprespond.ErrBadRequest
	}
	var since int64
	if q.Has("since_seq") {
		since, err = strconv.ParseInt(q.Get("since_seq"), 10, 64)
		if err != nil {
			return nil, interfaceshttprespond.ErrBadRequest
		}
	}
	result, err := h.service.PullProgress(r.Context(), uid, since, limit)
	return PullResult{NextSeq: result.NextSeq, HasMore: result.HasMore, ServerTime: result.ServerTime,
		Items: mapSlice(result.Items, func(item domainstudy.ProgressItem) ProgressItem { return ProgressItem(item) })}, err
}

func (h Handler) review(r *http.Request, uid int64, compact bool) (applicationstudy.ReviewSessionResult, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	limit, valid := interfaceshttprespond.QueryInt(q, "limit", 0)
	for key, values := range q {
		// Legacy clients may send user_id. Only the authenticated uid is used.
		if len(values) != 1 || (key != "mode" && key != "deck_id" && key != "limit" && key != "user_id") {
			return applicationstudy.ReviewSessionResult{}, interfaceshttprespond.ErrBadRequest
		}
	}
	if err != nil || !valid || (q.Has("mode") && q.Get("mode") == "") {
		return applicationstudy.ReviewSessionResult{}, interfaceshttprespond.ErrBadRequest
	}
	id, err := interfaceshttprespond.OptionalDeckID(q)
	if err != nil {
		return applicationstudy.ReviewSessionResult{}, err
	}
	return h.service.Review(r.Context(), uid, applicationstudy.ReviewOptions{
		DeckID: id, Mode: q.Get("mode"), Limit: limit, Compact: compact,
	})
}

func (h Handler) ReviewQueue(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	result, err := h.review(r, uid, true)
	return ReviewQueueResult{TodayReviewed: result.TodayReviewed, DailyReviewLimit: result.DailyReviewLimit,
		Items: mapSlice(result.Items, func(item applicationstudy.ReviewItem) QueueItem {
			return QueueItem{WordID: item.Word.ID, Intervals: preview(item.Intervals)}
		})}, err
}
