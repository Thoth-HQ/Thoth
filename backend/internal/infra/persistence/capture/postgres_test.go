package infrapersistencecapture

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"sync/atomic"
	"testing"
	"time"

	a "thoth/backend/internal/application/capture"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/persistence/study"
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

type fakeImages struct {
	deleteErr error
	owner     int64
}

func (fakeImages) Read(int64, string) ([]byte, error) { return []byte("image"), nil }
func (fakeImages) Save(context.Context, int64, io.Reader) (string, []byte, error) {
	return "photo.jpg", []byte("image"), nil
}
func (f fakeImages) Delete(userID int64, _ string) error {
	if f.owner != 0 && f.owner != userID {
		return os.ErrPermission
	}
	return f.deleteErr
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
	service := a.New(repo, fakeImages{}, vision, 1, 500, time.UTC)
	c, err := service.Create(ctx, u, nil, "fiets", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Enhance(ctx, u, c.ID+1); !errors.Is(err, d.ErrMissing) {
		t.Fatal(err)
	}
	started, release := make(chan struct{}, 2), make(chan struct{})
	vision.analyze = func() (d.Analysis, error) {
		started <- struct{}{}
		<-release
		return d.Analysis{Category: "other", Text: "fiets"}, nil
	}
	ch := make(chan error, 2)
	go func() { _, err := service.Enhance(ctx, u, c.ID); ch <- err }()
	select {
	case <-started:
	case err := <-ch:
		t.Fatal("first request failed before Vision", err)
	}
	go func() { _, err := service.Enhance(ctx, u, c.ID); ch <- err }()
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

func TestCaptureRepositoryDefaultsAndCommit(t *testing.T) {
	repo, u := newTestUser(t)
	pool, ctx := repo.pool, t.Context()
	var activeDeckID int64
	var err error
	if err = pool.QueryRow(ctx, "SELECT id FROM decks WHERE slug='dutch-general'").Scan(&activeDeckID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO user_deck_settings(user_id,deck_id,is_active) VALUES ($1,$2,true)", u, activeDeckID); err != nil {
		t.Fatal(err)
	}

	category, text := "other", "fiets"
	capture, err := repo.Save(ctx, u, a.Change{MaxPerUser: 500, Category: &category, Text: &text, Tokens: d.Extract(text), Path: "photo.jpg"})
	if err != nil || len(capture.Words) != 1 || capture.Words[0].WordID == nil {
		t.Fatal(capture, err)
	}
	fietsID := *capture.Words[0].WordID
	first, err := repo.Commit(ctx, u, a.CommitRequest{CaptureID: capture.ID, WordIDs: []int64{fietsID}, DeckID: nil})
	if err != nil || first.DeckID <= 0 || first.Name != "Captured" || first.Added != 1 || first.Version != 2 {
		t.Fatal(first, err)
	}
	var slug string
	var active, captureActive bool
	if err = pool.QueryRow(ctx, `SELECT d.slug,
		(SELECT is_active FROM user_deck_settings WHERE user_id=$2 AND deck_id=$3),
		(SELECT is_active FROM user_deck_settings WHERE user_id=$2 AND deck_id=$1)
		FROM decks d WHERE d.id=$1`, first.DeckID, u, activeDeckID).Scan(&slug, &active, &captureActive); err != nil {
		t.Fatal(err)
	}
	if slug != "user-"+fmt.Sprint(u)+"-captured" || !active || captureActive {
		t.Fatal(slug, active, captureActive)
	}
	again, err := repo.Commit(ctx, u, a.CommitRequest{CaptureID: capture.ID, WordIDs: []int64{fietsID}, DeckID: nil})
	if err != nil || again.DeckID != first.DeckID || again.Added != 0 || again.Version != first.Version {
		t.Fatal("non-idempotent commit", again, err)
	}
	var levenID int64
	if err = pool.QueryRow(ctx, "SELECT id FROM words WHERE lemma='leven'").Scan(&levenID); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Commit(ctx, u, a.CommitRequest{CaptureID: capture.ID, WordIDs: []int64{levenID}, DeckID: nil}); !errors.Is(err, d.ErrInvalid) {
		t.Fatal("word outside capture accepted", err)
	}
	if _, err = repo.Commit(ctx, u, a.CommitRequest{CaptureID: capture.ID, WordIDs: []int64{fietsID}, DeckID: &activeDeckID}); !errors.Is(err, d.ErrMissing) {
		t.Fatal("public deck accepted", err)
	}
	if _, err := infrastudy.NewProgress(pool).SetDeckWord(ctx, u, first.DeckID, fietsID, nil); err != nil {
		t.Fatal(err)
	}
	after, err := repo.Get(ctx, u, capture.ID)
	if err != nil || after.Words[0].AddedDeckID != nil {
		t.Fatal(after, err)
	}
}

func TestVisionConflictAndFailedCallsSpendQuota(t *testing.T) {
	repo, u := newTestUser(t)
	ctx := t.Context()
	v := &countingVision{}
	s := a.New(repo, fakeImages{}, v, 3, 1, time.UTC)
	c, err := s.Create(ctx, u, nil, "fiets", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(ctx, u, nil, "", "", true); !errors.Is(err, d.ErrStorageFull) || v.calls.Load() != 0 {
		t.Fatal(err)
	}
	v.analyze = func() (d.Analysis, error) {
		_, err := s.Patch(ctx, u, c.ID, new("edited"), nil)
		return d.Analysis{Category: "other", Text: "stale"}, err
	}
	if _, err = s.Enhance(ctx, u, c.ID); !errors.Is(err, d.ErrConflict) {
		t.Fatal(err)
	}
	got, err := s.Get(ctx, u, c.ID)
	if err != nil || got.Text != "edited" {
		t.Fatal(got, err)
	}
	for _, upstream := range []error{d.ErrUnavailable, nil} {
		v.analyze = func() (d.Analysis, error) { return d.Analysis{}, upstream }
		if _, err = s.Enhance(ctx, u, c.ID); !errors.Is(err, d.ErrUnavailable) {
			t.Fatal(err)
		}
	}
	if _, err = s.Enhance(ctx, u, c.ID); !errors.Is(err, d.ErrQuota) || v.calls.Load() != 3 {
		t.Fatal(err)
	}
}

func TestConcurrentCaptureCapacity(t *testing.T) {
	repo, u := newTestUser(t)
	ctx := t.Context()
	ch := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := repo.Save(ctx, u, a.Change{Category: new("other"), Text: new(""), Path: "image.jpg", MaxPerUser: 1})
			ch <- err
		}()
	}
	x, y := <-ch, <-ch
	if (x != nil || !errors.Is(y, d.ErrStorageFull)) && (!errors.Is(x, d.ErrStorageFull) || y != nil) {
		t.Fatal(x, y)
	}
}

type failingRepository struct{ *Repository }

func (failingRepository) Save(context.Context, int64, a.Change) (d.Capture, error) {
	return d.Capture{}, d.ErrConflict
}

func TestRecoverableDeletes(t *testing.T) {
	repo, u := newTestUser(t)
	ctx := t.Context()
	images := &fakeImages{owner: u, deleteErr: os.ErrPermission}
	v := &countingVision{}
	service := a.New(repo, images, v, 1, 5, time.UTC)
	defer func() {
		if _, err := repo.pool.Exec(ctx, "DELETE FROM capture_pending_deletes WHERE user_id=$1", u); err != nil {
			t.Error(err)
		}
	}()
	c, err := service.Create(ctx, u, nil, "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Delete(ctx, u, c.ID); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
	if _, err = service.Get(ctx, u, c.ID); !errors.Is(err, d.ErrMissing) {
		t.Fatal(err)
	}
	failed := a.New(failingRepository{repo}, images, v, 1, 5, time.UTC)
	if _, err = failed.Create(ctx, u, nil, "", "", true); !errors.Is(err, d.ErrConflict) {
		t.Fatal(err)
	}
	if _, err = service.Create(ctx, u, nil, "", "", true); !errors.Is(err, d.ErrQuota) {
		t.Fatal(err)
	}
	count := func(want int) {
		t.Helper()
		var got int
		if e := repo.pool.QueryRow(ctx, "SELECT count(*) FROM capture_pending_deletes WHERE user_id=$1", u).Scan(&got); e != nil || got != want {
			t.Fatal(got, e)
		}
	}
	count(3)
	images.deleteErr = nil
	if err = service.DrainPendingDeletes(ctx); err != nil {
		t.Fatal(err)
	}
	count(0)
}

func TestCaptureCommitPurgedOnDelete(t *testing.T) {
	repo, u := newTestUser(t)
	ctx := t.Context()
	service := a.New(repo, fakeImages{}, &countingVision{}, 1, 5, time.UTC)
	capture, err := service.Create(ctx, u, nil, "fiets", "other", false)
	if err != nil || len(capture.Words) != 1 || capture.Words[0].WordID == nil {
		t.Fatal(capture, err)
	}
	req := a.CommitRequest{CaptureID: capture.ID, WordIDs: []int64{*capture.Words[0].WordID}, OperationKey: "commit-key"}
	first, err := service.Commit(ctx, u, req)
	if err != nil || first.Added != 1 {
		t.Fatal(first, err)
	}
	again, err := service.Commit(ctx, u, req)
	if err != nil || again.DeckID != first.DeckID || again.Added != first.Added || again.Version != first.Version {
		t.Fatal(again, err)
	}
	var ops int
	if err = repo.pool.QueryRow(ctx, "SELECT count(*) FROM capture_commit_operations WHERE user_id=$1 AND capture_id=$2", u, capture.ID).Scan(&ops); err != nil || ops != 1 {
		t.Fatal(ops, err)
	}
	if err = service.Delete(ctx, u, capture.ID); err != nil {
		t.Fatal(err)
	}
	if err = repo.pool.QueryRow(ctx, "SELECT count(*) FROM capture_commit_operations WHERE user_id=$1 AND capture_id=$2", u, capture.ID).Scan(&ops); err != nil || ops != 0 {
		t.Fatal("commit snapshot survived capture delete:", ops, err)
	}
	if _, err = service.Commit(ctx, u, req); !errors.Is(err, d.ErrMissing) {
		t.Fatal("expected Missing after delete, got:", err)
	}
}
