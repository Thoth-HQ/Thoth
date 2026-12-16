package interfaceshttpcorpus

import (
	"net/http"
	"net/url"
	"strconv"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/interfaces/http/respond"
)

type Handler struct {
	service *applicationcorpus.Service
}

func New(service *applicationcorpus.Service) Handler {
	return Handler{service: service}
}

func parseQuery(r *http.Request, search bool) (applicationcorpus.SearchInput, error) {
	var input applicationcorpus.SearchInput
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || q.Has("q") != search {
		return input, interfaceshttprespond.ErrBadRequest
	}
	for key, values := range q {
		if len(values) != 1 {
			return input, interfaceshttprespond.ErrBadRequest
		}
		switch key {
		case "q":
			input.Query = values[0]
		case "register":
			input.Register = values[0]
		case "limit":
			input.Limit, err = strconv.Atoi(values[0])
			if err != nil || input.Limit <= 0 {
				return input, interfaceshttprespond.ErrBadRequest
			}
		case "offset":
			input.Offset, err = strconv.Atoi(values[0])
			if err != nil {
				return input, interfaceshttprespond.ErrBadRequest
			}
		default:
			return input, interfaceshttprespond.ErrBadRequest
		}
	}
	return input, nil
}

func (h Handler) Search(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	in, err := parseQuery(r, true)
	if err != nil {
		return nil, err
	}
	result, err := h.service.Search(r.Context(), in)
	if err != nil {
		return nil, err
	}
	return SearchResult{Query: result.Query, Items: sentences(result.Items), HasMore: result.HasMore}, nil
}

func (h Handler) WordExamples(_ http.ResponseWriter, r *http.Request, _ int64) (any, error) {
	id, err := interfaceshttprespond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	in, err := parseQuery(r, false)
	if err != nil {
		return nil, err
	}
	result, err := h.service.WordExamples(r.Context(), applicationcorpus.WordExamplesInput{
		WordID: id, Register: in.Register, Limit: in.Limit, Offset: in.Offset,
	})
	if err != nil {
		return nil, err
	}
	return WordExamplesResult{WordID: result.WordID, Lemma: result.Lemma, Items: sentences(result.Items), HasMore: result.HasMore}, nil
}
