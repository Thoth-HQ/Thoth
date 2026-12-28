package infrastudio

import (
	"context"
	"encoding/xml"
	"errors"
	"net/url"
	"regexp"
	"time"

	d "thoth/backend/internal/domain/studio"
)

var videoFeeds = map[string]string{
	"nos_mt":         "https://www.youtube.com/feeds/videos.xml?channel_id=UCch2JvY2ZSwcjf5gb93HGQw",
	"jeugdjournaal":  "https://www.youtube.com/feeds/videos.xml?channel_id=UC-bbHiTZGWKbsCjpzUfrk6Q",
	"bart_de_pau":    "https://www.youtube.com/feeds/videos.xml?channel_id=UC2IYiaH8iDXjJHblQIYPAyw",
	"dutchies_to_be": "https://www.youtube.com/feeds/videos.xml?channel_id=UCWiOWGpwDZbJuSesaxMHkRg",
}

var videoID = regexp.MustCompile("^[A-Za-z0-9_-]{11}$")

func (c *Client) Feed(ctx context.Context, channel string) ([]d.Item, error) {
	endpoint, o := "https://feeds.nos.nl/nosnieuws"+channel, rss
	if feedURL, ok := videoFeeds[channel]; ok {
		endpoint, o = feedURL, youtube
	}
	body, _, err := c.request(ctx, o, endpoint, nil)
	if err != nil {
		return nil, err
	}
	return parseFeed(body, channel)
}

func parseFeed(body []byte, channel string) ([]d.Item, error) {
	var feed struct {
		News []struct {
			Title       string `xml:"title"`
			Link        string `xml:"link"`
			Date        string `xml:"pubDate"`
			Description string `xml:"description"`
		} `xml:"channel>item"`
		Videos []struct {
			ID          string    `xml:"videoId"`
			Title       string    `xml:"title"`
			Published   time.Time `xml:"published"`
			Description string    `xml:"group>description"`
		} `xml:"entry"`
	}
	if err := xml.Unmarshal(body, &feed); err != nil {
		return nil, err
	}
	var items []d.Item
	if _, isVideo := videoFeeds[channel]; isVideo {
		for _, v := range feed.Videos {
			if !videoID.MatchString(v.ID) || v.Title == "" || v.Published.IsZero() {
				continue
			}
			items = append(items, d.Item{Source: "nos_mt", ExternalID: v.ID, Channel: channel, YouTubeID: &v.ID, Title: v.Title, URL: "https://www.youtube.com/watch?v=" + v.ID, PublishedAt: v.Published, Summary: summary(v.Description)})
		}
	} else {
		for _, n := range feed.News {
			u, err := url.Parse(n.Link)
			if err != nil || !allowed(u, news) || n.Title == "" {
				continue
			}
			t, err := time.Parse(time.RFC1123Z, n.Date)
			if err != nil {
				t, err = time.Parse(time.RFC1123, n.Date)
			}
			if err != nil {
				continue
			}
			items = append(items, d.Item{Source: "nos_news", ExternalID: external(u), Channel: channel, Title: n.Title, URL: n.Link, PublishedAt: t, Summary: summary(n.Description)})
		}
	}
	if len(items) == 0 {
		return nil, errors.New("no usable feed entries")
	}
	return items, nil
}
