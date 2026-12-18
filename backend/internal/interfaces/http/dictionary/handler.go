package interfaceshttpdictionary

import (
	"errors"
	"net/http"
	"net/url"

	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/infra/metrics"
)

type Handler struct {
	metrics *inframetrics.Metrics
	service *applicationdictionary.Service
}

func New(service *applicationdictionary.Service) Handler {
	return Handler{service: service}
}

func (h Handler) WithMetrics(m *inframetrics.Metrics) Handler {
	h.metrics = m
	return h
}

func (h Handler) Lookup(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	entry, err := h.service.LookupForUser(r.Context(), uid, r.URL.Query().Get("word"))
	if err != nil {
		return nil, err
	}
	return lookupResult(entry), nil
}

func (h Handler) LookupAudio(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	result, err := h.service.LookupAudio(r.Context(), r.URL.Query().Get("word"))
	if err != nil {
		if !errors.Is(err, domaindictionary.ErrInvalidInput) {
			h.metrics.IncTTSSynthesis("error")
		}
	} else if result.Available && !result.Cached {
		h.metrics.IncTTSSynthesis("ok")
	}
	return AudioResult(result), err
}

func (h Handler) Search(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, domaindictionary.ErrInvalidInput
	}
	for key, values := range params {
		if (key != "q" && key != "limit") || len(values) != 1 {
			return nil, domaindictionary.ErrInvalidInput
		}
	}
	limit := "15"
	if params.Has("limit") {
		limit = params.Get("limit")
	}
	q, items, err := h.service.Search(r.Context(), params.Get("q"), limit)
	if err != nil {
		return nil, err
	}
	result := SearchResult{Query: q, Items: make([]SearchMatch, len(items))}
	for i, item := range items {
		result.Items[i] = SearchMatch(item)
	}
	return result, nil
}
