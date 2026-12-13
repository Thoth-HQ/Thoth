package lookup

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type TTSProvider interface {
	Synthesize(ctx context.Context, text string) ([]byte, error)
}

type NoopTTSProvider struct{}

func (NoopTTSProvider) Synthesize(context.Context, string) ([]byte, error) {
	return nil, ErrTTSUnavailable
}

type AzureTTSProvider struct {
	key, voice, endpoint string
	client               http.Client
}

func NewAzureTTSProvider(key, region, voice string) *AzureTTSProvider {
	if voice == "" {
		voice = "nl-NL-ColetteNeural"
	}
	endpoint := "https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1"
	return &AzureTTSProvider{key: key, voice: voice, endpoint: endpoint, client: http.Client{
		Timeout:       10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (p *AzureTTSProvider) Synthesize(ctx context.Context, text string) ([]byte, error) {
	if strings.TrimSpace(p.key) == "" {
		return nil, ErrTTSUnavailable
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
	resp, err := p.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("speech request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("speech response status %d", resp.StatusCode)
	}
	data, err := io.ReadAll(resp.Body)
	if err != nil || len(data) == 0 {
		return nil, errors.New("invalid speech response body")
	}
	return data, nil
}
