package infrastudio

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"

	d "thoth/backend/internal/domain/studio"
)

const playerURL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"

type playerResponse struct {
	VideoDetails struct{ Title, LengthSeconds string }
	Microformat  struct{ PlayerMicroformatRenderer struct{ PublishDate string } }

	Captions struct {
		PlayerCaptionsTracklistRenderer struct {
			CaptionTracks []struct{ BaseURL, LanguageCode, Kind string }
		}
	}
}

func (c *Client) player(ctx context.Context, id string) (*playerResponse, error) {
	if !videoID.MatchString(id) {
		return nil, errors.New("invalid video ID")
	}
	payload := fmt.Sprintf(`{"context":{"client":{"clientName":"ANDROID","clientVersion":"20.10.38","hl":"nl"}},"videoId":"%s"}`, id)
	body, _, err := c.request(ctx, youtube, playerURL, []byte(payload))
	if err != nil {
		return nil, err
	}
	var player playerResponse
	if err = json.Unmarshal(body, &player); err != nil {
		return nil, fmt.Errorf("%w: invalid player response", d.ErrUpstream)
	}
	return &player, nil
}

func (c *Client) Captions(ctx context.Context, id string) ([]d.Cue, error) {
	player, err := c.player(ctx, id)
	if err != nil {
		return nil, err
	}
	return c.cues(ctx, player)
}

func (c *Client) cues(ctx context.Context, player *playerResponse) ([]d.Cue, error) {
	var track string
	for _, t := range player.Captions.PlayerCaptionsTracklistRenderer.CaptionTracks {
		if t.LanguageCode == "nl" && t.BaseURL != "" {
			track = t.BaseURL
			if t.Kind != "asr" {
				break
			}
		}
	}
	if track == "" {
		return nil, errors.New("no Dutch captions")
	}
	body, _, err := c.request(ctx, youtube, track, nil)
	if err != nil {
		return nil, err
	}
	return parseCues(body)
}

func parseCues(body []byte) ([]d.Cue, error) {
	var transcript struct {
		Lines []struct {
			T    int64  `xml:"t,attr"`
			D    int64  `xml:"d,attr"`
			Text string `xml:",innerxml"`
		} `xml:"body>p"`
	}
	if err := xml.Unmarshal(body, &transcript); err != nil {
		return nil, err
	}
	var cues []d.Cue
	for _, p := range transcript.Lines {
		if text := clean(p.Text); text != "" && p.T >= 0 && p.D >= 0 {
			cues = append(cues, d.Cue{StartMS: p.T, DurationMS: p.D, Text: text})
		}
	}
	return cues, nil
}
