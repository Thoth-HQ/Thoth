package infracapture

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	d "thoth/backend/internal/domain/capture"
)

func TestSanitizeImage(t *testing.T) {
	var buf bytes.Buffer

	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 3, 3)), nil); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := SanitizeImage(ctx, bytes.NewReader(buf.Bytes())); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	raw := append([]byte("\xff\xd8\xff\xe1\x00\x0bExif\x00\x00GPS"), buf.Bytes()[2:]...)
	b, err := SanitizeImage(t.Context(), bytes.NewReader(raw))
	if err != nil || bytes.Contains(b, []byte("GPS")) {
		t.Fatal(err)
	}
	if _, err = jpeg.Decode(bytes.NewReader(b)); err != nil {
		t.Fatal(err)
	}
	buf.Reset()

	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4097, 1))); err != nil {
		t.Fatal(err)
	}
	if _, err = SanitizeImage(t.Context(), &buf); !errors.Is(err, d.ErrInvalid) {
		t.Fatal(err)
	}
	if _, err = SanitizeImage(t.Context(), strings.NewReader(strings.Repeat("a", MaxUpload+1))); !errors.Is(err, d.ErrTooLarge) {
		t.Fatal(err)
	}
}

func TestVision(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer test" || !bytes.Contains(b, []byte("data:image/jpeg;base64,AQI=")) || !bytes.Contains(b, []byte("json_object")) {
			t.Error("request")
		}
		if _, err := io.WriteString(w, `{"choices":[{"message":{"content":"{\"category\":\"menu\",\"extracted_text\":\"eten\",\"context\":\"food\",\"lemmas\":[{\"lemma\":\"eten\",\"surface_form\":\"Eten\"}]}"}}]}`); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	a, err := NewOpenAIVisionClient(server.URL+"/v1/", "test", "model").Analyze(t.Context(), []byte{1, 2})
	if err != nil || a.Text != "eten" || len(a.Lemmas) != 1 || a.Lemmas[0].Surface != "Eten" {
		t.Fatal(a, err)
	}
}

func TestVisionValidation(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/redirect/"):
			http.Redirect(w, r, "/target/chat/completions", http.StatusFound)
		case strings.HasPrefix(r.URL.Path, "/target/"):
			hits++
			if _, err := io.WriteString(w, `{}`); err != nil {
				t.Error(err)
			}
		case strings.HasPrefix(r.URL.Path, "/error/"):
			w.WriteHeader(http.StatusInternalServerError)
		case strings.HasPrefix(r.URL.Path, "/bad/"):
			if _, err := io.WriteString(w, `{"choices":[]}`); err != nil {
				t.Error(err)
			}
		case strings.HasPrefix(r.URL.Path, "/missing/"):
			if _, err := io.WriteString(w, `{"choices":[{"message":{"content":"{\"category\":\"menu\",\"context\":\"x\"}"}}]}`); err != nil {
				t.Error(err)
			}
		case strings.HasPrefix(r.URL.Path, "/category/"):
			if _, err := io.WriteString(w, `{"choices":[{"message":{"content":"{\"category\":\"bad\",\"extracted_text\":\"x\",\"context\":\"x\"}"}}]}`); err != nil {
				t.Error(err)
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	v := NewOpenAIVisionClient(server.URL, "test", "model")
	if v.client.Timeout != 25*time.Second || v.client.CheckRedirect == nil {
		t.Fatal("vision HTTP client must have a timeout and disable redirects")
	}
	for _, path := range []string{"/redirect", "/error", "/bad", "/missing", "/category"} {
		client := NewOpenAIVisionClient(server.URL+path, "test", "model")
		if _, err := client.Analyze(t.Context(), []byte{1}); !errors.Is(err, d.ErrUnavailable) {
			t.Fatal(path, err)
		}
	}
	if hits != 0 {
		t.Fatal("vision redirect was followed")
	}
	for _, key := range []string{"", "   "} {
		off := NewOpenAIVisionClient(server.URL, key, "model")
		if off.Enabled() {
			t.Fatal("empty key enabled vision")
		}
		if _, err := off.Analyze(t.Context(), []byte{1}); !errors.Is(err, d.ErrUnavailable) {
			t.Fatal(err)
		}
	}
}
