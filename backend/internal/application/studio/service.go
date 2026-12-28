package applicationstudio

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sync/singleflight"

	"thoth/backend/internal/domain/account"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
)

type Fetcher interface {
	Media(context.Context, string) (d.Item, d.Content, error)
	Captions(context.Context, string) ([]d.Cue, error)
	Feed(context.Context, string) ([]d.Item, error)
}

type ContentCache interface {
	Get(string) (d.Content, bool)
	Put(string, d.Content)
}

type Service struct {
	repo  d.Repository
	fetch Fetcher
	cache ContentCache
	demo  bool
	group singleflight.Group
}

func New(repo d.Repository, fetch Fetcher, cache ContentCache, demo bool) *Service {
	return &Service{repo: repo, fetch: fetch, cache: cache, demo: demo}
}

func (s *Service) List(ctx context.Context, uid int64, f d.Filter) ([]d.Item, error) {
	return s.repo.List(ctx, uid, f)
}

func (s *Service) Highlights(ctx context.Context, uid int64) ([]d.Highlight, error) {
	return s.repo.Highlights(ctx, uid)
}

func (s *Service) SetProgress(ctx context.Context, uid, id int64, p d.Progress) (time.Time, error) {
	if s.demo {
		return time.Time{}, domainaccount.ErrDemoForbidden
	}
	if !d.ValidStatus(p.Status) || p.ProgressSec < 0 || p.ScrollRatio < 0 || p.ScrollRatio > 1 || math.IsNaN(float64(p.ScrollRatio)) {
		return time.Time{}, domainstudy.ErrInvalidInput
	}
	return s.repo.SetProgress(ctx, uid, id, p)
}

func (s *Service) Promote(ctx context.Context, uid int64, in d.Promotion) (d.Result, error) {
	if s.demo {
		return d.Result{}, domainaccount.ErrDemoForbidden
	}
	in.Lemma = strings.TrimSpace(in.Lemma)
	if in.Lemma == "" || strings.ContainsRune(in.Lemma, 0) || utf8.RuneCountInString(in.Lemma) > 100 || in.DeckID != nil && *in.DeckID <= 0 {
		return d.Result{}, domainstudy.ErrInvalidInput
	}
	if in.Sentence != nil {
		normalized, err := domainstudy.NormalizeFavoriteExample(*in.Sentence)
		if err != nil {
			return d.Result{}, err
		}
		in.Sentence = &normalized
	}
	return s.repo.Promote(ctx, uid, in)
}

func key(m d.Item) string { return fmt.Sprintf("%s:%d", m.Source, m.ID) }
func (s *Service) Content(ctx context.Context, uid, id int64) (d.Item, d.Content, error) {
	m, err := s.repo.Get(ctx, uid, id)
	if err != nil {
		return m, d.Content{}, err
	}
	k := key(m)
	if c, ok := s.cache.Get(k); ok {
		return m, c, nil
	}
	if s.demo {
		return m, d.Content{}, domainaccount.ErrDemoForbidden
	}
	// Share only the public body. Progress belongs to this request.
	v, err, _ := s.group.Do(k, func() (any, error) {
		if c, ok := s.cache.Get(k); ok {
			return c, nil
		}
		var c d.Content
		if m.Source == "nos_mt" {
			if m.YouTubeID != nil {
				c.Cues, _ = s.fetch.Captions(ctx, *m.YouTubeID)
			}
			if len(c.Cues) == 0 {
				return d.Content{}, nil
			}
		} else {
			_, article, err := s.fetch.Media(ctx, m.URL)
			if err != nil {
				return nil, err
			}
			c = article
		}
		s.cache.Put(k, c)
		return c, nil
	})
	if err != nil {
		return m, d.Content{}, err
	}
	return m, v.(d.Content), nil
}

func (s *Service) FetchURL(ctx context.Context, uid int64, raw string) (d.Item, d.Content, error) {
	if s.demo {
		return d.Item{}, d.Content{}, domainaccount.ErrDemoForbidden
	}
	type fetched struct {
		id   int64
		body d.Content
	}
	v, err, _ := s.group.Do("url:"+raw, func() (any, error) {
		m, c, err := s.fetch.Media(ctx, raw)
		if err != nil {
			return nil, err
		}
		m.ID, err = s.repo.Save(ctx, m)
		if err != nil {
			return nil, err
		}
		if m.Source != "nos_mt" || len(c.Cues) > 0 {
			s.cache.Put(key(m), c)
		}
		return fetched{m.ID, c}, nil
	})
	if err != nil {
		return d.Item{}, d.Content{}, err
	}
	f := v.(fetched)
	m, err := s.repo.Get(ctx, uid, f.id)
	return m, f.body, err
}

func (s *Service) RunSync(ctx context.Context, interval time.Duration) {
	for ctx.Err() == nil {
		for _, channel := range []string{
			"binnenland", "buitenland", "politiek", "economie", "tech",
			"nos_mt", "jeugdjournaal", "bart_de_pau", "dutchies_to_be",
		} {
			if ctx.Err() != nil {
				return
			}
			items, err := s.fetch.Feed(ctx, channel)
			if err != nil {
				if ctx.Err() == nil {
					slog.WarnContext(ctx, "Studio feed unavailable", "channel", channel, "err", err)
				}
				continue
			}
			for _, m := range items {
				if ctx.Err() != nil {
					return
				}
				if _, err := s.repo.Save(ctx, m); err != nil {
					slog.WarnContext(ctx, "Studio catalog update failed", "channel", channel, "err", err)
				}
			}
		}
		if interval <= 0 {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}
