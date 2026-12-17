package applicationcapture

import (
	"context"
	"io"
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
	Day                     time.Time
	Limit                   int
}

type Filter struct {
	Category, Query string
	Page, Limit     int
}

type Repository interface {
	Usage(context.Context, int64, time.Time) (int, error)
	Get(context.Context, int64, int64) (d.Capture, error)
	List(context.Context, int64, Filter) ([]d.Summary, int64, error)
	Anchors(context.Context, int64, int64) ([]d.Anchor, error)
	Save(context.Context, int64, Change) (d.Capture, error)
	Delete(context.Context, int64, int64) (string, error)
	Commit(context.Context, int64, int64, []int64, *int64) (d.Commit, error)
}

type Images interface {
	Save(int64, io.Reader) (string, []byte, error)
	Read(int64, string) ([]byte, error)
	Delete(int64, string) error
}

type Vision interface {
	Enabled() bool
	Analyze(context.Context, []byte) (d.Analysis, error)
}

type Service struct {
	repo     Repository
	images   Images
	vision   Vision
	limit    int
	location *time.Location
}

func New(repo Repository, images Images, vision Vision, limit int, location *time.Location) *Service {
	return &Service{repo, images, vision, limit, location}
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

func (s *Service) analyze(ctx context.Context, u int64, b []byte, c Change) (d.Capture, error) {
	if !s.vision.Enabled() || s.limit == 0 {
		return d.Capture{}, d.Unavailable
	}
	c.Day = s.day()
	c.Limit = s.limit
	used, err := s.repo.Usage(ctx, u, c.Day)
	if err != nil {
		return d.Capture{}, err
	}
	if used >= s.limit {
		return d.Capture{}, d.Quota
	}
	a, err := s.vision.Analyze(ctx, b)
	if err != nil || !d.Category(a.Category) || !d.Valid(a.Text, 4000) || !d.Valid(a.Context, 1000) || len(a.Lemmas) > 500 {
		return d.Capture{}, d.Unavailable
	}
	c.Category = &a.Category
	c.Text = &a.Text
	c.Context = &a.Context
	for _, t := range a.Lemmas {
		t.Lemma = strings.ToLower(norm.NFC.String(strings.ReplaceAll(strings.TrimSpace(t.Lemma), "’", "'")))
		if t.Lemma == "" || !d.Valid(t.Lemma, 100) || !d.Valid(t.Surface, 100) || !d.Valid(t.Sentence, 500) {
			return d.Capture{}, d.Unavailable
		}
		c.Tokens = append(c.Tokens, t)
	}
	c.Tokens = append(c.Tokens, tokens(a.Text)...)
	return s.repo.Save(ctx, u, c)
}

func (s *Service) Create(ctx context.Context, u int64, r io.Reader, text, category string, enhance bool) (d.Capture, error) {
	if category == "" {
		category = "other"
	}
	if !d.Category(category) || !d.Valid(text, 4000) {
		return d.Capture{}, d.Invalid
	}
	path, b, err := s.images.Save(u, r)
	if err != nil {
		return d.Capture{}, err
	}
	c := Change{Path: path, Text: &text, Category: &category}
	var result d.Capture
	if enhance {
		result, err = s.analyze(ctx, u, b, c)
	} else {
		c.Tokens = tokens(text)
		result, err = s.repo.Save(ctx, u, c)
	}
	if err != nil {
		if cleanup := s.images.Delete(u, path); cleanup != nil {
			return d.Capture{}, cleanup
		}
	}
	return result, err
}

func (s *Service) Patch(ctx context.Context, u, id int64, text, category *string) (d.Capture, error) {
	if text == nil && category == nil || category != nil && !d.Category(*category) || text != nil && !d.Valid(*text, 4000) {
		return d.Capture{}, d.Invalid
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
	b, err := s.Image(ctx, u, id)
	if err != nil {
		return d.Capture{}, err
	}
	return s.analyze(ctx, u, b, Change{ID: id})
}

func (s *Service) Delete(ctx context.Context, u, id int64) error {
	path, err := s.repo.Delete(ctx, u, id)
	if err != nil {
		return err
	}
	return s.images.Delete(u, path)
}

func (s *Service) List(ctx context.Context, u int64, f Filter) ([]d.Summary, int64, error) {
	if f.Category != "" && !d.Category(f.Category) || !d.Valid(f.Query, 200) || f.Page < 1 || f.Page > 1000000 || f.Limit < 1 || f.Limit > 100 {
		return nil, 0, d.Invalid
	}
	return s.repo.List(ctx, u, f)
}

func (s *Service) Anchors(ctx context.Context, u, id int64) ([]d.Anchor, error) {
	return s.repo.Anchors(ctx, u, id)
}

func (s *Service) Commit(ctx context.Context, u, id int64, ids []int64, deck *int64) (d.Commit, error) {
	if len(ids) < 1 || len(ids) > 100 || deck != nil && *deck <= 0 {
		return d.Commit{}, d.Invalid
	}
	seen := map[int64]bool{}
	for _, v := range ids {
		if v <= 0 || seen[v] {
			return d.Commit{}, d.Invalid
		}
		seen[v] = true
	}
	return s.repo.Commit(ctx, u, id, ids, deck)
}
