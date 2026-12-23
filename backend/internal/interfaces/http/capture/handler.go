package interfaceshttpcapture

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	a "thoth/backend/internal/application/capture"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/metrics"
	auth "thoth/backend/internal/interfaces/http/middleware"
	respond "thoth/backend/internal/interfaces/http/respond"
)

func imageURL(id int64) string { return fmt.Sprintf("/api/captures/%d/image", id) }

type CaptureWord struct {
	Lemma    string  `json:"lemma"`
	InWords  bool    `json:"in_words"`
	WordID   *int64  `json:"word_id"`
	Article  *string `json:"article"`
	POS      *string `json:"pos"`
	EN       string  `json:"en"`
	Surface  string  `json:"surface_form"`
	Sentence string  `json:"context_sentence"`
	Status   string  `json:"status"`
	Deck     *int64  `json:"added_deck_id"`
}

type CaptureDetail struct {
	ID       int64         `json:"id"`
	Category string        `json:"category"`
	Text     string        `json:"extracted_text"`
	Context  string        `json:"context"`
	Enhanced bool          `json:"enhanced"`
	ImageURL string        `json:"image_url"`
	Created  time.Time     `json:"created_at"`
	Updated  time.Time     `json:"updated_at"`
	Words    []CaptureWord `json:"words"`
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func detail(c d.Capture, err error) (any, error) {
	words := make([]CaptureWord, len(c.Words))
	for i, w := range c.Words {
		words[i] = CaptureWord{w.Lemma, w.WordID != nil, w.WordID, optional(w.Article), optional(w.POS), w.EN, w.Surface, w.Sentence, w.Status, w.AddedDeckID}
	}
	return CaptureDetail{c.ID, c.Category, c.Text, c.Context, c.Enhanced, imageURL(c.ID), c.CreatedAt, c.UpdatedAt, words}, err
}

type handler struct {
	s       *a.Service
	metrics *inframetrics.Metrics
}

type endpoint func(http.ResponseWriter, *http.Request, int64, int64) (any, error)

func bind(success int, fn endpoint) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, ok := auth.UserIDFromContext(r.Context())
		if !ok {
			respond.Failure(w, 401)
			return
		}
		var id int64
		var err error
		if raw := chi.URLParam(r, "id"); raw != "" {
			id, err = respond.PositiveID(raw)
			if err != nil {
				respond.Failure(w, 400)
				return
			}
		}
		code := success
		out, err := fn(w, r, u, id)
		var large *http.MaxBytesError
		switch {
		case err == nil:
			if out != nil {
				respond.WriteJSON(w, code, out)
			}
			return
		case errors.Is(err, d.ErrInvalid):
			code = 400
		case errors.Is(err, d.ErrConflict):
			code = 409
		case errors.Is(err, d.ErrMissing):
			code = 404
		case errors.As(err, &large), errors.Is(err, d.ErrTooLarge):
			code = 413
		case errors.Is(err, d.ErrStorageFull):
			respond.WriteJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Capture storage limit reached"})
			return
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

func Register(r, slow chi.Router, s *a.Service) {
	RegisterWithMetrics(r, slow, s, nil)
}

func RegisterWithMetrics(r, slow chi.Router, s *a.Service, m *inframetrics.Metrics) {
	h := handler{s: s, metrics: m}
	r.Get("/api/captures/capabilities", bind(200, h.capabilities))
	slow.With(auth.BlockDemo).Post("/api/captures", bind(201, h.create))
	r.Get("/api/captures", bind(200, h.list))
	r.Get("/api/captures/{id}", bind(200, h.get))
	r.Patch("/api/captures/{id}", bind(200, h.patch))
	r.Delete("/api/captures/{id}", bind(200, h.remove))
	slow.With(auth.BlockDemo).Post("/api/captures/{id}/enhance", bind(200, h.enhance))
	r.Post("/api/captures/{id}/commit", bind(200, h.commit))
	r.Get("/api/captures/{id}/image", bind(200, h.image))
	r.Get("/api/words/{id}/captures", bind(200, h.anchors))
}

func (h handler) capabilities(_ http.ResponseWriter, r *http.Request, u, _ int64) (any, error) {
	if auth.IsDemoFromContext(r.Context()) {
		return map[string]any{"vision_enabled": false, "daily_limit": 0, "remaining_today": 0}, nil
	}
	enabled, limit, left, err := h.s.Capabilities(r.Context(), u)
	return map[string]any{"vision_enabled": enabled, "daily_limit": limit, "remaining_today": left}, err
}

func (h handler) create(w http.ResponseWriter, r *http.Request, u, _ int64) (any, error) {
	const size = 5 << 20
	if r.ContentLength > size {
		return nil, d.ErrTooLarge
	}
	r.Body = http.MaxBytesReader(w, r.Body, size)
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, d.ErrInvalid
	}
	f, err := reader.ReadForm(size)
	if err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return nil, d.ErrTooLarge
		}
		return nil, d.ErrInvalid
	}
	fields := url.Values(f.Value)
	defer func() { _ = f.RemoveAll() }()
	if len(f.File) != 1 || len(f.File["image"]) != 1 {
		return nil, d.ErrInvalid
	}
	for key, vs := range f.Value {
		if len(vs) != 1 || key != "extracted_text" && key != "category" && key != "enhance" {
			return nil, d.ErrInvalid
		}
	}
	enhance := false
	if f.Value["enhance"] != nil {
		v, err := strconv.ParseBool(fields.Get("enhance"))
		if err != nil {
			return nil, d.ErrInvalid
		}
		enhance = v
	}
	file, err := f.File["image"][0].Open()
	if err != nil {
		return nil, d.ErrInvalid
	}
	defer func() { _ = file.Close() }()
	capture, err := h.s.Create(r.Context(), u, file, fields.Get("extracted_text"), fields.Get("category"), enhance)
	if enhance {
		h.recordVision(err)
	}
	return detail(capture, err)
}

func (h handler) list(_ http.ResponseWriter, r *http.Request, u, _ int64) (any, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, d.ErrInvalid
	}
	for k, vs := range q {
		if len(vs) != 1 || k != "category" && k != "q" && k != "page" && k != "limit" {
			return nil, d.ErrInvalid
		}
	}
	page, pok := respond.QueryInt(q, "page", 1)
	limit, lok := respond.QueryInt(q, "limit", 20)
	if !pok || !lok {
		return nil, d.ErrInvalid
	}
	rows, total, err := h.s.List(r.Context(), u, a.Filter{Category: q.Get("category"), Query: q.Get("q"), Page: page, Limit: limit})
	items := make([]map[string]any, len(rows))
	for i, v := range rows {
		items[i] = map[string]any{"id": v.ID, "category": v.Category, "excerpt": v.Excerpt, "word_count": v.WordCount, "added_count": v.AddedCount, "enhanced": v.Enhanced, "image_url": imageURL(v.ID), "created_at": v.CreatedAt}
	}
	return map[string]any{"items": items, "total": total, "page": page, "limit": limit}, err
}

func (h handler) get(_ http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	return detail(h.s.Get(r.Context(), u, id))
}

func (h handler) enhance(_ http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	capture, err := h.s.Enhance(r.Context(), u, id)
	h.recordVision(err)
	return detail(capture, err)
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

func (h handler) remove(_ http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	return map[string]bool{"deleted": true}, h.s.Delete(r.Context(), u, id)
}

func (h handler) patch(w http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	var p struct {
		Text     *string `json:"extracted_text"`
		Category *string `json:"category"`
	}
	if !respond.DecodeStrict(w, r, &p) {
		return nil, d.ErrInvalid
	}
	return detail(h.s.Patch(r.Context(), u, id, p.Text, p.Category))
}

func (h handler) commit(w http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	var p struct {
		IDs  []int64 `json:"word_ids"`
		Deck *int64  `json:"deck_id"`
	}
	if !respond.DecodeStrict(w, r, &p) {
		return nil, d.ErrInvalid
	}
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if keys := r.Header.Values("Idempotency-Key"); len(keys) > 0 && (len(keys) != 1 || key == "" || len(key) > 128 || !d.Valid(key, 128)) {
		return nil, d.ErrInvalid
	}
	c, err := h.s.Commit(r.Context(), u, a.CommitRequest{CaptureID: id, WordIDs: p.IDs, DeckID: p.Deck, OperationKey: key})
	if err != nil {
		return nil, err
	}
	capture, _ := detail(c.Capture, nil)
	return map[string]any{"deck_id": c.DeckID, "deck_name": c.Name, "added_count": c.Added, "content_version": c.Version, "capture": capture}, nil
}

func (h handler) image(w http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	b, err := h.s.Image(r.Context(), u, id)
	if err != nil {
		return nil, err
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("Vary", "Authorization")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, err = io.Copy(w, bytes.NewReader(b)); err != nil {
		auth.RecordError(r.Context(), err)
	}
	return nil, nil
}

func (h handler) anchors(_ http.ResponseWriter, r *http.Request, u, id int64) (any, error) {
	rows, err := h.s.Anchors(r.Context(), u, id)
	items := make([]map[string]any, len(rows))
	for i, v := range rows {
		items[i] = map[string]any{"capture_id": v.CaptureID, "category": v.Category, "surface_form": v.SurfaceForm, "context_sentence": v.ContextSentence, "image_url": imageURL(v.CaptureID), "created_at": v.CreatedAt}
	}
	return map[string]any{"items": items}, err
}
