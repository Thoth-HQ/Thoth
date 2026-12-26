package infrapersistencecapture

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"sync/atomic"
	"testing"
	"time"

	a "thoth/backend/internal/application/capture"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/database"
)

type countingVision struct {
	calls   atomic.Int32
	analyze func() (d.Analysis, error)
}

func (*countingVision) Enabled() bool { return true }
func (v *countingVision) Analyze(context.Context, []byte) (d.Analysis, error) {
	v.calls.Add(1)
	if v.analyze != nil {
		return v.analyze()
	}
	return d.Analysis{Category: "other", Text: "fiets"}, nil
}

func newTestUser(t *testing.T) (*Repository, int64) {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	ctx := t.Context()
	pool, err := infradatabase.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	var u int64
	if err = pool.QueryRow(ctx, "INSERT INTO users(email,password_hash) VALUES ($1,'') RETURNING id", rand.Text()+"@example.invalid").Scan(&u); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.WithoutCancel(ctx), "DELETE FROM users WHERE id=$1", u); err != nil {
			t.Error(err)
		}
	})
	return New(pool), u
}

func TestConcurrentQuota(t *testing.T) {
	repo, u := newTestUser(t)
	ctx := t.Context()
	vision := &countingVision{}
	service := a.New(repo, func(context.Context, io.Reader) ([]byte, error) { return []byte("jpeg"), nil }, vision, 1, time.UTC)
	started, release := make(chan struct{}, 2), make(chan struct{})
	vision.analyze = func() (d.Analysis, error) {
		started <- struct{}{}
		<-release
		return d.Analysis{Category: "other", Text: "fiets"}, nil
	}
	ch := make(chan error, 2)
	go func() { _, err := service.Enhance(ctx, u, nil); ch <- err }()
	select {
	case <-started:
	case err := <-ch:
		t.Fatal("first request failed before Vision", err)
	}
	go func() { _, err := service.Enhance(ctx, u, nil); ch <- err }()
	select {
	case <-started:
		close(release)
		t.Fatal("second Vision call while the last allowance was reserved")
	case err := <-ch:
		close(release)
		if !errors.Is(err, d.ErrQuota) {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("quota transaction blocked on Vision")
	}
	if err := <-ch; err != nil || vision.calls.Load() != 1 {
		t.Fatal(err, vision.calls.Load())
	}
}

func TestFailedVisionSpendsQuota(t *testing.T) {
	r, u := newTestUser(t)
	vision := &countingVision{analyze: func() (d.Analysis, error) {
		used, err := r.Usage(t.Context(), u, time.Now().UTC())
		if err != nil || used != 1 {
			t.Errorf("usage before Vision: %v %v", used, err)
		}
		return d.Analysis{}, context.DeadlineExceeded
	}}
	svc := a.New(r, func(context.Context, io.Reader) ([]byte, error) { return []byte("jpeg"), nil }, vision, 1, time.UTC)
	for _, want := range []error{d.ErrUnavailable, d.ErrQuota} {
		if _, err := svc.Enhance(t.Context(), u, nil); !errors.Is(err, want) {
			t.Fatal(err)
		}
	}
	if vision.calls.Load() != 1 {
		t.Fatal("retried failed Vision")
	}
}
