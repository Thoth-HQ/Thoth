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
)

type AzureProvider struct {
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

func (p *AzureProvider) Synthesize(ctx context.Context, text string) ([]byte, error) {
	if strings.TrimSpace(p.key) == "" {
		return nil, domaindictionary.ErrTTSUnavailable
	}
	var body strings.Builder
	body.WriteString(`<speak version="1.0" xml:lang="nl-NL"><voice name="`)
	xml.EscapeText(&body, []byte(p.voice))
	body.WriteString(`">`)
	xml.EscapeText(&body, []byte(text))
	body.WriteString("</voice></speak>")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, strings.NewReader(body.String()))
	if err != nil {
		return nil, errors.New("invalid speech endpoint")
	}
	req.Header.Set("Ocp-Apim-Subscription-Key", p.key)
	req.Header.Set("Content-Type", "application/ssml+xml")
	req.Header.Set("X-Microsoft-OutputFormat", "audio-24khz-48kbitrate-mono-mp3")
	req.Header.Set("User-Agent", "thoth")
	start := time.Now()
	resp, err := p.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("speech request failed")
	}
	defer resp.Body.Close()
	var data []byte
	defer func() {
		slog.DebugContext(ctx, "azure tts response", "voice", p.voice, "status", resp.StatusCode, "bytes", len(data), "duration_ms", time.Since(start).Milliseconds())
	}()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("speech response status %d", resp.StatusCode)
	}
	data, err = io.ReadAll(resp.Body)
	if err != nil || len(data) == 0 {
		return nil, errors.New("invalid speech response body")
	}
	return data, nil
}
