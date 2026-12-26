package interfaceshttpdictionary_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	applicationdictionary "thoth/backend/internal/application/dictionary"
	domaindictionary "thoth/backend/internal/domain/dictionary"
	interfaceshttpdictionary "thoth/backend/internal/interfaces/http/dictionary"
)

type stubRepo struct {
	audioErr error
}

func (stubRepo) SearchDictionary(context.Context, string, string, int) ([]domaindictionary.SearchMatch, error) {
	return nil, nil
}
func (stubRepo) FindUserWordFavorite(context.Context, int64, int64) (bool, error) {
	return false, nil
}
func (stubRepo) LookupToken(context.Context, string, string) (domaindictionary.Entry, error) {
	return domaindictionary.Entry{}, nil
}
func (r stubRepo) FindWordAudio(context.Context, string) (string, error) {
	if r.audioErr != nil {
		return "", r.audioErr
	}
	return "", domaindictionary.ErrNotFound
}

type stubStore struct {
	writeErr error
}

func (stubStore) AudioExists(url string) bool { return url != "" }
func (stubStore) Cached(string) bool          { return false }
func (s stubStore) Write(string, []byte) error {
	return s.writeErr
}

type stubTTS struct{}

func (stubTTS) Synthesize(context.Context, string) ([]byte, error) {
	return []byte("audio"), nil
}

func TestLookupAudio(t *testing.T) {
	dbErr, writeErr := errors.New("db unavailable"), errors.New("disk full")
	for _, tc := range []struct {
		name, word string
		repo       stubRepo
		store      stubStore
		want       error
	}{
		{"invalid input", "", stubRepo{}, stubStore{}, domaindictionary.ErrInvalidInput},
		{"uncached", "huis", stubRepo{}, stubStore{}, nil},
		{"repo error", "huis", stubRepo{audioErr: dbErr}, stubStore{}, dbErr},
		{"store error", "huis", stubRepo{}, stubStore{writeErr: writeErr}, writeErr},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := interfaceshttpdictionary.New(applicationdictionary.New(tc.repo, tc.store, stubTTS{}))
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/tts/lookup?word="+tc.word, nil)
			result, err := h.LookupAudio(httptest.NewRecorder(), req, 1)
			if !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if err == nil {
				audio := result.(interfaceshttpdictionary.AudioResult)
				if !audio.Available || audio.Cached || audio.Lemma != tc.word {
					t.Fatal("unexpected synthesis result")
				}
			}
		})
	}
}
