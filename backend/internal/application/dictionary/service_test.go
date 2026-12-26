package applicationdictionary

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"thoth/backend/internal/domain/dictionary"
)

type repository struct {
	domaindictionary.Repository
	entry domaindictionary.Entry
	audio string
	err   error
}

func (r repository) LookupToken(_ context.Context, primary, fallback string) (domaindictionary.Entry, error) {
	if primary != fallback+"." || (fallback != "liepen" && fallback != "eten") {
		return domaindictionary.Entry{}, errors.New("incorrect lookup tokens")
	}
	return r.entry, r.err
}

func (r repository) FindWordAudio(_ context.Context, lemma string) (string, error) {
	if r.err != nil {
		return "", r.err
	}
	if lemma == "eten" {
		return r.audio, nil
	}
	return "", domaindictionary.ErrNotFound
}

type audioStore struct {
	files sync.Map
	err   error
}

func (s *audioStore) AudioExists(url string) bool { return url == "/audio/words/eten.mp3" }
func (s *audioStore) Cached(name string) bool {
	_, ok := s.files.Load(name)
	return ok
}

func (s *audioStore) Write(name string, data []byte) error {
	if s.err != nil {
		return s.err
	}
	s.files.Store(name, string(data))
	return nil
}

type speechFunc func(context.Context, string) ([]byte, error)

func (f speechFunc) Synthesize(ctx context.Context, text string) ([]byte, error) { return f(ctx, text) }

func TestLookup(t *testing.T) {
	store := &audioStore{}
	const url = "/audio/words/eten.mp3"
	if err := store.Write("eten.mp3", []byte("cached")); err != nil {
		t.Fatal(err)
	}
	repo := repository{audio: url, entry: domaindictionary.Entry{
		InWords:  true,
		Lemma:    "eten",
		Poses:    []string{"verb"},
		Entries:  []domaindictionary.DictPOSEntry{{Pos: "noun"}},
		AudioURL: url,
	}}
	s := New(repo, store, nil)
	got, err := s.Lookup(t.Context(), " «eten.» ")
	if err != nil || got.Query != "eten." || got.AudioURL != url || !slices.Equal(got.Poses, []string{"verb"}) {
		t.Fatal(got, err)
	}
	audio, err := s.LookupAudio(t.Context(), " eten! ")
	if err != nil || audio != (AudioResult{Lemma: "eten", Available: true, Cached: true, AudioURL: url}) {
		t.Fatal(audio, err)
	}
}

func TestLookupAudioSingleflight(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls atomic.Int32
		speech := speechFunc(func(_ context.Context, text string) ([]byte, error) {
			calls.Add(1)
			if text != "lopen" {
				return nil, errors.New("wrong lemma")
			}
			time.Sleep(time.Second)
			return []byte("audio"), nil
		})
		store := &audioStore{}
		repo := repository{entry: domaindictionary.Entry{Lemma: "lopen", Entries: []domaindictionary.DictPOSEntry{{Pos: "verb"}, {Pos: "noun"}}}}
		s := New(repo, store, speech)
		ctx := t.Context()
		before, err := s.Lookup(ctx, "liepen.")
		if err != nil || before.AudioURL != "" || !slices.Equal(before.Poses, []string{"verb", "noun"}) {
			t.Fatal(before, err)
		}
		want := AudioResult{Lemma: "lopen", AudioURL: "/audio/lookup/lopen.mp3", Available: true}
		var wg sync.WaitGroup
		for range 10 {
			wg.Go(func() {
				got, err := s.LookupAudio(ctx, "lopen")
				if err != nil || got != want {
					t.Errorf("synthesis got %+v, %v", got, err)
				}
			})
		}
		wg.Wait()
		want.Cached = true
		if got, err := s.LookupAudio(ctx, "lopen"); err != nil || got != want {
			t.Fatal(got, err)
		}
		if data, ok := store.files.Load("lopen.mp3"); !ok || data != "audio" || calls.Load() != 1 {
			t.Fatal("unexpected synthesis or cache contents")
		}
		if after, err := s.Lookup(ctx, "liepen."); err != nil || after.AudioURL != want.AudioURL {
			t.Fatal(after, err)
		}
	})
}

func TestLookupFailures(t *testing.T) {
	ctx := t.Context()
	s := New(nil, nil, nil)
	if _, err := s.Lookup(ctx, "?!"); !errors.Is(err, domaindictionary.ErrInvalidInput) {
		t.Fatal(err)
	}
	if _, err := s.LookupAudio(ctx, "../huis"); !errors.Is(err, domaindictionary.ErrInvalidInput) {
		t.Fatal(err)
	}
	failure := errors.New("failed")
	s = New(repository{err: failure}, nil, nil)
	if _, err := s.Lookup(ctx, "liepen."); !errors.Is(err, failure) {
		t.Fatal(err)
	}
	if _, err := s.LookupAudio(ctx, "lopen"); !errors.Is(err, failure) {
		t.Fatal(err)
	}
	for _, tts := range []TTSProvider{nil, speechFunc(func(context.Context, string) ([]byte, error) {
		return nil, fmt.Errorf("offline: %w", domaindictionary.ErrTTSUnavailable)
	})} {
		got, err := New(repository{}, &audioStore{}, tts).LookupAudio(ctx, "lopen")
		if err != nil || got != (AudioResult{Lemma: "lopen"}) {
			t.Fatal(got, err)
		}
	}
	for _, tc := range []struct {
		data                string
		speechErr, writeErr error
	}{
		{"", nil, nil}, {"", failure, nil}, {"audio", nil, failure},
	} {
		store := &audioStore{err: tc.writeErr}
		s := New(repository{}, store, speechFunc(func(context.Context, string) ([]byte, error) { return []byte(tc.data), tc.speechErr }))
		got, err := s.LookupAudio(ctx, "lopen")
		if err == nil || got != (AudioResult{}) || store.Cached("lopen.mp3") {
			t.Error("failed synthesis returned or cached audio")
		}
		if (tc.speechErr != nil || tc.writeErr != nil) && !errors.Is(err, failure) {
			t.Error("lost provider or write error", err)
		}
	}
}

type favoriteRepository struct{ repository }

func (r favoriteRepository) FindUserWordFavorite(_ context.Context, uid, wid int64) (bool, error) {
	return uid == 7 && wid == 3, nil
}

func TestLookupFavoriteIsRequestScoped(t *testing.T) {
	id := int64(3)
	repo := favoriteRepository{repository{entry: domaindictionary.Entry{InWords: true, WordID: &id, AudioURL: "/audio/words/eten.mp3"}}}
	s := New(repo, nil, nil)
	for _, uid := range []int64{7, 8} {
		entry, err := s.LookupForUser(t.Context(), uid, "eten.")
		if err != nil || entry.IsFavorite == nil || *entry.IsFavorite != (uid == 7) {
			t.Fatal(entry, err)
		}
	}
	entry, err := s.Lookup(t.Context(), "eten.")
	if err != nil || entry.IsFavorite != nil {
		t.Fatal(entry, err)
	}
}

func TestLookupAudioCachedSkipsSynthesis(t *testing.T) {
	var calls atomic.Int32
	speech := speechFunc(func(context.Context, string) ([]byte, error) {
		calls.Add(1)
		return []byte("audio"), nil
	})
	store := &audioStore{}
	repo := repository{audio: "/audio/words/eten.mp3"}
	s := New(repo, store, speech)

	// Word audio hits without invoking TTS.
	got, err := s.LookupAudioCached(t.Context(), "eten")
	if err != nil || !got.Available || !got.Cached || got.AudioURL != "/audio/words/eten.mp3" || calls.Load() != 0 {
		t.Fatalf("word audio cached lookup failed: %+v %v calls=%d", got, err, calls.Load())
	}

	// Cache miss skips synthesis and returns unavailable.
	got, err = s.LookupAudioCached(t.Context(), "lopen")
	if err != nil || got.Available || got.AudioURL != "" || calls.Load() != 0 {
		t.Fatalf("cache miss should skip synthesis: %+v %v calls=%d", got, err, calls.Load())
	}

	// Pre-cached lookup audio is served without invoking TTS.
	if err := store.Write("lopen.mp3", []byte("cached")); err != nil {
		t.Fatal(err)
	}
	got, err = s.LookupAudioCached(t.Context(), "lopen")
	if err != nil || !got.Available || !got.Cached || got.AudioURL != "/audio/lookup/lopen.mp3" || calls.Load() != 0 {
		t.Fatalf("pre-cached lookup audio failed: %+v %v calls=%d", got, err, calls.Load())
	}
}

func TestMissingWordAudioFallsThrough(t *testing.T) {
	calls := 0
	svc := New(repository{audio: "/audio/words/missing.mp3"}, &audioStore{}, speechFunc(func(context.Context, string) ([]byte, error) { calls++; return []byte("clip"), nil }))
	if got, err := svc.LookupAudioCached(t.Context(), "eten"); err != nil || got.Available || calls != 0 {
		t.Fatal(got, err)
	}
	if got, err := svc.LookupAudio(t.Context(), "eten"); err != nil || got.AudioURL != "/audio/lookup/eten.mp3" || calls != 1 {
		t.Fatal(got, err)
	}
	if got, err := svc.LookupAudioCached(t.Context(), "eten"); err != nil || !got.Cached || got.AudioURL != "/audio/lookup/eten.mp3" || calls != 1 {
		t.Fatal(got, err)
	}
}
