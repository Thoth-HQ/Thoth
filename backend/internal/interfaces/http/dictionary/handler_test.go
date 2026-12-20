package interfaceshttpdictionary_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	applicationdictionary "thoth/backend/internal/application/dictionary"
	domaindictionary "thoth/backend/internal/domain/dictionary"
	inframetrics "thoth/backend/internal/infra/metrics"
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

func (stubStore) Cached(string) bool { return false }
func (s stubStore) Write(string, []byte) error {
	return s.writeErr
}

type stubTTS struct{}

func (stubTTS) Synthesize(context.Context, string) ([]byte, error) {
	return []byte("audio"), nil
}

func scrapeMetrics(t *testing.T, m *inframetrics.Metrics) string {
	t.Helper()
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	if w.Code != 200 {
		t.Fatalf("metrics status = %d, want 200", w.Code)
	}
	return w.Body.String()
}

func TestLookupAudioMetrics(t *testing.T) {
	t.Run("invalid input does not increment error counter", func(t *testing.T) {
		m := inframetrics.New()
		h := interfaceshttpdictionary.New(applicationdictionary.New(stubRepo{}, stubStore{}, stubTTS{})).WithMetrics(m)
		req := httptest.NewRequest("GET", "/api/dictionary/audio?word=", nil)
		_, err := h.LookupAudio(httptest.NewRecorder(), req, 1)
		if !errors.Is(err, domaindictionary.ErrInvalidInput) {
			t.Fatalf("err = %v, want ErrInvalidInput", err)
		}
		text := scrapeMetrics(t, m)
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="error"} 0`+"\n") {
			t.Fatalf("expected error counter 0, got:\n%s", text)
		}
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="ok"} 0`+"\n") {
			t.Fatalf("expected ok counter 0, got:\n%s", text)
		}
	})

	t.Run("uncached synthesis increments ok counter", func(t *testing.T) {
		m := inframetrics.New()
		h := interfaceshttpdictionary.New(applicationdictionary.New(stubRepo{}, stubStore{}, stubTTS{})).WithMetrics(m)
		req := httptest.NewRequest("GET", "/api/dictionary/audio?word=huis", nil)
		if _, err := h.LookupAudio(httptest.NewRecorder(), req, 1); err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		text := scrapeMetrics(t, m)
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="ok"} 1`+"\n") {
			t.Fatalf("expected ok counter 1, got:\n%s", text)
		}
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="error"} 0`+"\n") {
			t.Fatalf("expected error counter 0, got:\n%s", text)
		}
	})

	t.Run("repo error increments error counter", func(t *testing.T) {
		m := inframetrics.New()
		boom := errors.New("db unavailable")
		h := interfaceshttpdictionary.New(applicationdictionary.New(stubRepo{audioErr: boom}, stubStore{}, stubTTS{})).WithMetrics(m)
		req := httptest.NewRequest("GET", "/api/dictionary/audio?word=huis", nil)
		if _, err := h.LookupAudio(httptest.NewRecorder(), req, 1); !errors.Is(err, boom) {
			t.Fatalf("err = %v, want %v", err, boom)
		}
		text := scrapeMetrics(t, m)
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="error"} 1`+"\n") {
			t.Fatalf("expected error counter 1, got:\n%s", text)
		}
	})

	t.Run("store write error increments error counter", func(t *testing.T) {
		m := inframetrics.New()
		boom := errors.New("disk full")
		h := interfaceshttpdictionary.New(applicationdictionary.New(stubRepo{}, stubStore{writeErr: boom}, stubTTS{})).WithMetrics(m)
		req := httptest.NewRequest("GET", "/api/dictionary/audio?word=huis", nil)
		if _, err := h.LookupAudio(httptest.NewRecorder(), req, 1); !errors.Is(err, boom) {
			t.Fatalf("err = %v, want %v", err, boom)
		}
		text := scrapeMetrics(t, m)
		if !strings.Contains(text, `thoth_tts_syntheses_total{outcome="error"} 1`+"\n") {
			t.Fatalf("expected error counter 1, got:\n%s", text)
		}
	})
}
