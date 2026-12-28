package infrastudio

import (
	"embed"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"go.uber.org/goleak"

	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
)

func TestMain(m *testing.M) { goleak.VerifyTestMain(m) }

//go:embed testdata/*
var fixtures embed.FS

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := fixtures.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestParsers(t *testing.T) {
	for _, tc := range []struct{ file, channel, summary string }{
		{"news.xml", "binnenland", "De brug is open."},
		{"videos.xml", "nos_mt", "Het gaat regenen."},
		{"videos.xml", "jeugdjournaal", "Het gaat regenen."},
		{"videos.xml", "bart_de_pau", "Het gaat regenen."},
		{"videos.xml", "dutchies_to_be", "Het gaat regenen."},
	} {
		items, err := parseFeed(fixture(t, tc.file), tc.channel)
		if err != nil || len(items) != 1 || items[0].Summary != tc.summary || items[0].Channel != tc.channel {
			t.Fatal(items, err)
		}
	}
	u, err := url.Parse("https://nos.nl/artikel/42-brug")
	if err != nil {
		t.Fatal(err)
	}
	m, c, err := parseArticle(fixture(t, "article.html"), u)
	if err != nil || m.ExternalID != "42" || m.Channel != "binnenland" || len(c.Paragraphs) != 2 || c.Paragraphs[0].Type != "heading" || c.Paragraphs[1].Text != "De brug is open voor fietsers & wandelaars." {
		t.Fatal(m, c, err)
	}
	_, c, err = parseArticle([]byte("<article><h1>Titel</h1><p>Een <em>brug</em>.</p></article>"), u)
	if err != nil || len(c.Paragraphs) != 1 || c.Paragraphs[0].Text != "Een brug." {
		t.Fatal(c, err)
	}
}

type transportFunc func(*http.Request) *http.Response

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r), nil }
func response(r *http.Request, body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Request: r, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
}

func TestCaptions(t *testing.T) {
	c := Client{transport: transportFunc(func(r *http.Request) *http.Response {
		if r.Method == http.MethodPost {
			return response(r, `{"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"nl","kind":"asr","baseUrl":"https://youtube.com/auto"},{"languageCode":"nl","baseUrl":"https://www.youtube.com/manual"}]}}}`)
		}
		if r.URL.Path != "/manual" {
			t.Fatal(r.URL)
		}
		return response(r, string(fixture(t, "captions.xml")))
	})}
	cues, err := c.Captions(t.Context(), "Abcd1234-xy")
	if err != nil || len(cues) != 2 || cues[0].StartMS != 9720 || cues[0].DurationMS != 4000 || cues[0].Text != "Wind & regen." {
		t.Fatal(cues, err)
	}
}

func TestGuard(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "0.0.0.0", "10.0.0.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "169.254.0.1", "224.0.0.1", "::", "::1", "fc00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:100.100.100.100"} {
		if public(netip.MustParseAddr(ip)) {
			t.Fatal(ip)
		}
	}
	if !public(netip.MustParseAddr("1.1.1.1")) {
		t.Fatal("public IP blocked")
	}
	called := 0
	c := Client{transport: transportFunc(func(r *http.Request) *http.Response {
		called++
		res := response(r, "")
		res.StatusCode = http.StatusFound
		res.Header.Set("Location", "https://127.0.0.1/l/42")
		return res
	})}
	for _, raw := range []string{"https://user@nos.nl/l/42", "http://nos.nl/l/42", "https://nos.nl.invalid/l/42", "https://nos.nl:444/l/42", "https://nos.nl/admin", "https://www.youtube.com/l/42", "https://nos.nl/l/42"} {
		if _, _, err := c.Article(t.Context(), raw); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(raw, err)
		}
	}
	if called != 1 {
		t.Fatal(called)
	}
	c.transport = transportFunc(func(r *http.Request) *http.Response { return response(r, strings.Repeat("x", 2<<20+1)) })
	if _, _, err := c.request(t.Context(), news, "https://www.nos.nl:443/l/42", nil); !errors.Is(err, d.ErrUpstream) {
		t.Fatal("oversized response accepted", err)
	}
}

func TestCacheBounds(t *testing.T) {
	c := NewCache()
	for i := range 256 {
		c.Put(fmt.Sprint(i), d.Content{})
	}
	_, _ = c.Get("0")
	c.Put("new", d.Content{})
	if _, ok := c.Get("1"); ok {
		t.Fatal("least recently used entry retained")
	}
	e := c.items["0"]
	v := e.Value.(entry)
	v.expires = time.Now().Add(-time.Second)
	e.Value = v
	if _, ok := c.Get("0"); ok {
		t.Fatal("expired entry retained")
	}
	big := d.Content{Paragraphs: []d.Paragraph{{Text: strings.Repeat("a", maxBytes/2)}}}
	c.Put("a", big)
	c.Put("b", big)
	if _, ok := c.Get("a"); ok || c.size > maxBytes {
		t.Fatal("byte limit exceeded")
	}
}

func TestMediaYouTube(t *testing.T) {
	c := Client{transport: transportFunc(func(r *http.Request) *http.Response {
		if r.URL.String() != playerURL {
			t.Fatal(r.URL)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || !strings.Contains(string(body), `"videoId":"Abcd1234-xy"`) {
			t.Fatal(string(body), err)
		}
		return response(r, `{"videoDetails":{"title":"Nieuws","lengthSeconds":"123"},"microformat":{"playerMicroformatRenderer":{"publishDate":"2025-01-02"}}}`)
	})}
	for _, raw := range []string{"https://youtube.com/watch?v=Abcd1234-xy&t=1", "https://youtu.be/Abcd1234-xy?si=test", "https://m.youtube.com/shorts/Abcd1234-xy", "https://www.youtube.com/watch?v=Abcd1234-xy"} {
		m, content, err := c.Media(t.Context(), raw)
		if err != nil || m.Channel != "Unsaved" || m.Source != "nos_mt" || m.ExternalID != "Abcd1234-xy" || m.YouTubeID == nil || *m.YouTubeID != m.ExternalID || m.Title != "Nieuws" || m.URL != "https://www.youtube.com/watch?v=Abcd1234-xy" || m.DurationSec == nil || *m.DurationSec != 123 || m.PublishedAt.Year() != 2025 || len(content.Cues) != 0 {
			t.Fatal(raw, m, content, err)
		}
	}
	for _, raw := range []string{"http://youtu.be/Abcd1234-xy", "https://x@youtu.be/Abcd1234-xy", "https://youtu.be:8080/Abcd1234-xy", "https://youtu.be.invalid/Abcd1234-xy", "https://youtube.com/watch?v=Abcd1234-xy&v=second", "https://youtube.com/embed/Abcd1234-xy", "https://youtu.be/short", "https://youtube.com/shorts/Abcd1234-xy/extra", "https://youtu.be/Abcd1234-xyZ", "https://youtu.be/Abcd1234.xY"} {
		if _, _, err := c.Media(t.Context(), raw); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(raw, err)
		}
	}
}

func TestMediaCaptionGuardAndFallback(t *testing.T) {
	for _, track := range []string{"https://127.0.0.1/private", "https://www.youtube.com/manual"} {
		c := Client{transport: transportFunc(func(r *http.Request) *http.Response {
			switch r.URL.Path {
			case "/youtubei/v1/player":
				return response(r, fmt.Sprintf(`{"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"nl","baseUrl":%q}]}}}`, track))
			case "/oembed":
				return response(r, `{"title":"Titel"}`)
			case "/manual":
				return response(r, string(fixture(t, "captions.xml")))
			default:
				t.Fatal(r.URL)
				return nil
			}
		})}
		m, content, err := c.Media(t.Context(), "https://youtu.be/Abcd1234-xy")
		if strings.Contains(track, "private") {
			if !errors.Is(err, domainstudy.ErrInvalidInput) {
				t.Fatal(err)
			}
		} else if err != nil || m.Title != "Titel" || len(content.Cues) != 2 {
			t.Fatal(m, content, err)
		}
	}
}
