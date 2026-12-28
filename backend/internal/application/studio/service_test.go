package applicationstudio_test

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"go.uber.org/goleak"

	app "thoth/backend/internal/application/studio"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/infra/studio"
)

func TestMain(m *testing.M) { goleak.VerifyTestMain(m) }

type repository struct{ d.Repository }

func (repository) Get(_ context.Context, uid, id int64) (d.Item, error) {
	return d.Item{ID: id, Source: "nos_news", Progress: d.Progress{ProgressSec: int32(uid % 100)}}, nil
}

type upstream struct {
	app.Fetcher
	requests, feeds atomic.Int32
}

func (u *upstream) Media(context.Context, string) (d.Item, d.Content, error) {
	u.requests.Add(1)
	time.Sleep(time.Second)
	return d.Item{}, d.Content{Paragraphs: []d.Paragraph{{Text: "De brug."}}}, nil
}
func (u *upstream) Feed(context.Context, string) ([]d.Item, error) {
	u.feeds.Add(1)
	return nil, nil
}

func TestSharedMissKeepsCallerProgress(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fetch := new(upstream)
		s := app.New(repository{}, fetch, infrastudio.NewCache(), false)
		var wg sync.WaitGroup
		for uid := range int64(10) {
			wg.Go(func() {
				m, c, err := s.Content(t.Context(), uid, 42)
				if err != nil || len(c.Paragraphs) != 1 || int64(m.Progress.ProgressSec) != uid {
					t.Error(m, c, err)
				}
			})
		}
		wg.Wait()
		if fetch.requests.Load() != 1 {
			t.Fatal(fetch.requests.Load())
		}
	})
}

func TestSyncIntervalAndShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fetch := new(upstream)
		s := app.New(repository{}, fetch, infrastudio.NewCache(), false)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		var wg sync.WaitGroup
		wg.Go(func() { s.RunSync(ctx, 6*time.Hour) })
		synctest.Wait()
		if fetch.feeds.Load() != 9 {
			t.Fatal(fetch.feeds.Load())
		}
		time.Sleep(6 * time.Hour)
		synctest.Wait()
		if fetch.feeds.Load() != 18 {
			t.Fatal(fetch.feeds.Load())
		}
		cancel()
		wg.Wait()
	})
}
