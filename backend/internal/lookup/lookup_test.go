package lookup

import (
	"context"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/joho/godotenv"
	"thoth/backend/internal/db"
)

func testService(t *testing.T, tts TTSProvider) *Service {
	t.Helper()
	_ = godotenv.Load("../../.env")
	_ = godotenv.Load("../../../.env")
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := db.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return New(pool, t.TempDir(), tts)
}

func TestLookup(t *testing.T) {
	s := testService(t, nil)
	for _, tc := range []struct {
		token, lemma, pos string
		curated           bool
	}{
		{"liepen,", "lopen", "verb noun", false},
		{"liepen", "lopen", "verb noun", false},
		{"huizen", "huis", "noun verb", false},
		{"kinderen", "kind", "noun", false},
		{"opgebeld", "opbellen", "verb", true},
		{"opgebeld?", "opbellen", "verb", true},
		{"gewerkt", "werken", "verb noun", false},
		{"huis", "huis", "noun verb", false},
		{"fiets", "fiets", "noun verb", true},
		{"eten", "eten", "verb noun", true},
		{"wagen", "wagen", "noun verb", true},
		{"  «LIEPEN!» ", "lopen", "verb noun", false},
	} {
		t.Run(tc.token, func(t *testing.T) {
			r, err := s.Lookup(t.Context(), tc.token)
			if err != nil {
				t.Fatal(err)
			}
			var poses []string
			for _, entry := range r.Entries {
				poses = append(poses, entry.Pos)
				if len(entry.Senses) == 0 {
					t.Errorf("missing gloss for %s", entry.Pos)
				}
			}
			if r.Lemma != tc.lemma || r.InWords != tc.curated || strings.Join(poses, " ") != tc.pos {
				t.Fatalf("unexpected result %+v", r)
			}
			if tc.curated {
				if r.WordID == nil || len(r.Senses) == 0 || r.Senses[0].NL == "" || r.Senses[0].EN == "" || r.AudioURL != "/audio/words/"+tc.lemma+".mp3" {
					t.Errorf("missing curated content %+v", r)
				}
			} else if r.AudioURL != "" || r.WordID != nil || !slices.Equal(r.Poses, poses) {
				t.Errorf("unexpected fallback %+v", r)
			}
			if tc.token == "huizen" && !slices.Equal(r.Alternatives, []string{"huizen", "Huizen"}) {
				t.Errorf("alternatives %v", r.Alternatives)
			}
			if r.Lemma == "lopen" && len(r.Alternatives) != 0 {
				t.Errorf("stub alternatives %v", r.Alternatives)
			}
		})
	}
	if _, err := s.Lookup(t.Context(), "zzthothonbekendzz"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestLookupPunctuation(t *testing.T) {
	s := testService(t, nil)
	for token, want := range map[string]string{
		"'t": "'t", "’t": "'t", "'s": "'s", "o.a.": "o.a.", "a.u.b.": "a.u.b.",
		"liepen.": "lopen", "'lopen'": "lopen",
	} {
		got, err := s.Lookup(t.Context(), token)
		if err != nil || got.Lemma != want {
			t.Errorf("%q: got %+v, %v, want %q", token, got, err, want)
		}
	}
}

func TestInput(t *testing.T) {
	s := New(nil, t.TempDir(), nil)
	for _, raw := range []string{"../etc/passwd", "a/b", "/huis", "huis\\", "..huis", "a\nb", "\twoord", "", "?!", strings.Repeat("é", 101)} {
		if _, err := s.LookupAudio(t.Context(), raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("%q: %v", raw, err)
		}
	}
	for _, raw := range []string{" ", "...", "?!", "\xff", "a\x00b", strings.Repeat("é", 101)} {
		if _, err := s.Lookup(t.Context(), raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("%q: %v", raw, err)
		}
	}
	token, err := normalizeLemma(" «cafe\u0301-auto’s!» ")
	if err != nil || token != "café-auto's" || audioFilename("café") != "850f7dc43910ff890f88.mp3" {
		t.Fatal(token, err)
	}
}

func TestNoop(t *testing.T) {
	s := testService(t, nil)
	r, err := s.LookupAudio(t.Context(), "lopen")
	if err != nil || r != (AudioResult{Lemma: "lopen"}) {
		t.Fatal(r, err)
	}
}

type MockTTSProvider struct {
	calls atomic.Int32
	data  []byte
}

func (m *MockTTSProvider) Synthesize(_ context.Context, text string) ([]byte, error) {
	m.calls.Add(1)
	if text != "lopen" {
		return nil, errors.New("unexpected lemma")
	}
	time.Sleep(50 * time.Millisecond)
	return m.data, nil
}

func TestLookupAudio(t *testing.T) {
	mock := &MockTTSProvider{data: []byte("audio")}
	s := testService(t, mock)
	ctx := t.Context()
	r, err := s.LookupAudio(ctx, "eten")
	if err != nil || !r.Available || !r.Cached || r.AudioURL != "/audio/words/eten.mp3" || mock.calls.Load() != 0 {
		t.Fatal(r, err)
	}
	const url = "/audio/lookup/lopen.mp3"
	start := make(chan struct{})
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			<-start
			got, err := s.LookupAudio(ctx, "lopen")
			if err != nil || got.AudioURL != url || !got.Available {
				t.Errorf("audio %+v %v", got, err)
			}
		})
	}
	close(start)
	wg.Wait()
	path := filepath.Join(s.audioDir, "lookup", "lopen.mp3")
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "audio" || mock.calls.Load() != 1 {
		t.Fatalf("calls=%d audio=%q err=%v", mock.calls.Load(), data, err)
	}
	r, err = s.LookupAudio(ctx, "lopen")
	if err != nil || !r.Cached || !r.Available || r.AudioURL != url || mock.calls.Load() != 1 {
		t.Fatal(r, err)
	}
	word, err := s.Lookup(ctx, "liepen")
	if err != nil || word.AudioURL != url {
		t.Fatal(word, err)
	}
	if err := os.Truncate(path, 0); err != nil {
		t.Fatal(err)
	}
	mock.data = nil
	word, err = s.Lookup(ctx, "liepen")
	if err != nil || word.AudioURL != "" {
		t.Fatal(word, err)
	}
	if _, err = s.LookupAudio(ctx, "lopen"); err == nil {
		t.Fatal("empty synthesis accepted")
	}
}

func TestAzureTTSProvider(t *testing.T) {
	const key = "test-only-subscription"
	const input = `A&B <test> "woord" 's`
	for _, tc := range []struct {
		name, voice, body string
		status            int
	}{
		{"default", "", "audio", 200},
		{"custom", `voice"&<`, "audio", 201},
		{"empty", "", "", 200},
		{"rejected", "", key, 403},
		{"redirect", "", key, 307},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.Header.Get("Ocp-Apim-Subscription-Key") != key || r.Header.Get("Content-Type") != "application/ssml+xml" || r.Header.Get("X-Microsoft-OutputFormat") != "audio-24khz-48kbitrate-mono-mp3" || r.UserAgent() != "thoth" {
					t.Error("wrong method or headers")
				}
				var ssml struct {
					XMLName xml.Name `xml:"speak"`
					Version string   `xml:"version,attr"`
					Lang    string   `xml:"lang,attr"`
					Voice   struct {
						Name string `xml:"name,attr"`
						Text string `xml:",chardata"`
					} `xml:"voice"`
				}
				voice := tc.voice
				if voice == "" {
					voice = "nl-NL-ColetteNeural"
				}
				if err := xml.NewDecoder(r.Body).Decode(&ssml); err != nil || ssml.Version != "1.0" || ssml.Lang != "nl-NL" || ssml.Voice.Name != voice || ssml.Voice.Text != input {
					t.Errorf("invalid SSML %+v %v", ssml, err)
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			provider := NewAzureTTSProvider(key, "westeurope", tc.voice)
			provider.endpoint = server.URL
			data, err := provider.Synthesize(t.Context(), input)
			if tc.body == "audio" {
				if err != nil || string(data) != tc.body {
					t.Error("missing audio")
				}
			} else if err == nil || strings.Contains(err.Error(), key) || len(data) != 0 {
				t.Error("invalid error handling")
			}
		})
	}
}

func TestWriteAudioCleanup(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "lopen.mp3")
	if err := os.Mkdir(path, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeAudio(path, []byte("audio")); err == nil {
		t.Fatal("rename over directory succeeded")
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 || !files[0].IsDir() {
		t.Fatalf("temporary files after failed rename: %v %v", files, err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := writeAudio(path, []byte("audio")); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o644 {
		t.Fatalf("audio permissions: %v %v", info, err)
	}
}
