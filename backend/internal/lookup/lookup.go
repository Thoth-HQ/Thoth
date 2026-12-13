package lookup

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/singleflight"
	"golang.org/x/text/unicode/norm"
)

var (
	ErrInvalidInput   = errors.New("invalid lookup input")
	ErrNotFound       = errors.New("lemma not found")
	ErrTTSUnavailable = errors.New("speech synthesis unavailable")
)

type Service struct {
	pool     *pgxpool.Pool
	audioDir string
	tts      TTSProvider
	group    singleflight.Group
}

func New(pool *pgxpool.Pool, audioDir string, tts TTSProvider) *Service {
	if tts == nil {
		tts = NoopTTSProvider{}
	}
	return &Service{pool: pool, audioDir: audioDir, tts: tts}
}

type WordSense struct {
	Pos         string  `json:"pos"`
	NL          string  `json:"nl"`
	EN          string  `json:"en"`
	Article     *string `json:"article,omitempty"`
	IsReflexive *bool   `json:"is_reflexive,omitempty"`
}

type DictPOSEntry struct {
	Pos     string   `json:"pos"`
	Article *string  `json:"article"`
	IPA     *string  `json:"ipa"`
	Senses  []string `json:"senses"`
}

type Result struct {
	Query        string         `json:"query"`
	Lemma        string         `json:"lemma"`
	InWords      bool           `json:"in_words"`
	WordID       *int64         `json:"word_id,omitempty"`
	Article      *string        `json:"article,omitempty"`
	Plural       *string        `json:"plural,omitempty"`
	IPA          *string        `json:"ipa,omitempty"`
	Pos          *string        `json:"pos,omitempty"`
	Poses        []string       `json:"poses,omitempty"`
	Senses       []WordSense    `json:"senses,omitempty"`
	Entries      []DictPOSEntry `json:"entries,omitempty"`
	AudioURL     string         `json:"audio_url,omitempty"`
	Alternatives []string       `json:"alternatives,omitempty"`
}

func normalizeLemma(raw string) (string, error) {
	token := strings.TrimFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) })
	token = strings.ReplaceAll(norm.NFC.String(token), "’", "'")
	if token == "" || !utf8.ValidString(token) || strings.ContainsRune(token, 0) || utf8.RuneCountInString(token) > 100 {
		return "", ErrInvalidInput
	}
	return token, nil
}

const lookupSQL = `
WITH tokens AS NOT MATERIALIZED (
 SELECT ARRAY[$1::text, lower($1), NULLIF($2::text, ''), lower(NULLIF($2::text, ''))] AS forms
), candidates AS (
 SELECT lemma FROM words CROSS JOIN tokens WHERE lemma = ANY(tokens.forms)
 UNION
 SELECT lemma FROM dict_forms CROSS JOIN tokens WHERE form = ANY(tokens.forms)
 UNION
 SELECT lemma FROM dict_entries CROSS JOIN tokens WHERE lemma = ANY(tokens.forms)
), matches AS (
 SELECT c.lemma, w.id, coalesce(w.article,de.article) AS article, w.plural,
        coalesce(w.ipa,de.ipa) AS ipa, coalesce(w.pos,de.pos) AS pos,
        w.poses,w.senses,de.entries,coalesce(w.audio_word_url,'') AS audio,
        coalesce(de.en_meaning,'') ~* '^(inflection|plural|past participle|present participle|comparative|superlative|diminutive|obsolete spelling|alternative form|archaic) of ' AS stub
 FROM candidates c
 LEFT JOIN words w USING (lemma)
 LEFT JOIN dict_entries de USING (lemma)
), ranked AS (
 SELECT *, row_number() OVER (ORDER BY
    ($1 <> $2 AND lemma IN ($1, lower($1))) DESC,
    (id IS NOT NULL AND lower(lemma)=lower($1)) DESC,
    (id IS NOT NULL) DESC, stub,
    ($1 <> $2 AND lemma IN ($2, lower($2))) DESC,
    ($1=lower($1) AND lemma=lower(lemma)) DESC,
    jsonb_array_length(entries) DESC NULLS LAST, length(lemma), lemma
 ) AS rank
 FROM matches
)
SELECT lemma,id,article,plural,ipa,pos,poses,senses,entries,audio,
       ARRAY(SELECT lemma FROM ranked WHERE rank>1 AND NOT stub ORDER BY rank LIMIT 3)
FROM ranked WHERE rank=1`

func (s *Service) Lookup(ctx context.Context, rawToken string) (*Result, error) {
	if !utf8.ValidString(rawToken) || strings.ContainsRune(rawToken, 0) {
		return nil, ErrInvalidInput
	}
	token := strings.ReplaceAll(norm.NFC.String(rawToken), "’", "'")
	primary := strings.TrimFunc(token, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(`"“”„«»()[]{},;:!?`, r)
	})
	fallback := strings.TrimSpace(strings.Trim(primary, "'."))
	if fallback == "" || utf8.RuneCountInString(primary) > 100 {
		return nil, ErrInvalidInput
	}
	r := &Result{Query: primary}
	err := s.pool.QueryRow(ctx, lookupSQL, primary, fallback).Scan(&r.Lemma, &r.WordID, &r.Article, &r.Plural, &r.IPA, &r.Pos, &r.Poses, &r.Senses, &r.Entries, &r.AudioURL, &r.Alternatives)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	r.InWords = r.WordID != nil
	if !r.InWords {
		for _, entry := range r.Entries {
			r.Poses = append(r.Poses, entry.Pos)
		}
	}
	if r.AudioURL == "" {
		filename := audioFilename(r.Lemma)
		if s.cached(filename) {
			r.AudioURL = lookupPrefix + filename
		}
	}
	return r, nil
}
