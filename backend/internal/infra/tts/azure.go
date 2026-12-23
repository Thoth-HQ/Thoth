package infratts

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/infra/metrics"
)

const maxAudioBytes = 2 << 20

type AzureProvider struct {
	metrics              *inframetrics.Metrics
	key, voice, endpoint string
	client               http.Client
}

func NewAzureProvider(key, region, voice string) *AzureProvider {
	if voice == "" {
		voice = "nl-NL-ColetteNeural"
	}
	endpoint := "https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1"
	return &AzureProvider{key: key, voice: voice, endpoint: endpoint, client: http.Client{
		Timeout:       10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (p *AzureProvider) WithMetrics(m *inframetrics.Metrics) *AzureProvider {
	if p != nil {
		p.metrics = m
	}
	return p
}

func (p *AzureProvider) Synthesize(ctx context.Context, text string) ([]byte, error) {
	if strings.TrimSpace(p.key) == "" {
		return nil, domaindictionary.ErrTTSUnavailable
	}
	var body strings.Builder
	body.WriteString(`<speak version="1.0" xml:lang="nl-NL"><voice name="`)

	if err := xml.EscapeText(&body, []byte(p.voice)); err != nil {
		return nil, err
	}
	body.WriteString(`">`)

	if err := xml.EscapeText(&body, []byte(text)); err != nil {
		return nil, err
	}
	body.WriteString("</voice></speak>")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, strings.NewReader(body.String()))
	if err != nil {
		return nil, errors.New("invalid speech endpoint")
	}
	req.Header.Set("Ocp-Apim-Subscription-Key", p.key)
	req.Header.Set("Content-Type", "application/ssml+xml")
	req.Header.Set("X-Microsoft-OutputFormat", "audio-24khz-48kbitrate-mono-mp3")
	req.Header.Set("User-Agent", "thoth")
	var data []byte
	status, outcome := 0, "invalid_response"
	start := time.Now()
	defer func() {
		elapsed := time.Since(start)
		p.metrics.ObserveUpstream("azure_tts", outcome, elapsed)
		if outcome != "ok" {
			p.metrics.IncTTSSynthesis("error")
			slog.WarnContext(ctx, "upstream request failed", "provider", "azure_tts", "voice", p.voice,
				"outcome", outcome, "status", status, "duration_ms", elapsed.Milliseconds())
			return
		}
		p.metrics.IncTTSSynthesis("ok")
		if elapsed >= 2*time.Second {
			slog.WarnContext(ctx, "upstream request slow", "provider", "azure_tts", "voice", p.voice,
				"status", status, "bytes", len(data), "duration_ms", elapsed.Milliseconds())
			return
		}
		slog.DebugContext(ctx, "azure tts response", "provider", "azure_tts", "voice", p.voice,
			"outcome", outcome, "status", status, "bytes", len(data), "duration_ms", elapsed.Milliseconds())
	}()
	resp, err := p.client.Do(req)
	if err != nil {
		outcome = inframetrics.TransportOutcome(err)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("speech request failed")
	}
	defer func() { _ = resp.Body.Close() }()
	status = resp.StatusCode
	if status < 200 || status >= 300 {
		outcome = "http_error"
		return nil, fmt.Errorf("speech response status %d", status)
	}
	data, err = io.ReadAll(io.LimitReader(resp.Body, maxAudioBytes+1))
	if err != nil {
		outcome = inframetrics.BodyReadOutcome(err)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("invalid speech response body")
	}
	if len(data) > maxAudioBytes {
		return nil, errors.New("speech response too large")
	}
	if len(data) == 0 {
		return nil, errors.New("invalid speech response body")
	}
	outcome = "ok"
	return data, nil
}
