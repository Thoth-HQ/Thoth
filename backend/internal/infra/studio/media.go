package infrastudio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
)

// Media reduces pasted YouTube URLs to an ID. Only canonical endpoints are fetched.
func (c *Client) Media(ctx context.Context, raw string) (d.Item, d.Content, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return d.Item{}, d.Content{}, domainstudy.ErrInvalidInput
	}
	if allowed(u, news) {
		return c.Article(ctx, raw)
	}
	id := pastedVideoID(u)
	if !videoID.MatchString(id) {
		return d.Item{}, d.Content{}, domainstudy.ErrInvalidInput
	}
	m := d.Item{Source: "nos_mt", Channel: "Unsaved", ExternalID: id, YouTubeID: &id, URL: "https://www.youtube.com/watch?v=" + id, PublishedAt: time.Now().UTC()}
	var content d.Content
	player, err := c.player(ctx, id)
	if err != nil && !errors.Is(err, d.ErrUpstream) {
		return d.Item{}, content, err
	}
	if player != nil {
		m.Title = strings.TrimSpace(player.VideoDetails.Title)
		if n, e := strconv.ParseInt(player.VideoDetails.LengthSeconds, 10, 32); e == nil && n >= 0 {
			m.DurationSec = new(int32(n))
		}
		stamp := player.Microformat.PlayerMicroformatRenderer.PublishDate
		for _, layout := range []string{time.RFC3339, time.DateOnly} {
			if t, e := time.Parse(layout, stamp); e == nil {
				m.PublishedAt = t
				break
			}
		}
	}
	// Public oEmbed can still supply a title when the player withholds video details.
	if m.Title == "" {
		body, _, err := c.request(ctx, youtube, "https://www.youtube.com/oembed?format=json&url="+url.QueryEscape(m.URL), nil)
		if err != nil {
			return d.Item{}, content, err
		}
		var meta struct{ Title string }
		if json.Unmarshal(body, &meta) != nil || strings.TrimSpace(meta.Title) == "" {
			return d.Item{}, content, fmt.Errorf("%w: missing video title", d.ErrUpstream)
		}
		m.Title = strings.TrimSpace(meta.Title)
	}
	if player != nil {
		content.Cues, err = c.cues(ctx, player)
		if errors.Is(err, domainstudy.ErrInvalidInput) {
			return d.Item{}, d.Content{}, err
		}
	}
	return m, content, ctx.Err()
}

func pastedVideoID(u *url.URL) string {
	host := strings.ToLower(u.Hostname())
	if host != "youtu.be" && host != "m.youtube.com" && host != "youtube.com" && host != "www.youtube.com" {
		return ""
	}
	if !secureURL(u) {
		return ""
	}
	path := strings.TrimSuffix(u.Path, "/")
	if host == "youtu.be" {
		return strings.TrimPrefix(path, "/")
	}
	if path == "/watch" {
		query, err := url.ParseQuery(u.RawQuery)
		if err == nil && len(query["v"]) == 1 {
			return query.Get("v")
		}
	}
	if id, ok := strings.CutPrefix(path, "/shorts/"); ok {
		return id
	}
	return ""
}
