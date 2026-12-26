package interfaceshttpcapture

import (
	"bytes"
	"errors"
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"

	a "thoth/backend/internal/application/capture"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/metrics"
	auth "thoth/backend/internal/interfaces/http/middleware"
	respond "thoth/backend/internal/interfaces/http/respond"
)

type CaptureWord struct {
	Lemma    string  `json:"lemma"`
	InWords  bool    `json:"in_words"`
	WordID   *int64  `json:"word_id"`
	Article  *string `json:"article"`
	POS      *string `json:"pos"`
	EN       string  `json:"en"`
	ZH       string  `json:"zh,omitempty"`
	Surface  string  `json:"surface_form"`
	Sentence string  `json:"context_sentence"`
	Status   string  `json:"status"`
	Deck     *int64  `json:"added_deck_id"`
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func mapWords(matches []d.Word) []CaptureWord {
	words := make([]CaptureWord, len(matches))
	for i, w := range matches {
		words[i] = CaptureWord{w.Lemma, w.WordID != nil, w.WordID, optional(w.Article), optional(w.POS), w.EN, w.ZH, w.Surface, w.Sentence, w.Status, nil}
	}
	return words
}

type handler struct {
	s       *a.Service
	metrics *inframetrics.Metrics
}

type endpoint func(http.ResponseWriter, *http.Request, int64) (any, error)

func bind(fn endpoint) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, ok := auth.UserIDFromContext(r.Context())
		if !ok {
			respond.Failure(w, 401)
			return
		}
		out, err := fn(w, r, u)
		code := http.StatusOK
		var large *http.MaxBytesError
		switch {
		case err == nil:
			if out != nil {
				respond.WriteJSON(w, code, out)
			}
			return
		case errors.Is(err, d.ErrInvalid):
			code = 400
		case errors.As(err, &large), errors.Is(err, d.ErrTooLarge):
			code = 413
		case errors.Is(err, d.ErrQuota):
			code = 429
		case errors.Is(err, d.ErrUnavailable):
			code = 503
		default:
			code = 500
		}
		if code >= 500 {
			auth.RecordError(r.Context(), err)
		}
		respond.Failure(w, code)
	}
}

func Register(r, slow chi.Router, s *a.Service, m *inframetrics.Metrics, limitSearch func(http.Handler) http.Handler) {
	h := handler{s, m}
	r.Get("/api/captures/capabilities", bind(h.capabilities))
	r.With(limitSearch).Post("/api/captures/match", bind(h.match))
	slow.With(auth.BlockDemo).Post("/api/captures/enhance", bind(h.enhance))
}

func (h handler) capabilities(_ http.ResponseWriter, r *http.Request, u int64) (any, error) {
	if auth.IsDemoFromContext(r.Context()) {
		return map[string]any{"vision_enabled": false, "daily_limit": 0, "remaining_today": 0}, nil
	}
	enabled, limit, left, err := h.s.Capabilities(r.Context(), u)
	return map[string]any{"vision_enabled": enabled, "daily_limit": limit, "remaining_today": left}, err
}

func (h handler) recordVision(err error) {
	switch {
	case err == nil:
		h.metrics.IncVision("ok")
	case errors.Is(err, d.ErrQuota):
		h.metrics.IncVision("quota_exceeded")
	case errors.Is(err, d.ErrUnavailable):
		h.metrics.IncVision("unavailable")
	}
}

func (h handler) match(w http.ResponseWriter, r *http.Request, u int64) (any, error) {
	var p struct {
		Text   string `json:"text"`
		Lemmas []struct {
			Lemma    string `json:"lemma"`
			Surface  string `json:"surface_form"`
			Sentence string `json:"context_sentence"`
		} `json:"lemmas"`
	}
	if !respond.DecodeStrict(w, r, &p) {
		return nil, d.ErrInvalid
	}
	tokens := make([]d.Token, len(p.Lemmas))
	for i, t := range p.Lemmas {
		tokens[i] = d.Token(t)
	}
	words, err := h.s.Match(r.Context(), u, p.Text, tokens)
	return map[string]any{"words": mapWords(words)}, err
}

func (h handler) enhance(w http.ResponseWriter, r *http.Request, u int64) (any, error) {
	// Allow bounded multipart framing in addition to the file itself.
	const size = 5 << 20
	r.Body = http.MaxBytesReader(w, r.Body, size+(64<<10))
	var large *http.MaxBytesError
	reader, err := r.MultipartReader()
	if err != nil {
		if errors.As(err, &large) {
			return nil, err
		}
		return nil, d.ErrInvalid
	}
	part, err := reader.NextPart()
	if err != nil {
		if errors.As(err, &large) {
			return nil, err
		}
		return nil, d.ErrInvalid
	}
	if part.FormName() != "image" || part.FileName() == "" {
		return nil, d.ErrInvalid
	}
	data, err := io.ReadAll(io.LimitReader(part, size+1))
	if len(data) > size {
		return nil, d.ErrTooLarge
	}
	if err != nil {
		if errors.As(err, &large) {
			return nil, err
		}
		return nil, d.ErrInvalid
	}
	if _, err = reader.NextPart(); !errors.Is(err, io.EOF) {
		if errors.As(err, &large) {
			return nil, err
		}
		return nil, d.ErrInvalid
	}
	result, err := h.s.Enhance(r.Context(), u, bytes.NewReader(data))
	h.recordVision(err)
	if err != nil {
		return nil, err
	}
	return map[string]any{"category": result.Category, "extracted_text": result.Text, "context": result.Context, "words": mapWords(result.Words)}, nil
}
