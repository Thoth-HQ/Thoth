package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/interfaces/http/study"
)

func TestBoosterHTTPValidation(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	for _, body := range []string{"{}", "null", `{"language":"fr"}`, `{"auto_play":"on"}`, `{"article_colors":"false"}`, `{"syllable_breaks":1}`, `{"review_batch_size":30}`,
		`{"review_batch_size":10.5}`, `{"auto_play":false}`, `{"user_id":1}`, `{"auto_play":"all","unknown":true}`} {
		c.request(t, "PATCH", "preferences", body, 400, nil)
	}
	for _, field := range []string{"auto_play", "article_colors", "syllable_breaks", "review_batch_size", "language"} {
		c.request(t, "PATCH", "preferences", fmt.Sprintf(`{"article_colors":true,%q:null}`, field), 400, nil)
	}
	for _, path := range []string{"review/queue", "review/session"} {
		for _, q := range []string{"unknown=1", "mode=weak", "mode=weak&limit=1&unknown=2", "mode=xyz", "mode=", "mode=due&mode=weak", "limit=1&limit=1", "limit=-1", "limit=0", "limit=301", "limit=abc", "mode=%zz", "limit=1;mode=weak"} {
			c.request(t, "GET", path+"?"+q, "", 400, nil)
		}
		c.request(t, "GET", path+"?mode=due&deck_id=9223372036854775807", "", 404, nil)
	}
	for _, path := range []string{"notes", "sentences"} {
		for _, q := range []string{"page=0", "limit=101", "limit=0", "page=1&page=2", "limit=1&limit=1", "page=9223372036854775807",
			"after_id=-1", "after_id=abc", "after_id=0&after_id=1", "after_id=0&page=1"} {
			c.request(t, "GET", path+"?"+q, "", 400, nil)
		}
	}
	for _, q := range []string{"limit=0", "limit=61", "limit=x", "limit=5&limit=1"} {
		c.request(t, "GET", "practice/articles?"+q, "", 400, nil)
	}
	for _, body := range []string{"{}", `{"note":null}`, `{"note":1}`, `{"note":"a","user_id":1}`, `{"note":"a\u0000"}`, fmt.Sprintf(`{"note":%q}`, strings.Repeat("x", 1001))} {
		c.request(t, "PUT", "words/1/note", body, 400, nil)
	}
	c.request(t, "PUT", "words/1/note", `{"note":"`+"\xff"+`"}`, 400, nil)
	c.request(t, "POST", "sentences", `{"nl":"`+"\xff"+`"}`, 400, nil)
	c.request(t, "GET", "words/0/note", "", 400, nil)
	c.request(t, "GET", "words/9223372036854775807/note", "", 404, nil)
	c.request(t, "PUT", "words/9223372036854775807/note", `{"note":""}`, 404, nil)
	c.request(t, "PUT", "words/9223372036854775807/note", `{"note":"x"}`, 404, nil)
	for _, body := range []string{"{}", `{"nl":" "}`, `{"nl":"x","en":null}`, `{"nl":"x","user_id":1}`, `{"nl":"x","word_id":0}`,
		`{"nl":"x","source_type":"other"}`, `{"nl":"x","audio_url":"https://example.invalid/x"}`, `{"nl":"x","audio_url":"/audio/../x"}`} {
		c.request(t, "POST", "sentences", body, 400, nil)
	}
	c.request(t, "POST", "sentences", `{"word_id":9223372036854775807,"nl":"x"}`, 404, nil)
	c.request(t, "DELETE", "sentences/0", "", 400, nil)
	c.request(t, "DELETE", "sentences/9223372036854775807", "", 404, nil)
	c.key = "duration"
	for _, field := range []string{`"duration_ms":-1`, `"duration_ms":600001`, `"duration_ms":null`, `"duration_ms":0.5`} {
		c.request(t, "POST", "learn/graduate", `{"word_id":1,"had_errors":false,"deck_id":1,"session_version":1,`+field+`}`, 400, nil)
		c.request(t, "POST", "review/submit", `{"word_id":1,"schedule_version":0,"rating":"good",`+field+`}`, 400, nil)
	}
	c.request(t, "POST", "review/submit", `{"word_id":1,"schedule_version":0,"rating":"good","allow_early":true}`, 400, nil)
	c.request(t, "POST", "review/submit", `{"word_id":1,"schedule_version":0,"rating":"good","allow_early":1}`, 400, nil)
	const finish = "practice/sprint/finish"
	for _, key := range []string{"", strings.Repeat("a", 129)} {
		c.key = key
		c.request(t, "POST", finish, `{"total":1,"correct":1,"duration_ms":100}`, 400, nil)
	}
	c.key = "sprint"
	for _, body := range []string{"{}", `{"total":1,"correct":1}`, `{"total":0,"duration_ms":0}`, `{"correct":0,"duration_ms":0}`,
		`{"total":1,"correct":2,"duration_ms":0}`, `{"total":501,"correct":0,"duration_ms":0}`, `{"total":1,"correct":1,"duration_ms":600001}`,
		`{"total":1,"correct":1,"duration_ms":null}`, `{"total":1,"correct":1,"duration_ms":1,"user_id":1}`} {
		c.request(t, "POST", finish, body, 400, nil)
	}
}

func TestBoosterHTTPLibrary(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	defaults := interfaceshttpstudy.PreferencesResult{Language: "en", AutoPlay: "all", ArticleColors: true, SyllableBreaks: true}
	if p := get[interfaceshttpstudy.PreferencesResult](t, a, "preferences"); p != defaults {
		t.Fatal(p)
	}
	var p interfaceshttpstudy.PreferencesResult
	a.request(t, "PATCH", "preferences", `{"auto_play":"off","article_colors":false}`, 200, &p)
	if p.AutoPlay != "off" || p.ArticleColors || !p.SyllableBreaks {
		t.Fatal(p)
	}
	a.request(t, "PATCH", "preferences", `{"language":"zh","review_batch_size":20,"syllable_breaks":false}`, 200, &p)
	if p != (interfaceshttpstudy.PreferencesResult{Language: "zh", AutoPlay: "off", ReviewBatchSize: 20}) || get[interfaceshttpstudy.HomeSummary](t, a, "home").Preferences != p ||
		get[interfaceshttpstudy.PreferencesResult](t, b, fmt.Sprintf("preferences?user_id=%d", a.id)) != defaults {
		t.Fatal(p)
	}
	for _, path := range []string{"notes", "sentences"} {
		body := get[map[string]json.RawMessage](t, a, path)
		if string(body["items"]) != "[]" || string(body["total"]) != "0" || string(body["page"]) != "1" || string(body["limit"]) != "20" {
			t.Fatal(body)
		}
	}
	word := get[interfaceshttpstudy.LearnSessionResult](t, a, "learn/session").Items[0].Word
	path := fmt.Sprintf("words/%d/note", word.ID)
	absent := get[map[string]json.RawMessage](t, a, path)
	if string(absent["note"]) != `""` || string(absent["updated_at"]) != "null" || string(absent["word_id"]) != fmt.Sprint(word.ID) {
		t.Fatal(absent)
	}
	var note interfaceshttpstudy.WordNote
	a.request(t, "PUT", path, `{"note":"  mijn notitie  "}`, 200, &note)
	if note.Note != "mijn notitie" || note.UpdatedAt == nil || note.WordID != word.ID || !reflect.DeepEqual(note, get[interfaceshttpstudy.WordNote](t, a, path)) {
		t.Fatal(note)
	}
	notes := get[interfaceshttpstudy.Page[interfaceshttpstudy.WordNoteItem]](t, a, "notes?limit=1&page=1")
	if notes.Total != 1 || notes.Limit != 1 || len(notes.Items) != 1 || notes.Items[0].Lemma != word.Lemma || notes.Items[0].EN == "" || notes.Items[0].Note != note.Note || !notes.Items[0].UpdatedAt.Equal(*note.UpdatedAt) {
		t.Fatal(notes)
	}
	if other := get[interfaceshttpstudy.WordNote](t, b, path); other.Note != "" || other.UpdatedAt != nil {
		t.Fatal(other)
	}
	body := fmt.Sprintf(`{"word_id":%d,"nl":" Wij eten. ","zh":" 我们吃饭。 ","en":"We eat.","audio_url":"/audio/examples/a.mp3","source_type":"corpus"}`, word.ID)
	var first, again interfaceshttpstudy.FavoriteExample
	a.request(t, "POST", "sentences", body, 201, &first)
	a.request(t, "POST", "sentences", body, 200, &again)
	if !reflect.DeepEqual(first, again) || first.ID < 1 || first.NL != "Wij eten." || first.ZH != "我们吃饭。" || first.EN != "We eat." || first.WordID == nil || *first.WordID != word.ID || first.CreatedAt.IsZero() || first.SourceType != "corpus" || first.AudioURL == nil {
		t.Fatal(first, again)
	}
	items := get[interfaceshttpstudy.Page[interfaceshttpstudy.FavoriteExample]](t, a, "sentences?limit=1")
	if items.Total != 1 || len(items.Items) != 1 || !reflect.DeepEqual(items.Items[0], first) {
		t.Fatal(items)
	}
	remove := fmt.Sprintf("sentences/%d", first.ID)
	b.request(t, "DELETE", remove, "", 404, nil)
	stats := get[interfaceshttpstudy.StatsResult](t, a, "stats")
	if stats.Preferences != p || stats.Totals.Notes != 1 || stats.Totals.Sentences != 1 {
		t.Fatal(stats)
	}
	if other := get[interfaceshttpstudy.StatsResult](t, b, "stats"); other.Totals != (interfaceshttpstudy.Totals{}) || other.Preferences != defaults {
		t.Fatal(other)
	}
	var deleted map[string]bool
	a.request(t, "DELETE", remove, "", 200, &deleted)
	if !deleted["deleted"] {
		t.Fatal(deleted)
	}
	a.request(t, "DELETE", remove, "", 404, nil)
	a.request(t, "PUT", path, `{"note":" "}`, 200, &note)
	if note.Note != "" || note.UpdatedAt != nil || note.WordID != word.ID {
		t.Fatal(note)
	}
	var minimal map[string]json.RawMessage
	a.request(t, "POST", "sentences", `{"nl":"Hallo!"}`, 201, &minimal)
	if string(minimal["word_id"]) != "null" || string(minimal["audio_url"]) != "null" || string(minimal["source_type"]) != `"word_example"` || string(minimal["en"]) != `""` {
		t.Fatal(minimal)
	}
}

func TestBoosterHTTPPracticeAndReview(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	articles := get[interfaceshttpstudy.ArticlePracticeResult](t, c, "practice/articles?limit=1")
	if len(articles.Items) != 1 || articles.Items[0].Article == nil || articles.Items[0].EN == "" || articles.Items[0].WordID <= 0 {
		t.Fatal(articles)
	}
	const finish = "practice/sprint/finish"
	c.key = "finish"
	for _, replay := range []bool{false, true} {
		var result interfaceshttpstudy.SprintResult
		c.request(t, "POST", finish, `{"total":3,"correct":2,"duration_ms":1500}`, 200, &result)
		if !result.Recorded || result.StudySeconds != 2 || result.AlreadyRecorded != replay {
			t.Fatal(result)
		}
	}
	c.request(t, "POST", finish, `{"total":3,"correct":2,"duration_ms":1501}`, 409, nil)
	learn := get[interfaceshttpstudy.LearnSessionResult](t, c, "learn/session")
	id := learn.Items[0].Word.ID
	c.key = "learn"
	for range 2 {
		c.request(t, "POST", "learn/graduate", fmt.Sprintf(`{"word_id":%d,"had_errors":false,"deck_id":%d,"session_version":%d,"duration_ms":2499}`, id, learn.DeckID, learn.SessionVersion), 200, new(interfaceshttpstudy.GraduateResult))
	}
	c.key = "review"
	body := fmt.Sprintf(`{"word_id":%d,"rating":"good","schedule_version":1,"duration_ms":3500}`, id)
	c.request(t, "POST", "review/submit", body, 409, nil)
	c.due(t, id)
	filter := fmt.Sprintf("?limit=1&deck_id=%d", learn.Deck.ID)
	full := get[interfaceshttpstudy.ReviewSessionResult](t, c, "review/session"+filter)
	compact := get[interfaceshttpstudy.ReviewQueueResult](t, c, "review/queue"+filter)
	due := get[interfaceshttpstudy.ReviewQueueResult](t, c, "review/queue?mode=due&limit=300")
	c.request(t, "GET", "words?filter=weak", "", 400, nil)
	c.request(t, "GET", "export?scope=weak", "", 400, nil)
	c.request(t, "PATCH", fmt.Sprintf("decks/%d/settings", learn.Deck.ID), `{"daily_review_limit":123}`, 400, nil)
	if len(full.Items) != 1 || full.Items[0].Word.ID != id || full.Items[0].Word.Lemma == "" || len(compact.Items) != 1 || compact.Items[0].WordID != id || len(due.Items) != 1 {
		t.Fatal(full, compact, due)
	}
	for range 2 {
		var result interfaceshttpstudy.ReviewResult
		c.request(t, "POST", "review/submit", body, 200, &result)
		if result.Reps != 2 || result.AlreadyReviewed {
			t.Fatal(result)
		}
	}
	stats := get[interfaceshttpstudy.StatsResult](t, c, "stats?days=1")
	if stats.Totals.TodayStudySeconds != 8 || len(stats.Checkins) != 1 || stats.Checkins[0].StudySeconds != 8 || stats.Checkins[0].LearnedCount != 1 || stats.Checkins[0].ReviewedCount != 1 {
		t.Fatal(stats)
	}
}

func TestSpellingPracticeHTTP(t *testing.T) {
	cfg := testPool(t).Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW words AS SELECT n::bigint AS id, 'eten'::text AS lemma,
 'e·ten'::text AS syllables, 'het'::text AS article, 'verb'::text AS pos,
 '[{"en":"to eat"}]'::jsonb AS senses, '[]'::jsonb AS variants, '/audio/words/eten.mp3'::text AS audio_word_url
 FROM generate_series(1,16) n;
 CREATE TEMP VIEW deck_words AS SELECT id AS word_id, (SELECT id FROM decks WHERE is_public LIMIT 1) AS deck_id FROM words`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	c := startWithPool(t, true, pool).register(t, rand.Text())
	for _, q := range []string{"limit=0", "limit=51", "limit=abc", "limit=1&limit=2", "unknown=1"} {
		c.request(t, "GET", "practice/spelling?"+q, "", 400, nil)
	}
	for q, want := range map[string]int{"": 15, "?limit=2": 2} {
		result := get[struct {
			Items []map[string]any `json:"items"`
		}](t, c, "practice/spelling"+q)
		if len(result.Items) != want {
			t.Fatal(q, len(result.Items))
		}
		for _, w := range result.Items {
			id, ok := w["word_id"].(float64)
			if !ok || id <= 0 || w["lemma"] != "eten" || w["syllables"] != "e·ten" || w["article"] != "het" || w["pos"] != "verb" || w["en"] != "to eat" || w["audio_word_url"] != "/audio/words/eten.mp3" || !reflect.DeepEqual(w["variants"], []any{}) {
				t.Fatal(w)
			}
		}
	}
}

func TestVerbPracticeHTTP(t *testing.T) {
	cfg := testPool(t).Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW words AS SELECT n::bigint AS id, 'eten'::text AS lemma,
 'e·ten'::text AS syllables, true AS is_reflexive,
 '{"is_separable":false,"auxiliary":"hebben","present_sg":"eet","past_sg":"at","past_pl":"aten","past_participle":"gegeten"}'::jsonb AS conjugations,
 '[{"en":"to eat"}]'::jsonb AS senses, '/audio/words/eten.mp3'::text AS audio_word_url
 FROM generate_series(1,16) n;
 CREATE TEMP VIEW deck_words AS SELECT id AS word_id, (SELECT id FROM decks WHERE is_public LIMIT 1) AS deck_id FROM words`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	c := startWithPool(t, true, pool).register(t, rand.Text())
	for _, q := range []string{"limit=0", "limit=51", "limit=abc", "limit=1&limit=2", "unknown=1"} {
		c.request(t, "GET", "practice/verbs?"+q, "", 400, nil)
	}
	for q, want := range map[string]int{"": 15, "?limit=2": 2} {
		result := get[struct {
			Items []map[string]any `json:"items"`
		}](t, c, "practice/verbs"+q)
		if len(result.Items) != want {
			t.Fatal(q, len(result.Items))
		}
		for _, w := range result.Items {
			id, ok := w["word_id"].(float64)
			wantForms := map[string]any{"is_separable": false, "auxiliary": "hebben", "present_sg": "eet", "past_sg": "at", "past_pl": "aten", "past_participle": "gegeten"}
			if !ok || id <= 0 || w["lemma"] != "eten" || w["syllables"] != "e·ten" || w["is_reflexive"] != true || w["en"] != "to eat" || w["audio_word_url"] != "/audio/words/eten.mp3" || !reflect.DeepEqual(w["conjugations"], wantForms) {
				t.Fatal(w)
			}
		}
	}
}

func TestBoosterHTTPCursorPagination(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	words := get[interfaceshttpstudy.LearnSessionResult](t, c, "learn/session").Items
	if len(words) < 2 {
		t.Fatal("need at least 2 words")
	}
	w1, w2 := words[0].Word.ID, words[1].Word.ID
	if w1 > w2 {
		w1, w2 = w2, w1
	}
	for _, id := range []int64{w1, w2} {
		c.request(t, "PUT", fmt.Sprintf("words/%d/note", id), fmt.Sprintf(`{"note":"n%d"}`, id), 200, new(any))
	}
	n1 := get[interfaceshttpstudy.Page[interfaceshttpstudy.WordNoteItem]](t, c, "notes?after_id=0&limit=1")
	if n1.Total != 2 || len(n1.Items) != 1 || n1.Items[0].WordID != w1 {
		t.Fatal(n1)
	}
	c.request(t, "PUT", fmt.Sprintf("words/%d/note", w1), `{"note":""}`, 200, new(any))
	n2 := get[interfaceshttpstudy.Page[interfaceshttpstudy.WordNoteItem]](t, c, fmt.Sprintf("notes?after_id=%d&limit=1", w1))
	if n2.Total != 1 || len(n2.Items) != 1 || n2.Items[0].WordID != w2 {
		t.Fatal(n2)
	}

	var s1, s2 interfaceshttpstudy.FavoriteExample
	c.request(t, "POST", "sentences", `{"nl":"Zin een."}`, 201, &s1)
	c.request(t, "POST", "sentences", `{"nl":"Zin twee."}`, 201, &s2)
	p1 := get[interfaceshttpstudy.Page[interfaceshttpstudy.FavoriteExample]](t, c, "sentences?after_id=0&limit=1")
	if p1.Total != 2 || len(p1.Items) != 1 || p1.Items[0].ID != s1.ID {
		t.Fatal(p1)
	}
	c.request(t, "DELETE", fmt.Sprintf("sentences/%d", s1.ID), "", 200, new(any))
	p2 := get[interfaceshttpstudy.Page[interfaceshttpstudy.FavoriteExample]](t, c, fmt.Sprintf("sentences?after_id=%d&limit=1", s1.ID))
	if p2.Total != 1 || len(p2.Items) != 1 || p2.Items[0].ID != s2.ID {
		t.Fatal(p2)
	}
}
