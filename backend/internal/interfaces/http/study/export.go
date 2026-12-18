package interfaceshttpstudy

import (
	"net/http"
	"net/url"
	"time"

	"thoth/backend/internal/domain/study"
)

type ExportResult struct {
	Truncated  bool             `json:"truncated"`
	ExportedAt time.Time        `json:"exported_at"`
	Scope      string           `json:"scope"`
	Words      []ExportWord     `json:"words"`
	Notes      []ExportNote     `json:"notes"`
	Sentences  []ExportSentence `json:"sentences"`
}

func (h Handler) Export(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(params) > 0 && (len(params) != 1 || len(params["scope"]) != 1) {
		return nil, domainstudy.ErrInvalidInput
	}
	result, err := h.service.Export(r.Context(), uid, params.Get("scope"))
	if err != nil {
		return nil, err
	}
	return ExportResult{
		Truncated: result.Truncated, Scope: result.Scope, ExportedAt: result.ExportedAt,
		Words:     mapSlice(result.Words, func(w domainstudy.ExportWord) ExportWord { return ExportWord(w) }),
		Notes:     mapSlice(result.Notes, func(n domainstudy.ExportNote) ExportNote { return ExportNote(n) }),
		Sentences: mapSlice(result.Sentences, func(s domainstudy.ExportSentence) ExportSentence { return ExportSentence(s) }),
	}, nil
}
