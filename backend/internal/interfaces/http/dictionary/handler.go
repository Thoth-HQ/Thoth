package interfaceshttpdictionary

import (
	"net/http"

	"thoth/backend/internal/application/dictionary"
)

type Handler struct {
	service *applicationdictionary.Service
}

func New(service *applicationdictionary.Service) Handler {
	return Handler{service: service}
}

func (h Handler) Lookup(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	entry, err := h.service.Lookup(r.Context(), r.URL.Query().Get("word"))
	if err != nil {
		return nil, err
	}
	return lookupResult(entry), nil
}

func (h Handler) LookupAudio(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	result, err := h.service.LookupAudio(r.Context(), r.URL.Query().Get("word"))
	return AudioResult(result), err
}
