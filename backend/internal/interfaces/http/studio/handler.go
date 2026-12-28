package interfaceshttpstudio

import (
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	app "thoth/backend/internal/application/studio"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
	mw "thoth/backend/internal/interfaces/http/middleware"
	respond "thoth/backend/internal/interfaces/http/respond"
)

type Handler struct{ Service *app.Service }
type progress struct {
	Status      string  `json:"status"`
	ProgressSec int32   `json:"progress_sec"`
	ScrollRatio float32 `json:"scroll_ratio"`
}

type item struct {
	ID          int64     `json:"id"`
	Source      string    `json:"source"`
	ExternalID  string    `json:"external_id"`
	Channel     string    `json:"channel"`
	Title       string    `json:"title"`
	URL         string    `json:"url"`
	PublishedAt time.Time `json:"published_at"`
	DurationSec *int32    `json:"duration_sec"`
	YouTubeID   *string   `json:"youtube_id"`
	Summary     string    `json:"summary"`
	Progress    progress  `json:"progress"`
}

func dto(m d.Item) item {
	return item{m.ID, m.Source, m.ExternalID, m.Channel, m.Title, m.URL, m.PublishedAt, m.DurationSec, m.YouTubeID, m.Summary, progress(m.Progress)}
}

func cursor(m d.Item) string {
	return base64.RawURLEncoding.EncodeToString([]byte(m.PublishedAt.Format(time.RFC3339Nano) + "|" + strconv.FormatInt(m.ID, 10)))
}

func filter(raw string) (d.Filter, error) {
	var f d.Filter
	q, err := url.ParseQuery(raw)
	if err != nil {
		return f, respond.ErrBadRequest
	}
	for k, values := range q {
		switch k {
		case "source", "channel", "month", "status", "q", "limit", "cursor":
		default:
			return f, respond.ErrBadRequest
		}
		if len(values) != 1 || !utf8.ValidString(values[0]) || strings.ContainsRune(values[0], 0) {
			return f, respond.ErrBadRequest
		}
	}
	f.Source = q.Get("source")
	if f.Source != "nos_news" && f.Source != "nos_mt" {
		return f, respond.ErrBadRequest
	}
	f.Channel = strings.ToLower(strings.TrimSpace(q.Get("channel")))
	if f.Channel == "unsaved" {
		f.Channel = "Unsaved"
	}
	f.Search = strings.TrimSpace(q.Get("q"))
	f.Status = "all"
	if q.Has("status") {
		f.Status = q.Get("status")
	}
	if f.Status != "all" && !d.ValidStatus(f.Status) {
		return f, respond.ErrBadRequest
	}
	f.Limit = 25
	if q.Has("limit") {
		n, err := strconv.ParseUint(q.Get("limit"), 10, 8)
		if err != nil || n < 1 || n > 50 {
			return f, respond.ErrBadRequest
		}
		f.Limit = int32(n)
	}
	if q.Has("month") {
		loc, err := time.LoadLocation("Europe/Amsterdam")
		if err != nil {
			return f, err
		}
		t, err := time.ParseInLocation("2006-01", q.Get("month"), loc)
		if err != nil || t.Year() == 0 {
			return f, respond.ErrBadRequest
		}
		f.MonthStart, f.MonthEnd = &t, new(t.AddDate(0, 1, 0))
	}
	if q.Has("cursor") {
		b, err := base64.RawURLEncoding.Strict().DecodeString(q.Get("cursor"))
		if err != nil {
			return f, respond.ErrBadRequest
		}
		stamp, id, ok := strings.Cut(string(b), "|")
		t, err := time.Parse(time.RFC3339Nano, stamp)
		if !ok || err != nil || t.Year() == 0 {
			return f, respond.ErrBadRequest
		}
		f.BeforeTime = &t
		f.BeforeID, err = respond.PositiveID(id)
		if err != nil {
			return f, err
		}
	}
	return f, nil
}

func (h Handler) List(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	f, err := filter(r.URL.RawQuery)
	if err != nil {
		return nil, err
	}
	rows, err := h.Service.List(r.Context(), uid, f)
	if err != nil {
		return nil, err
	}
	var next *string
	if len(rows) > int(f.Limit) {
		rows = rows[:f.Limit]
		next = new(cursor(rows[len(rows)-1]))
	}
	items := make([]item, len(rows))
	for i, m := range rows {
		items[i] = dto(m)
	}
	return map[string]any{"items": items, "next_cursor": next}, nil
}

type paragraph struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type cue struct {
	StartMS    int64  `json:"start_ms"`
	DurationMS int64  `json:"duration_ms"`
	Text       string `json:"text"`
}

func writeContent(w http.ResponseWriter, r *http.Request, m d.Item, c d.Content, err error) {
	if errors.Is(err, d.ErrUpstream) {
		mw.RecordError(r.Context(), err)
		respond.Failure(w, http.StatusBadGateway)
		return
	}
	if err != nil {
		respond.RespondContext(r.Context(), w, http.StatusOK, nil, err)
		return
	}
	paragraphs := make([]paragraph, len(c.Paragraphs))
	for i, p := range c.Paragraphs {
		paragraphs[i] = paragraph(p)
	}
	cues := make([]cue, len(c.Cues))
	for i, v := range c.Cues {
		cues[i] = cue(v)
	}
	respond.WriteJSON(w, http.StatusOK, map[string]any{"item": dto(m), "paragraphs": paragraphs, "youtube_id": m.YouTubeID, "transcript_available": len(cues) > 0, "cues": cues})
}

func (h Handler) Content(w http.ResponseWriter, r *http.Request) {
	uid, ok := mw.UserIDFromContext(r.Context())
	if !ok {
		respond.Failure(w, http.StatusUnauthorized)
		return
	}
	id, err := respond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		respond.RespondContext(r.Context(), w, http.StatusOK, nil, err)
		return
	}
	m, c, err := h.Service.Content(r.Context(), uid, id)
	writeContent(w, r, m, c, err)
}

func (h Handler) FetchURL(w http.ResponseWriter, r *http.Request) {
	uid, ok := mw.UserIDFromContext(r.Context())
	if !ok {
		respond.Failure(w, http.StatusUnauthorized)
		return
	}
	var in struct {
		URL string `json:"url"`
	}
	if !respond.DecodeStrict(w, r, &in) || in.URL == "" {
		respond.Failure(w, http.StatusBadRequest)
		return
	}
	m, c, err := h.Service.FetchURL(r.Context(), uid, in.URL)
	writeContent(w, r, m, c, err)
}

func (h Handler) Progress(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	id, err := respond.PositiveID(chi.URLParam(r, "id"))
	if err != nil {
		return nil, err
	}
	var in struct {
		Status  string  `json:"status"`
		Seconds int32   `json:"progress_sec"`
		Ratio   float64 `json:"scroll_ratio"`
	}
	if !respond.DecodeStrict(w, r, &in) || in.Ratio < 0 || in.Ratio > 1 {
		return nil, respond.ErrBadRequest
	}
	p := d.Progress{Status: in.Status, ProgressSec: in.Seconds, ScrollRatio: float32(in.Ratio)}
	stamp, err := h.Service.SetProgress(r.Context(), uid, id, p)
	return map[string]any{"media_item_id": id, "status": p.Status, "progress_sec": p.ProgressSec, "scroll_ratio": p.ScrollRatio, "updated_at": stamp}, err
}

func (h Handler) Highlights(_ http.ResponseWriter, r *http.Request, uid int64) (any, error) {
	rows, err := h.Service.Highlights(r.Context(), uid)
	if err != nil {
		return nil, err
	}
	type highlight struct {
		WordID     int64  `json:"word_id"`
		Status     string `json:"status"`
		Lapses     int32  `json:"lapses"`
		IsFavorite bool   `json:"is_favorite"`
	}
	items := make(map[string]highlight, len(rows))
	for _, v := range rows {
		items[v.Lemma] = highlight{v.WordID, v.Status, v.Lapses, v.IsFavorite}
	}
	return map[string]any{"items": items}, nil
}

var printable = regexp.MustCompile("^[ -~]{1,128}$")

func (h Handler) Promote(w http.ResponseWriter, r *http.Request) {
	uid, ok := mw.UserIDFromContext(r.Context())
	if !ok {
		respond.Failure(w, http.StatusUnauthorized)
		return
	}
	var input struct {
		Lemma    string `json:"lemma"`
		DeckID   *int64 `json:"deck_id"`
		Sentence *struct {
			NL    string `json:"nl"`
			EN    string `json:"en"`
			Title string `json:"source_title"`
			URL   string `json:"source_url"`
		} `json:"context_sentence"`
	}
	keys := r.Header.Values("Idempotency-Key")
	if len(keys) > 1 || len(keys) == 1 && !printable.MatchString(keys[0]) || !respond.DecodeStrict(w, r, &input) {
		respond.Failure(w, http.StatusBadRequest)
		return
	}
	in := d.Promotion{Lemma: input.Lemma, DeckID: input.DeckID}
	if s := input.Sentence; s != nil {
		in.Sentence = &domainstudy.FavoriteExampleInput{NL: s.NL, EN: s.EN, SourceType: "studio", SourceTitle: s.Title, SourceURL: s.URL}
	}
	out, err := h.Service.Promote(r.Context(), uid, in)
	if errors.Is(err, d.ErrPublicDeck) {
		respond.Failure(w, http.StatusForbidden)
		return
	}
	if err != nil {
		respond.RespondContext(r.Context(), w, http.StatusOK, nil, err)
		return
	}
	v := out.Word
	word := map[string]any{"id": v.ID, "lemma": v.Lemma, "article": v.Article, "ipa": v.IPA, "pos": v.POS, "source": v.Source, "en": v.EN, "zh": v.ZH}
	response := map[string]any{"word": word, "deck_id": out.DeckID, "deck_name": out.DeckName, "created": out.Created, "added_to_deck": out.Added}
	if s := out.Saved; s != nil {
		response["saved_sentence"] = map[string]any{"id": s.ID, "nl": s.NL, "source_type": s.SourceType, "source_title": s.SourceTitle, "source_url": s.SourceURL}
	}
	code := http.StatusOK
	if out.Created {
		code = http.StatusCreated
	}
	respond.WriteJSON(w, code, response)
}
