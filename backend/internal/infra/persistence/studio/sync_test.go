package infrapersistencestudio

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	app "thoth/backend/internal/application/studio"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/infra/studio"
	"thoth/backend/internal/testdb"
)

type fakeFeed struct {
	feeds, articles, captions atomic.Int64
}

func (f *fakeFeed) Feed(_ context.Context, channel string) ([]d.Item, error) {
	if channel != "tech" {
		return nil, nil
	}
	n := f.feeds.Add(1)
	return []d.Item{{Source: "nos_news", Channel: channel, ExternalID: "42", Title: fmt.Sprint(n), URL: "https://nos.nl/l/42", PublishedAt: time.Now()}}, nil
}

func (f *fakeFeed) Media(_ context.Context, raw string) (d.Item, d.Content, error) {
	f.articles.Add(1)
	return d.Item{Source: "nos_news", ExternalID: "42", Title: "Test", URL: raw, PublishedAt: time.Now()}, d.Content{Paragraphs: []d.Paragraph{{Text: "De brug."}}}, nil
}

func (f *fakeFeed) Captions(context.Context, string) ([]d.Cue, error) {
	if f.captions.Add(1) == 1 {
		return nil, errors.New("temporary outage")
	}
	return []d.Cue{{Text: "De brug."}}, nil
}

func TestSyncAndContent(t *testing.T) {
	pool := testdb.Fresh(t)
	repo := New(pool)
	fetch := new(fakeFeed)
	cache := infrastudio.NewCache()
	svc := app.New(repo, fetch, cache, false)
	ctx := t.Context()
	svc.RunSync(ctx, 0)
	svc.RunSync(ctx, 0)
	items, err := repo.List(ctx, 1, d.Filter{Source: "nos_news", Status: "all", Limit: 25})
	if err != nil || len(items) != 1 || items[0].Title != "2" {
		t.Fatal(items, err)
	}
	id := items[0].ID
	var wg sync.WaitGroup
	for i := range 16 {
		wg.Go(func() {
			_, c, err := svc.Content(ctx, int64(i+1), id)
			if err != nil || len(c.Paragraphs) != 1 {
				t.Error(c, err)
			}
		})
	}
	wg.Wait()
	if fetch.articles.Load() != 1 {
		t.Fatal(fetch.articles.Load())
	}
	m, _, err := svc.FetchURL(ctx, 1, items[0].URL)
	if err != nil || m.ID != id {
		t.Fatal(m, err)
	}
	demo := app.New(repo, nil, cache, true)
	if _, _, err = demo.Content(ctx, 2, id); err != nil {
		t.Fatal(err)
	}
	video, err := repo.Save(ctx, d.Item{Source: "nos_mt", ExternalID: "video", YouTubeID: new("video"), PublishedAt: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{0, 1, 1} {
		_, c, err := svc.Content(ctx, 1, video)
		if err != nil || len(c.Cues) != n {
			t.Fatal(c, err)
		}
	}
	if fetch.captions.Load() != 2 {
		t.Fatal(fetch.captions.Load())
	}
	worker, cancel := context.WithCancel(ctx)
	defer cancel()
	wg.Go(func() { svc.RunSync(worker, 6*time.Hour) })
	cancel()
	wg.Wait()
}
