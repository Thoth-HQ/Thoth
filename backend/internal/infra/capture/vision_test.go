package infracapture

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/iotest"
	"testing/synctest"
	"time"

	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/metrics"
)

type visionTransport func(*http.Request) (*http.Response, error)

func (f visionTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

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
			t.Fatal("private vision data exposed")
		}
	}
}

func visionResponse(extracted string) string {
	content := fmt.Sprintf(`{"category":"menu","extracted_text":"%s"}`, extracted)
	return fmt.Sprintf(`{"choices":[{"message":{"content":%q}}]}`, content)
}

func TestVisionAttemptMetrics(t *testing.T) {
	key, image, extracted := rand.Text(), rand.Text(), rand.Text()
	valid := visionResponse(extracted)
	for _, tc := range []struct {
		name, outcome string
		status        int
		body          string
		err           error
	}{
		{"ok", "ok", 200, valid, nil},
		{"rejected", "http_error", 429, extracted, nil},
		{"malformed", "invalid_response", 200, valid + "!", nil},
		{"category", "invalid_response", 200, strings.Replace(valid, "menu", "bad", 1), nil},
		{"oversized", "invalid_response", 200, valid + strings.Repeat(" ", 1<<20), nil},
		{"read", "invalid_response", 200, valid, io.ErrUnexpectedEOF},
		{"read timeout", "timeout", 200, valid, context.DeadlineExceeded},
		{"read network timeout", "timeout", 200, valid, os.ErrDeadlineExceeded},
		{"read canceled", "canceled", 200, valid, context.Canceled},
		{"timeout", "timeout", 0, "", context.DeadlineExceeded},
		{"network timeout", "timeout", 0, "", os.ErrDeadlineExceeded},
		{"canceled", "canceled", 0, "", context.Canceled},
		{"network", "network", 0, "", errors.New(extracted)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs, ctx, requestID := captureLogs(t)
			m := inframetrics.New()
			v := NewOpenAIVisionClient("https://vision.invalid", key, "test-model").WithMetrics(m)
			v.client.Transport = visionTransport(func(req *http.Request) (*http.Response, error) {
				if tc.status == 0 {
					return nil, tc.err
				}
				var body io.Reader = strings.NewReader(tc.body)
				if tc.err != nil {
					body = io.MultiReader(strings.NewReader(tc.body[:len(tc.body)/2]), iotest.ErrReader(tc.err))
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(body)}, nil
			})
			result, err := v.Analyze(ctx, []byte(image))
			if tc.outcome == "ok" {
				if err != nil || result.Text != extracted || !strings.Contains(logs.String(), `level=DEBUG msg="vision api response"`) {
					t.Error("missing analysis or success log")
				}
			} else if !errors.Is(err, d.ErrUnavailable) || !strings.Contains(logs.String(), `level=WARN msg="upstream request failed" provider=vision`) {
				t.Error("missing failure or warning")
			}
			if !strings.Contains(logs.String(), "outcome="+tc.outcome+" ") || !strings.Contains(logs.String(), fmt.Sprintf("status=%d ", tc.status)) {
				t.Error("wrong outcome or status")
			}
			metrics := scrapeMetrics(t, m)
			checkCorrelation(t, logs.String(), metrics, requestID,
				key, image, base64.StdEncoding.EncodeToString([]byte(image)), extracted, v.base)
			for _, line := range []string{
				`thoth_upstream_duration_seconds_count{provider="vision"} 1`,
				`thoth_upstream_requests_total{outcome="` + tc.outcome + `",provider="vision"} 1`,
				`thoth_vision_requests_total{outcome="ok"} 0`,
			} {
				if !strings.Contains(metrics, line+"\n") {
					t.Errorf("missing %s", line)
				}
			}
		})
	}
}

func TestVisionDisabled(t *testing.T) {
	logs, ctx, _ := captureLogs(t)
	m := inframetrics.New()
	v := NewOpenAIVisionClient("https://vision.invalid", " ", "test-model").WithMetrics(m)
	v.client.Transport = visionTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected attempt")
		return nil, nil
	})
	if _, err := v.Analyze(ctx, []byte(rand.Text())); !errors.Is(err, d.ErrUnavailable) {
		t.Fatalf("err = %v, want unavailable", err)
	}
	if logs.Len() != 0 || !strings.Contains(scrapeMetrics(t, m), `thoth_upstream_duration_seconds_count{provider="vision"} 0`+"\n") {
		t.Error("disabled client recorded an attempt")
	}
}

func TestVisionSlowRequest(t *testing.T) {
	for _, tc := range []struct {
		name  string
		delay time.Duration
		slow  bool
	}{
		{"below threshold", 5*time.Second - time.Millisecond, false},
		{"at threshold", 5 * time.Second, true},
		{"above threshold", 12 * time.Second, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				logs, ctx, requestID := captureLogs(t)
				key, image, extracted := rand.Text(), rand.Text(), rand.Text()
				m := inframetrics.New()
				v := NewOpenAIVisionClient("https://vision.invalid", key, "test-model").WithMetrics(m)
				v.client.Transport = visionTransport(func(*http.Request) (*http.Response, error) {
					time.Sleep(tc.delay)
					return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(visionResponse(extracted)))}, nil
				})
				if result, err := v.Analyze(ctx, []byte(image)); err != nil || result.Text != extracted {
					t.Fatal("wrong analysis result")
				}
				out, metrics := logs.String(), scrapeMetrics(t, m)
				duration := fmt.Sprintf("duration_ms=%d ", tc.delay.Milliseconds())
				slow := strings.Contains(out, `level=WARN msg="upstream request slow" provider=vision`)
				debug := strings.Contains(out, `level=DEBUG msg="vision api response"`)
				if slow != tc.slow || debug == tc.slow || !strings.Contains(out, duration) {
					t.Errorf("wrong slow request log: slow=%v debug=%v", slow, debug)
				}
				for _, line := range []string{
					`thoth_upstream_requests_total{outcome="ok",provider="vision"} 1`,
					fmt.Sprintf(`thoth_upstream_duration_seconds_sum{provider="vision"} %g`, tc.delay.Seconds()),
				} {
					if !strings.Contains(metrics, line+"\n") {
						t.Errorf("missing %s", line)
					}
				}
				checkCorrelation(t, out, metrics, requestID,
					key, image, base64.StdEncoding.EncodeToString([]byte(image)), extracted, v.base)
			})
		})
	}
}
