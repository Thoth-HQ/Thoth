package infrapacks

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
)

var slugPattern = regexp.MustCompile("^[a-z0-9-]+$")

func ValidSlug(slug string) bool { return slugPattern.MatchString(slug) }

type Entry struct {
	DeckID    int64  `json:"deck_id"`
	Slug      string `json:"slug"`
	Version   int    `json:"content_version"`
	WordCount *int64 `json:"word_count"`
	SHA256    string `json:"sha256"`
	Bytes     *int64 `json:"bytes"`
	Path      string `json:"path"`
}

type Manifest struct {
	Identity string  `json:"pack_identity"`
	Packs    []Entry `json:"packs"`
}

func Filename(slug string, version int) string {
	return fmt.Sprintf("%s.v%d.json", slug, version)
}

func ReadManifest(root *os.Root) (Manifest, error) {
	info, err := root.Stat("manifest.json")
	if err != nil || !info.Mode().IsRegular() {
		return Manifest{}, errors.New("manifest.json missing or not a regular file")
	}
	data, err := root.ReadFile("manifest.json")
	if err != nil {
		return Manifest{}, errors.New("cannot read manifest.json")
	}
	var m Manifest
	if json.Unmarshal(data, &m) != nil {
		return Manifest{}, errors.New("invalid manifest.json")
	}
	return m, nil
}
