package infrastudio

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"
	"time"

	d "thoth/backend/internal/domain/studio"
)

var (
	tags      = regexp.MustCompile("(?s)<[^>]*>")
	next      = regexp.MustCompile(`(?is)<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>(.*?)</script>`)
	article   = regexp.MustCompile(`(?is)<article\b[^>]*>(.*?)</article>`)
	paragraph = regexp.MustCompile(`(?is)<p\b[^>]*>(.*?)</p>`)
	heading   = regexp.MustCompile(`(?is)<h1\b[^>]*>(.*?)</h1>`)
)

func clean(raw string) string {
	return strings.Join(strings.Fields(html.UnescapeString(tags.ReplaceAllString(raw, ""))), " ")
}

func summary(raw string) string {
	text := []rune(clean(raw))
	return string(text[:min(len(text), 300)])
}

func external(u *url.URL) string {
	match := articlePath.FindStringSubmatch(u.Path)
	if match == nil {
		return ""
	}
	return match[1] + match[2]
}

type nosArticle struct {
	ID                    json.Number
	Title                 string
	CreatedAt, ModifiedAt time.Time
	Categories            []struct{ ID string }
	Content               []struct {
		Kind string `json:"__typename"`
		Text string
	}
}

func parseArticle(body []byte, u *url.URL) (d.Item, d.Content, error) {
	m := d.Item{Source: "nos_news", ExternalID: external(u), URL: "https://nos.nl" + u.EscapedPath()}
	var c d.Content
	add := func(kind, raw string) {
		if text := clean(raw); text != "" {
			c.Paragraphs = append(c.Paragraphs, d.Paragraph{Type: kind, Text: text})
			if m.Summary == "" && kind == "paragraph" {
				m.Summary = summary(raw)
			}
		}
	}
	if data := next.FindSubmatch(body); data != nil {
		var page struct {
			Props struct{ PageProps struct{ Article nosArticle } }
		}
		if err := json.Unmarshal(data[1], &page); err != nil {
			return m, c, fmt.Errorf("%w: %w", d.ErrUpstream, err)
		}
		a := page.Props.PageProps.Article
		if a.ID != "" && a.ID.String() != m.ExternalID {
			return m, c, fmt.Errorf("%w: article ID mismatch", d.ErrUpstream)
		}
		m.Title, m.PublishedAt = clean(a.Title), a.CreatedAt
		if m.PublishedAt.IsZero() {
			m.PublishedAt = a.ModifiedAt
		}
		if len(a.Categories) > 0 {
			m.Channel = strings.ToLower(a.Categories[0].ID)
		}
		for _, el := range a.Content {
			switch el.Kind {
			case "TextElement":
				add("paragraph", el.Text)
			case "HeaderElement":
				add("heading", el.Text)
			}
		}
	} else if block := article.FindSubmatch(body); block != nil {
		if title := heading.FindSubmatch(body); title != nil {
			m.Title = clean(string(title[1]))
		}
		for _, p := range paragraph.FindAllSubmatch(block[1], -1) {
			add("paragraph", string(p[1]))
		}
		if m.Title == "" {
			m.Title = m.Summary
		}
		if stamp := regexp.MustCompile(`(?i)<time\b[^>]*datetime=["']([^"']+)`).FindSubmatch(body); stamp != nil {
			m.PublishedAt, _ = time.Parse(time.RFC3339, string(stamp[1]))
		}
		if m.PublishedAt.IsZero() {
			m.PublishedAt = time.Now()
		}
	}
	if m.ExternalID == "" || m.Title == "" || len(c.Paragraphs) == 0 || m.PublishedAt.IsZero() {
		return m, c, fmt.Errorf("%w: missing NOS article data", d.ErrUpstream)
	}
	return m, c, nil
}

func (c *Client) Article(ctx context.Context, raw string) (d.Item, d.Content, error) {
	body, u, err := c.request(ctx, news, raw, nil)
	if err != nil {
		return d.Item{}, d.Content{}, err
	}
	return parseArticle(body, u)
}
