package applicationcapture

import (
	"context"
	"errors"
	"io"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"

	d "thoth/backend/internal/domain/capture"
)

type Repository interface {
	SpendCaptureQuota(context.Context, int64, time.Time, int) error
	Usage(context.Context, int64, time.Time) (int, error)
	MatchWords(context.Context, int64, []d.Token) ([]d.Word, error)
}

type Vision interface {
	Enabled() bool
	Analyze(context.Context, []byte) (d.Analysis, error)
}

type Service struct {
	repo     Repository
	sanitize func(context.Context, io.Reader) ([]byte, error)
	vision   Vision
	limit    int
	location *time.Location
}

func New(repo Repository, sanitize func(context.Context, io.Reader) ([]byte, error), vision Vision, limit int, location *time.Location) *Service {
	return &Service{repo, sanitize, vision, limit, location}
}

func (s *Service) day() time.Time {
	y, m, day := time.Now().In(s.location).Date()
	return time.Date(y, m, day, 0, 0, 0, 0, time.UTC)
}

func (s *Service) Capabilities(ctx context.Context, u int64) (bool, int, int, error) {
	if !s.vision.Enabled() || s.limit <= 0 {
		return false, s.limit, 0, nil
	}
	used, err := s.repo.Usage(ctx, u, s.day())
	return true, s.limit, max(0, s.limit-used), err
}

func (s *Service) Match(ctx context.Context, u int64, text string, lemmas []d.Token) ([]d.Word, error) {
	if !d.Valid(text, 4000) || len(lemmas) > 500 {
		return nil, d.ErrInvalid
	}
	tokens := make([]d.Token, 0, len(lemmas))
	for _, t := range lemmas {
		t.Lemma = strings.ToLower(norm.NFC.String(strings.ReplaceAll(strings.TrimSpace(t.Lemma), "’", "'")))
		if t.Lemma == "" || !d.Valid(t.Lemma, 100) || !d.Valid(t.Surface, 100) || !d.Valid(t.Sentence, 500) {
			return nil, d.ErrInvalid
		}
		tokens = append(tokens, t)
	}
	tokens = append(tokens, extract(text)...)
	return s.repo.MatchWords(ctx, u, tokens)
}

type Result struct {
	Category, Text, Context string
	Words                   []d.Word
}

func (s *Service) Enhance(ctx context.Context, u int64, r io.Reader) (Result, error) {
	b, err := s.sanitize(ctx, r)
	if err != nil {
		return Result{}, err
	}
	if !s.vision.Enabled() || s.limit <= 0 {
		return Result{}, d.ErrUnavailable
	}
	if err = s.repo.SpendCaptureQuota(ctx, u, s.day(), s.limit); err != nil {
		return Result{}, err
	}
	a, err := s.vision.Analyze(ctx, b)
	if err != nil || !d.Category(a.Category) || !d.Valid(a.Context, 1000) {
		return Result{}, d.ErrUnavailable
	}
	words, err := s.Match(ctx, u, a.Text, a.Lemmas)
	if errors.Is(err, d.ErrInvalid) {
		return Result{}, d.ErrUnavailable
	}
	return Result{a.Category, a.Text, a.Context, words}, err
}
func extract(text string) []d.Token { return d.Extract(norm.NFC.String(text)) }
