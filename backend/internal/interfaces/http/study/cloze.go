package interfaceshttpstudy

import (
	"net/http"
	"net/url"

	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/interfaces/http/respond"
)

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
