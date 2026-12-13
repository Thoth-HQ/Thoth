package lookup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
)

const lookupPrefix = "/audio/lookup/"

var safeName = regexp.MustCompile("^[a-z0-9-]+$")

type AudioResult struct {
	Lemma     string `json:"lemma"`
	AudioURL  string `json:"audio_url"`
	Available bool   `json:"available"`
	Cached    bool   `json:"cached"`
}

func audioFilename(lemma string) string {
	if safeName.MatchString(lemma) {
		return lemma + ".mp3"
	}
	digest := sha256.Sum256([]byte(lemma))
	return hex.EncodeToString(digest[:10]) + ".mp3"
}

func (s *Service) cached(filename string) bool {
	info, err := os.Stat(filepath.Join(s.audioDir, "lookup", filename))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func (s *Service) LookupAudio(ctx context.Context, rawLemma string) (AudioResult, error) {
	if strings.ContainsAny(rawLemma, `/\`) || strings.Contains(rawLemma, "..") || strings.IndexFunc(rawLemma, unicode.IsControl) >= 0 {
		return AudioResult{}, ErrInvalidInput
	}
	lemma, err := normalizeLemma(rawLemma)
	if err != nil {
		return AudioResult{}, err
	}
	var url string
	err = s.pool.QueryRow(ctx, `SELECT audio_word_url FROM words
 WHERE lemma IN ($1,lower($1)) AND audio_word_url <> ''
 ORDER BY (lemma=$1) DESC LIMIT 1`, lemma).Scan(&url)
	if err == nil {
		return AudioResult{Lemma: lemma, AudioURL: url, Available: true, Cached: true}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return AudioResult{}, err
	}

	filename := audioFilename(lemma)
	result := AudioResult{Lemma: lemma, AudioURL: lookupPrefix + filename, Available: true, Cached: true}
	if s.cached(filename) {
		return result, nil
	}
	value, err, _ := s.group.Do(filename, func() (any, error) {
		if s.cached(filename) {
			return result, nil
		}
		data, err := s.tts.Synthesize(ctx, lemma)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 {
			return nil, errors.New("empty synthesized audio")
		}
		if err := writeAudio(filepath.Join(s.audioDir, "lookup", filename), data); err != nil {
			return nil, err
		}
		generated := result
		generated.Cached = false
		return generated, nil
	})
	if errors.Is(err, ErrTTSUnavailable) {
		return AudioResult{Lemma: lemma}, nil
	}
	if err != nil {
		return AudioResult{}, err
	}
	return value.(AudioResult), nil
}

func writeAudio(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".lookup-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0o644)
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
