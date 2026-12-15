package infratts

import (
	"crypto/rand"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/domain/dictionary"
)

func TestAzureProvider(t *testing.T) {
	key := rand.Text()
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
				if tc.status == http.StatusTemporaryRedirect {
					if r.URL.Path != "/" {
						t.Error("followed redirect")
					}
					w.Header().Set("Location", "/redirect")
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			provider := NewAzureProvider(key, "westeurope", tc.voice)
			if provider.client.Timeout != 10*time.Second || provider.endpoint != "https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1" {
				t.Fatal("wrong endpoint or timeout")
			}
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

func TestUnavailable(t *testing.T) {
	if data, err := (NoopProvider{}).Synthesize(t.Context(), "lopen"); err != domaindictionary.ErrTTSUnavailable || data != nil {
		t.Error("unexpected noop result")
	}
	if data, err := NewAzureProvider("  ", "", "").Synthesize(t.Context(), "lopen"); err != domaindictionary.ErrTTSUnavailable || data != nil {
		t.Error("unexpected unconfigured result")
	}
}

func TestLocalAudioStore(t *testing.T) {
	root := t.TempDir()
	store := NewLocalAudioStore(root)
	const filename = "lopen.mp3"
	dir := filepath.Join(root, "lookup")
	path := filepath.Join(dir, filename)
	if store.Cached(filename) {
		t.Fatal("missing file considered cached")
	}
	if err := store.Write(filename, []byte("audio")); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o644 || !store.Cached(filename) {
		t.Fatal("wrong mode or missing cache entry", err)
	}
	if err := store.Write(filename, []byte("replacement")); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "replacement" {
		t.Fatal("wrong content", err)
	}
	if err := os.Symlink(path, filepath.Join(dir, "alias.mp3")); err != nil {
		t.Fatal(err)
	}
	if store.Cached("alias.mp3") {
		t.Fatal("symlink considered cached")
	}
	if err := os.Truncate(path, 0); err != nil || store.Cached(filename) {
		t.Fatal("empty file considered cached", err)
	}
	if err := store.Write("../outside.mp3", []byte("audio")); err == nil || store.Cached("../outside.mp3") {
		t.Fatal("path traversal accepted")
	}
}

func TestWriteAudioCleanup(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "lookup")
	store := NewLocalAudioStore(root)
	if err := os.MkdirAll(filepath.Join(dir, "lopen.mp3"), 0o755); err != nil {
		t.Fatal(err)
	}
	if store.Cached("lopen.mp3") {
		t.Fatal("directory considered cached")
	}
	if err := store.Write("lopen.mp3", []byte("audio")); err == nil {
		t.Fatal("rename over directory succeeded")
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 || !files[0].IsDir() {
		t.Fatalf("temporary files after failed rename: %v %v", files, err)
	}
}
