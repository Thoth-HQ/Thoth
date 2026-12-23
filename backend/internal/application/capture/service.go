package applicationcapture

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"

	d "thoth/backend/internal/domain/capture"
)

type Change struct {
	ID                      int64
	Path                    string
	Category, Text, Context *string
	Tokens                  []d.Token
	ExpectedUpdatedAt       *time.Time
	MaxPerUser              int
}

type PendingDelete struct {
	ID, UserID int64
	ImagePath  string
}

type CommitRequest struct {
	CaptureID    int64
	WordIDs      []int64
	DeckID       *int64
	OperationKey string
}

type Filter struct {
	Category, Query string
	Page, Limit     int
}

type Repository interface {
	SpendCaptureQuota(context.Context, int64, time.Time, int) error
	CountUserCaptures(context.Context, int64) (int64, error)
	Usage(context.Context, int64, time.Time) (int, error)
	Get(context.Context, int64, int64) (d.Capture, error)
	List(context.Context, int64, Filter) ([]d.Summary, int64, error)
	Anchors(context.Context, int64, int64) ([]d.Anchor, error)
	Save(context.Context, int64, Change) (d.Capture, error)
	Delete(context.Context, int64, int64) (PendingDelete, error)
	EnqueueDelete(context.Context, int64, string) error
	PendingDeletes(context.Context, int64) ([]PendingDelete, error)
	FinishDelete(context.Context, int64, int64) error
	Commit(context.Context, int64, CommitRequest) (d.Commit, error)
}

type Images interface {
	Save(context.Context, int64, io.Reader) (string, []byte, error)
	Read(int64, string) ([]byte, error)
	Delete(int64, string) error
}

type Vision interface {
	Enabled() bool
	Analyze(context.Context, []byte) (d.Analysis, error)
}

type Service struct {
	repo              Repository
	images            Images
	vision            Vision
	limit, maxPerUser int
	location          *time.Location
}

func New(repo Repository, images Images, vision Vision, limit, maxPerUser int, location *time.Location) *Service {
	return &Service{repo, images, vision, limit, maxPerUser, location}
}

func (s *Service) day() time.Time {
	y, m, day := time.Now().In(s.location).Date()
	return time.Date(y, m, day, 0, 0, 0, 0, time.UTC)
}

func (s *Service) Capabilities(ctx context.Context, u int64) (bool, int, int, error) {
	if !s.vision.Enabled() || s.limit == 0 {
		return false, s.limit, 0, nil
	}
	used, err := s.repo.Usage(ctx, u, s.day())
	return true, s.limit, max(0, s.limit-used), err
}

func tokens(text string) []d.Token { return d.Extract(norm.NFC.String(text)) }

func (s *Service) analyze(ctx context.Context, u int64, b []byte, c *Change) (d.Capture, error) {
	if !s.vision.Enabled() || s.limit == 0 {
		return d.Capture{}, d.ErrUnavailable
	}
	if err := s.repo.SpendCaptureQuota(ctx, u, s.day(), s.limit); err != nil {
		return d.Capture{}, err
	}
	start := time.Now()
	a, err := s.vision.Analyze(ctx, b)
	duration := time.Since(start)
	outcome := "unavailable"
	id := c.ID
	defer func() {
		slog.DebugContext(ctx, "vision analysis finished", "capture_id", id, "image_bytes", len(b), "duration_ms", duration.Milliseconds(), "lemma_count", len(a.Lemmas), "outcome", outcome)
	}()
	if err != nil || !d.Category(a.Category) || !d.Valid(a.Text, 4000) || !d.Valid(a.Context, 1000) || len(a.Lemmas) > 500 {
		return d.Capture{}, d.ErrUnavailable
	}
	c.Category = &a.Category
	c.Text = &a.Text
	c.Context = &a.Context
	for _, t := range a.Lemmas {
		t.Lemma = strings.ToLower(norm.NFC.String(strings.ReplaceAll(strings.TrimSpace(t.Lemma), "’", "'")))
		if t.Lemma == "" || !d.Valid(t.Lemma, 100) || !d.Valid(t.Surface, 100) || !d.Valid(t.Sentence, 500) {
			return d.Capture{}, d.ErrUnavailable
		}
		c.Tokens = append(c.Tokens, t)
	}
	c.Tokens = append(c.Tokens, tokens(a.Text)...)
	result, err := s.repo.Save(ctx, u, *c)
	outcome = "save_failed"
	if err == nil {
		id = result.ID
		outcome = "ok"
	}
	return result, err
}

func (s *Service) Create(ctx context.Context, u int64, r io.Reader, text, category string, enhance bool) (d.Capture, error) {
	if category == "" {
		category = "other"
	}
	if !d.Category(category) || !d.Valid(text, 4000) {
		return d.Capture{}, d.ErrInvalid
	}
	count, err := s.repo.CountUserCaptures(ctx, u)
	if err != nil {
		return d.Capture{}, err
	}
	if count >= int64(s.maxPerUser) {
		return d.Capture{}, d.ErrStorageFull
	}
	path, b, err := s.images.Save(ctx, u, r)
	if err != nil {
		return d.Capture{}, err
	}
	c := Change{MaxPerUser: s.maxPerUser, Path: path, Text: &text, Category: &category}
	var result d.Capture
	if enhance {
		result, err = s.analyze(ctx, u, b, &c)
	} else {
		c.Tokens = tokens(text)
		result, err = s.repo.Save(ctx, u, c)
	}
	if err != nil {
		if cleanup := s.images.Delete(u, path); cleanup != nil {
			cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			if s.repo.EnqueueDelete(cleanupCtx, u, path) != nil {
				slog.WarnContext(ctx, "capture file cleanup could not be queued")
			}
		}
	}
	if err == nil {
		slog.DebugContext(ctx, "capture created", "capture_id", result.ID, "category", result.Category, "enhance", enhance,
			"image_bytes", len(b), "token_count", len(c.Tokens), "word_count", len(result.Words))
	}
	return result, err
}

func (s *Service) Patch(ctx context.Context, u, id int64, text, category *string) (d.Capture, error) {
	if text == nil && category == nil || category != nil && !d.Category(*category) || text != nil && !d.Valid(*text, 4000) {
		return d.Capture{}, d.ErrInvalid
	}
	c := Change{ID: id, Text: text, Category: category}
	if text != nil {
		c.Tokens = tokens(*text)
	}
	return s.repo.Save(ctx, u, c)
}

func (s *Service) Get(ctx context.Context, u, id int64) (d.Capture, error) {
	return s.repo.Get(ctx, u, id)
}

func (s *Service) Image(ctx context.Context, u, id int64) ([]byte, error) {
	c, err := s.Get(ctx, u, id)
	if err != nil {
		return nil, err
	}
	return s.images.Read(u, c.Path)
}

func (s *Service) Enhance(ctx context.Context, u, id int64) (d.Capture, error) {
	capture, err := s.Get(ctx, u, id)
	if err != nil {
		return d.Capture{}, err
	}
	b, err := s.images.Read(u, capture.Path)
	if err != nil {
		return d.Capture{}, err
	}
	return s.analyze(ctx, u, b, &Change{ID: id, ExpectedUpdatedAt: &capture.UpdatedAt})
}

func (s *Service) Delete(ctx context.Context, u, id int64) error {
	item, err := s.repo.Delete(ctx, u, id)
	if err != nil {
		return err
	}
	return s.finishDelete(ctx, item)
}

func (s *Service) finishDelete(ctx context.Context, item PendingDelete) error {
	if err := s.images.Delete(item.UserID, item.ImagePath); err != nil {
		return err
	}
	return s.repo.FinishDelete(ctx, item.UserID, item.ID)
}

func (s *Service) DrainPendingDeletes(ctx context.Context) error {
	drained := 0
	defer func() { slog.DebugContext(ctx, "capture delete cleanup finished", "drained_count", drained) }()
	var after int64
	var first error
	for {
		rows, err := s.repo.PendingDeletes(ctx, after)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return first
		}
		for _, item := range rows {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := s.finishDelete(ctx, item); err == nil {
				drained++
			} else if first == nil {
				first = err
			}
			after = item.ID
		}
	}
}

func (s *Service) List(ctx context.Context, u int64, f Filter) ([]d.Summary, int64, error) {
	if f.Category != "" && !d.Category(f.Category) || !d.Valid(f.Query, 200) || f.Page < 1 || f.Page > 1000000 || f.Limit < 1 || f.Limit > 100 {
		return nil, 0, d.ErrInvalid
	}
	return s.repo.List(ctx, u, f)
}

func (s *Service) Anchors(ctx context.Context, u, id int64) ([]d.Anchor, error) {
	return s.repo.Anchors(ctx, u, id)
}

func (s *Service) Commit(ctx context.Context, u int64, req CommitRequest) (d.Commit, error) {
	if len(req.WordIDs) < 1 || len(req.WordIDs) > 100 || req.DeckID != nil && *req.DeckID <= 0 {
		return d.Commit{}, d.ErrInvalid
	}
	req.WordIDs = slices.Clone(req.WordIDs)
	slices.Sort(req.WordIDs)
	if req.WordIDs[0] <= 0 || len(slices.Compact(req.WordIDs)) != len(req.WordIDs) {
		return d.Commit{}, d.ErrInvalid
	}
	result, err := s.repo.Commit(ctx, u, req)
	if err == nil {
		slog.DebugContext(ctx, "capture committed", "capture_id", req.CaptureID, "requested_words", len(req.WordIDs), "deck_id", result.DeckID, "added_count", result.Added, "content_version", result.Version)
	}
	return result, err
}
