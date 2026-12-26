package applicationdictionary

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"golang.org/x/sync/singleflight"

	"thoth/backend/internal/domain/dictionary"
)

type Service struct {
	repo  domaindictionary.Repository
	store AudioStore
	tts   TTSProvider
	group singleflight.Group
}

func New(repo domaindictionary.Repository, store AudioStore, tts TTSProvider) *Service {
	return &Service{repo: repo, store: store, tts: tts}
}

func (s *Service) Lookup(ctx context.Context, rawToken string) (*domaindictionary.Entry, error) {
	primary, fallback, err := domaindictionary.NormalizeLookupQuery(rawToken)
	if err != nil {
		return nil, err
	}
	entry, err := s.repo.LookupToken(ctx, primary, fallback)
	if err != nil {
		return nil, err
	}
	entry.Query = primary
	if !entry.InWords {
		for _, pos := range entry.Entries {
			entry.Poses = append(entry.Poses, pos.Pos)
		}
	}
	if entry.AudioURL == "" {
		filename := domaindictionary.AudioFilename(entry.Lemma)
		if s.store.Cached(filename) {
			entry.AudioURL = domaindictionary.LookupAudioPrefix + filename
		}
	}
	slog.DebugContext(ctx, "dictionary lookup", "in_words", entry.InWords, "has_audio", entry.AudioURL != "", "entry_count", len(entry.Entries))
	return &entry, nil
}

func (s *Service) LookupAudio(ctx context.Context, rawLemma string) (AudioResult, error) {
	return s.lookupAudio(ctx, rawLemma, true)
}

func (s *Service) LookupAudioCached(ctx context.Context, rawLemma string) (AudioResult, error) {
	return s.lookupAudio(ctx, rawLemma, false)
}

func (s *Service) lookupAudio(ctx context.Context, rawLemma string, allowSynthesize bool) (AudioResult, error) {
	lemma, err := domaindictionary.NormalizeAudioLemma(rawLemma)
	if err != nil {
		return AudioResult{}, err
	}
	start := time.Now()
	source := "unavailable"
	shared := false
	defer func() {
		slog.DebugContext(ctx, "lookup audio resolved", "source", source, "shared", shared, "duration_ms", time.Since(start).Milliseconds())
	}()
	url, err := s.repo.FindWordAudio(ctx, lemma)
	if err == nil && s.store.AudioExists(url) {
		source = "word_audio"
		return AudioResult{Lemma: lemma, AudioURL: url, Available: true, Cached: true}, nil
	}
	if err != nil && !errors.Is(err, domaindictionary.ErrNotFound) {
		return AudioResult{}, err
	}

	filename := domaindictionary.AudioFilename(lemma)
	result := AudioResult{Lemma: lemma, AudioURL: domaindictionary.LookupAudioPrefix + filename, Available: true, Cached: true}
	if s.store.Cached(filename) {
		source = "local_cache"
		return result, nil
	}
	if !allowSynthesize || s.tts == nil {
		return AudioResult{Lemma: lemma}, nil
	}

	value, err, shared := s.group.Do(filename, func() (any, error) {
		if s.store.Cached(filename) {
			return result, nil
		}
		data, err := s.tts.Synthesize(ctx, lemma)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 {
			return nil, errors.New("empty synthesized audio")
		}
		if err := s.store.Write(filename, data); err != nil {
			return nil, err
		}
		result.Cached = false
		return result, nil
	})
	if errors.Is(err, domaindictionary.ErrTTSUnavailable) {
		return AudioResult{Lemma: lemma}, nil
	}
	if err != nil {
		return AudioResult{}, err
	}
	result = value.(AudioResult)
	source = "synthesized"
	if result.Cached {
		source = "local_cache"
	}
	return result, nil
}

func (s *Service) LookupForUser(ctx context.Context, userID int64, rawToken string) (*domaindictionary.Entry, error) {
	entry, err := s.Lookup(ctx, rawToken)
	if err != nil || !entry.InWords || entry.WordID == nil {
		return entry, err
	}
	favorite, err := s.repo.FindUserWordFavorite(ctx, userID, *entry.WordID)
	if err != nil {
		return nil, err
	}
	entry.IsFavorite = &favorite
	return entry, nil
}

func (s *Service) Search(ctx context.Context, raw, rawLimit string) (string, []domaindictionary.SearchMatch, error) {
	q, prefix, err := domaindictionary.NormalizeSearchQuery(raw)
	if err != nil {
		return "", nil, err
	}
	limit, err := domaindictionary.ValidateSearchLimit(rawLimit)
	if err != nil {
		return "", nil, err
	}
	items, err := s.repo.SearchDictionary(ctx, q, prefix, limit)
	if err == nil {
		slog.DebugContext(ctx, "dictionary search", "limit", limit, "result_count", len(items))
	}
	return q, items, err
}
