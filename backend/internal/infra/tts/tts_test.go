package infratts

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
	"testing/synctest"
	"time"

	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/metrics"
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
				if r.Method != http.MethodPost || r.Header.Get("Ocp-Apim-Subscription-Key") != key || r.Header.Get("Content-Type") != "application/ssml+xml" || r.Header.Get("X-Microsoft-OutputFormat") != "audio-24khz-48kbitrate-mono-mp3" || r.UserAgent() != "thoth" {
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
				if _, err := io.WriteString(w, tc.body); err != nil {
					t.Error(err)
				}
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
	if data, err := (NoopProvider{}).Synthesize(t.Context(), "lopen"); !errors.Is(err, domaindictionary.ErrTTSUnavailable) || data != nil {
		t.Error("unexpected noop result")
	}
	if data, err := NewAzureProvider("  ", "", "").Synthesize(t.Context(), "lopen"); !errors.Is(err, domaindictionary.ErrTTSUnavailable) || data != nil {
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
	if data, err := fs.ReadFile(os.DirFS(dir), filename); err != nil || string(data) != "replacement" {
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
	if err := os.MkdirAll(filepath.Join(dir, "lopen.mp3"), 0o750); err != nil {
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

type speechTransport func(*http.Request) (*http.Response, error)

func (f speechTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(b []byte) (int, error) { return f(b) }

func captureLogs(t *testing.T) (*bytes.Buffer, context.Context, string) {
	t.Helper()
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(infralogging.New(&logs, slog.LevelDebug, "text"))
	t.Cleanup(func() { slog.SetDefault(previous) })
	requestID := rand.Text()
	return &logs, infralogging.WithRequestID(infralogging.WithUserID(t.Context(), 42), requestID), requestID
}

func scrapeMetrics(t *testing.T, m *inframetrics.Metrics) string {
	t.Helper()
	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	return w.Body.String()
}

func checkCorrelation(t *testing.T, logs, metrics, requestID string, private ...string) {
	t.Helper()
	if !strings.Contains(logs, "request_id="+requestID) || !strings.Contains(logs, "user_id=42") {
		t.Error("upstream log missing request correlation")
	}
	for _, label := range []string{"user_id=", "request_id=", requestID} {
		if strings.Contains(metrics, label) {
			t.Error("request identity exposed in metrics")
		}
	}
	for _, secret := range private {
		if strings.Contains(logs+metrics, secret) {
			t.Fatal("private speech data exposed")
		}
	}
}

func TestAzureAttemptMetrics(t *testing.T) {
	key, input, response := rand.Text(), rand.Text(), rand.Text()
	for _, tc := range []struct {
		name, outcome string
		status        int
		body          string
		err           error
	}{
		{"ok", "ok", 200, response, nil},
		{"limit", "ok", 200, strings.Repeat("x", maxAudioBytes), nil},
		{"rejected", "http_error", 403, response, nil},
		{"empty", "invalid_response", 200, "", nil},
		{"oversized", "invalid_response", 200, strings.Repeat("x", maxAudioBytes+1), nil},
		{"read", "invalid_response", 200, "", io.ErrUnexpectedEOF},
		{"read timeout", "timeout", 200, "", context.DeadlineExceeded},
		{"read network timeout", "timeout", 200, "", os.ErrDeadlineExceeded},
		{"read canceled", "canceled", 200, "", context.Canceled},
		{"timeout", "timeout", 0, "", context.DeadlineExceeded},
		{"canceled", "canceled", 0, "", context.Canceled},
		{"network", "network", 0, "", errors.New(response)},
		{"disabled", "", 0, "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs, ctx, requestID := captureLogs(t)
			m := inframetrics.New()
			p := NewAzureProvider(key, "westeurope", "").WithMetrics(m)
			if tc.name == "disabled" {
				p.key = " "
			}
			p.client.Transport = speechTransport(func(req *http.Request) (*http.Response, error) {
				if tc.status == 0 {
					if tc.err == nil {
						t.Fatal("unexpected attempt")
					}
					return nil, tc.err
				}
				var body io.Reader = strings.NewReader(tc.body)
				if tc.err != nil {
					body = io.MultiReader(strings.NewReader(response), iotest.ErrReader(tc.err))
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(body)}, nil
			})
			data, err := p.Synthesize(ctx, input)
			if (err == nil) != (tc.outcome == "ok") || (err == nil && string(data) != tc.body) {
				t.Fatal("wrong synthesis result")
			}
			if tc.name == "oversized" && err.Error() != "speech response too large" {
				t.Error("missing size limit error")
			}
			metrics := scrapeMetrics(t, m)
			ok, failed, attempts := 0, 0, 1
			switch tc.outcome {
			case "":
				attempts = 0
				if logs.Len() != 0 {
					t.Error("disabled provider logged attempt")
				}
			case "ok":
				ok = 1
				if !strings.Contains(logs.String(), `level=DEBUG msg="azure tts response"`) {
					t.Error("missing success log")
				}
			default:
				failed = 1
				if !strings.Contains(logs.String(), `level=WARN msg="upstream request failed" provider=azure_tts`) || !strings.Contains(logs.String(), "outcome="+tc.outcome+" ") {
					t.Error("missing failure warning")
				}
			}
			if attempts == 1 {
				checkCorrelation(t, logs.String(), metrics, requestID, key, input, response, p.endpoint)
			} else if strings.Contains(logs.String()+metrics, key) || strings.Contains(logs.String()+metrics, input) {
				t.Fatal("private speech data exposed")
			}
			if attempts == 1 && !strings.Contains(metrics, `thoth_upstream_requests_total{outcome="`+tc.outcome+`",provider="azure_tts"} 1`+"\n") {
				t.Error("wrong upstream outcome")
			}
			for _, line := range []string{
				fmt.Sprintf(`thoth_upstream_duration_seconds_count{provider="azure_tts"} %d`, attempts),
				fmt.Sprintf(`thoth_tts_syntheses_total{outcome="ok"} %d`, ok),
				fmt.Sprintf(`thoth_tts_syntheses_total{outcome="error"} %d`, failed),
			} {
				if !strings.Contains(metrics, line+"\n") {
					t.Errorf("missing %s", line)
				}
			}
		})
	}
}

func TestAzureBodyCanceled(t *testing.T) {
	logs, ctx, requestID := captureLogs(t)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	key, input := rand.Text(), rand.Text()
	m := inframetrics.New()
	p := NewAzureProvider(key, "westeurope", "").WithMetrics(m)
	p.client.Transport = speechTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(readerFunc(func([]byte) (int, error) {
			cancel()
			return 0, context.Canceled
		}))}, nil
	})
	if _, err := p.Synthesize(ctx, input); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	metrics := scrapeMetrics(t, m)
	if !strings.Contains(logs.String(), `level=WARN msg="upstream request failed" provider=azure_tts`) || !strings.Contains(logs.String(), "outcome=canceled status=200 ") {
		t.Error("missing canceled warning")
	}
	if !strings.Contains(metrics, `thoth_upstream_requests_total{outcome="canceled",provider="azure_tts"} 1`+"\n") {
		t.Error("wrong upstream outcome")
	}
	checkCorrelation(t, logs.String(), metrics, requestID, key, input, p.endpoint)
}

func TestAzureSlowRequest(t *testing.T) {
	for _, tc := range []struct {
		name  string
		delay time.Duration
		slow  bool
	}{
		{"below threshold", 2*time.Second - time.Millisecond, false},
		{"at threshold", 2 * time.Second, true},
		{"above threshold", 7 * time.Second, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				logs, ctx, requestID := captureLogs(t)
				key, input, audio := rand.Text(), rand.Text(), rand.Text()
				m := inframetrics.New()
				p := NewAzureProvider(key, "westeurope", "").WithMetrics(m)
				p.client.Transport = speechTransport(func(*http.Request) (*http.Response, error) {
					time.Sleep(tc.delay)
					return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(audio))}, nil
				})
				if data, err := p.Synthesize(ctx, input); err != nil || string(data) != audio {
					t.Fatal("wrong synthesis result")
				}
				out, metrics := logs.String(), scrapeMetrics(t, m)
				duration := fmt.Sprintf("duration_ms=%d ", tc.delay.Milliseconds())
				slow := strings.Contains(out, `level=WARN msg="upstream request slow" provider=azure_tts`)
				debug := strings.Contains(out, `level=DEBUG msg="azure tts response"`)
				if slow != tc.slow || debug == tc.slow || !strings.Contains(out, duration) {
					t.Errorf("wrong slow request log: slow=%v debug=%v", slow, debug)
				}
				for _, line := range []string{
					`thoth_upstream_requests_total{outcome="ok",provider="azure_tts"} 1`,
					`thoth_tts_syntheses_total{outcome="ok"} 1`,
					fmt.Sprintf(`thoth_upstream_duration_seconds_sum{provider="azure_tts"} %g`, tc.delay.Seconds()),
				} {
					if !strings.Contains(metrics, line+"\n") {
						t.Errorf("missing %s", line)
					}
				}
				checkCorrelation(t, out, metrics, requestID, key, input, audio, p.endpoint)
			})
		})
	}
}

func TestWordAudioExists(t *testing.T) {
	root := t.TempDir()
	store := NewLocalAudioStore(root)
	if err := os.Mkdir(filepath.Join(root, "words"), 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "words", "café.mp3"), []byte("file"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "empty"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if !store.AudioExists("/audio/words/caf%C3%A9.mp3") {
		t.Fatal("missing word")
	}
	for _, path := range []string{"words/café.mp3", "/audio/empty", "/audio/words", "/audio/words/absent.mp3", "/audio/../words/café.mp3", "/audio/words/%2e%2e/words/café.mp3"} {
		if store.AudioExists(path) {
			t.Fatal(path)
		}
	}
}
