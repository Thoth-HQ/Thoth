package interfaceshttprouter_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/account"
	a "thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/studio"
	"thoth/backend/internal/application/study"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/domain/srs"
	images "thoth/backend/internal/infra/capture"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/persistence/account"
	captures "thoth/backend/internal/infra/persistence/capture"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/studio"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/studio"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/account"
	dto "thoth/backend/internal/interfaces/http/capture"
	"thoth/backend/internal/interfaces/http/dictionary"
	"thoth/backend/internal/interfaces/http/router"
	"thoth/backend/internal/interfaces/http/study"
)

type client struct {
	packsDir string
	pool     *pgxpool.Pool
	server   *httptest.Server
	token    string
	key      string
	email    string
	id       int64
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func start(t *testing.T, allow bool) client {
	t.Helper()
	return startWithPool(t, allow, testPool(t))
}

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	check(t, err)
	t.Cleanup(pool.Close)
	return pool
}

func startWithPool(t *testing.T, allow bool, pool *pgxpool.Pool) client {
	t.Helper()
	return startWithCaptures(t, allow, pool, nil)
}

func startWithCaptures(t *testing.T, allow bool, pool *pgxpool.Pool, service *a.Service) client {
	t.Helper()
	return startWithServices(t, allow, pool, service, infrastudio.NewClient())
}

func startWithServices(t *testing.T, allow bool, pool *pgxpool.Pool, service *a.Service, fetch applicationstudio.Fetcher) client {
	t.Helper()
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)
	tokens := infrasecurity.NewJWTManager(rand.Text(), 7*24*time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, allow)
	packsDir := t.TempDir()
	study := applicationstudy.New(infrastudy.NewCatalog(pool, packsDir), infrastudy.NewProgress(pool), domainsrs.New(), loc)
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	studio := applicationstudio.New(infrapersistencestudio.New(pool), fetch, infrastudio.NewCache(), false)
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, studio)
	if service != nil {
		router = interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, service)
	}
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return client{server: server, pool: pool, packsDir: packsDir}
}

func (c client) request(t *testing.T, method, path, body string, want int, out any) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, c.server.URL+"/api/"+path, strings.NewReader(body))
	check(t, err)
	req.Header.Set("Content-Type", "application/json")
	if c.key != "" {
		req.Header.Set("Idempotency-Key", c.key)
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	res, err := c.server.Client().Do(req)
	check(t, err)
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != want || res.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("%s %s: got %d %q, want %d JSON", method, path, res.StatusCode, res.Header.Get("Content-Type"), want)
	}
	dec := json.NewDecoder(res.Body)
	if want >= 400 && out == nil {
		var e struct{ Error string }
		check(t, dec.Decode(&e))
		message := http.StatusText(want)
		if want == http.StatusUnauthorized && path != "auth/login" {
			message = "unauthorized"
		}
		if e.Error != message {
			t.Fatalf("%s: unexpected error payload", path)
		}
		return
	}
	check(t, dec.Decode(out))
}

func get[T any](t *testing.T, c client, path string) T {
	t.Helper()
	var result T
	c.request(t, "GET", path, "", 200, &result)
	return result
}

func (c client) register(t *testing.T, password string) client {
	t.Helper()
	email := "http-" + strings.ToLower(rand.Text()) + "@example.invalid"
	t.Cleanup(func() {
		tag, err := c.pool.Exec(context.Background(), "DELETE FROM users WHERE email=$1", email)
		if err != nil || tag.RowsAffected() != 1 {
			t.Errorf("user cleanup: %v, deleted %d", err, tag.RowsAffected())
		}
	})
	var result interfaceshttpaccount.AuthResult
	c.request(t, "POST", "auth/register", fmt.Sprintf(`{"email":%q,"password":%q,"display_name":"Test"}`, email, password), 201, &result)
	if result.Token == "" || result.User.Email != email || result.User.ID <= 0 || result.User.DisplayName != "Test" {
		t.Fatal("invalid registration result")
	}
	c.token, c.id, c.email = result.Token, result.User.ID, email
	return c
}

func TestHealthAndAuth(t *testing.T) {
	for _, allow := range []bool{false, true} {
		c := start(t, allow)
		health := get[map[string]any](t, c, "health")
		if health["status"] != "ok" || health["db"] != "ok" || health["allow_registration"] != allow {
			t.Fatal(health)
		}
		if !allow {
			c.request(t, "POST", "auth/register", "{}", 403, nil)
			c.pool.Close()
			health = nil
			c.request(t, "GET", "health", "", 503, &health)
			if health["status"] != "degraded" || health["db"] != "error" || health["allow_registration"] != false {
				t.Fatal(health)
			}
			c.request(t, "POST", "auth/login", "{}", 500, nil)
			continue
		}
		password := rand.Text()
		user := c.register(t, password)
		credentials := fmt.Sprintf(`{"email":%q,"password":%q}`, user.email, password)
		c.request(t, "POST", "auth/register", credentials, 409, nil)
		c.request(t, "POST", "auth/register", "{}", 400, nil)
		var logged interfaceshttpaccount.AuthResult
		c.request(t, "POST", "auth/login", credentials, 200, &logged)
		if logged.User.ID != user.id || logged.Token == "" {
			t.Fatal("login identity mismatch")
		}
		c.request(t, "POST", "auth/login", strings.Replace(credentials, password, rand.Text(), 1), 401, nil)
	}
}

func TestProtectedRoutes(t *testing.T) {
	c := start(t, true)
	for _, route := range []string{"GET home", "GET preferences", "PATCH preferences", "GET words/1/note", "PUT words/1/note",
		"GET notes", "GET sentences", "POST sentences", "DELETE sentences/1", "GET practice/verbs", "GET practice/spelling", "GET practice/articles", "POST practice/sprint/finish",
		"GET decks", "POST decks", "DELETE decks/1", "DELETE decks/1/shelf", "POST decks/1/words", "DELETE decks/1/words/2",
		"GET decks/1/pack", "GET packs/manifest", "GET sync/pull", "GET review/queue", "PATCH decks/1/settings", "GET learn/session", "POST learn/graduate", "GET review/session", "POST review/submit", "GET words", "PATCH words/1/flags", "GET stats", "GET lookup", "GET tts/lookup"} {
		method, path, _ := strings.Cut(route, " ")
		for _, token := range []string{"", "invalid"} {
			c.token = token
			c.request(t, method, path, "", 401, nil)
		}
	}
}

func TestValidation(t *testing.T) {
	c := start(t, true)
	c.request(t, "GET", "missing", "", 404, nil)
	c.request(t, "POST", "health", "", 405, nil)
	for _, body := range []string{"", "{", "null", "[]", "{} {}", "{}x", "{} null", `{"user_id":999}`, "{}" + strings.Repeat(" ", 1<<20)} {
		c.request(t, "POST", "auth/login", body, 400, nil)
	}
	c = c.register(t, rand.Text())
	for _, path := range []string{
		"review/session?deck_id=", "review/session?deck_id=0", "review/session?deck_id=x", "review/session?deck_id=1&deck_id=2",
		"words?filter=all", "words?filter=learned&page=0", "words?filter=learned&limit=x", "words?filter=learned&deck_id=-1",
		"words?filter=learned&filter=mastered", "stats?days=x", "stats?days=0", "stats?days=366", "stats?days=1&days=2",
		"lookup", "tts/lookup", "review/queue?deck_id=0", "review/queue?deck_id=a", "review/queue?deck_id=1&deck_id=2",
		"sync/pull?since_seq=-1", "sync/pull?since_seq=x", "sync/pull?since_seq=", "sync/pull?since_seq=1&since_seq=2",
		"sync/pull?limit=0", "sync/pull?limit=1001", "sync/pull?limit=abc", "sync/pull?limit=1&limit=2", "decks/0/pack",
	} {
		c.request(t, "GET", path, "", 400, nil)
	}
	for _, path := range []string{"words?filter=learned&deck_id=9223372036854775807", "review/session?deck_id=9223372036854775807", "lookup?word=zzzzthothunknown"} {
		c.request(t, "GET", path, "", 404, nil)
	}
	c.key = "validation"
	for _, tc := range []struct {
		method, path, body string
		code               int
	}{
		{"POST", "decks", `{"name":" "}`, 400},
		{"POST", "decks", `{"name":"A","description":null}`, 400},
		{"POST", "decks", `{"name":"A","level":null}`, 400},
		{"POST", "decks/1/words", `{"word_id":1,"section":null}`, 400},
		{"POST", "decks", `{"name":"deck","owner_user_id":1}`, 400},
		{"POST", "decks", `{"name":"deck","level":"A3"}`, 400},
		{"POST", "decks/1/words", `{"word_id":0}`, 400},
		{"POST", "decks/1/words", `{"word_id":1,"sort_order":1}`, 400},
		{"DELETE", "decks/0/words/2", "", 400},
		{"DELETE", "decks/1/words/0", "", 400},
		{"PATCH", "decks/x/settings", `{"is_active":true}`, 400},
		{"PATCH", "words/0/flags", `{"mastered":true}`, 400},
		{"PATCH", "words/1/flags", `{"mastered":true,"user_id":999}`, 400},
		{"PATCH", "decks/1/settings", `{"daily_new_limit":0}`, 400},
		{"PATCH", "words/1/flags", "{}", 400},
		{"POST", "review/submit", `{"word_id":0,"rating":"good","schedule_version":0}`, 400},
		{"POST", "review/submit", `{"word_id":1,"rating":"easy","schedule_version":0}`, 400},
		{"POST", "learn/graduate", `{"word_id":-1,"had_errors":false,"deck_id":1,"session_version":1}`, 400},
		{"POST", "learn/graduate", `{"word_id":1,"user_id":999}`, 400},
		{"POST", "learn/graduate", `{"word_id":9223372036854775807,"had_errors":false,"deck_id":1,"session_version":1}`, 409},
	} {
		c.request(t, tc.method, tc.path, tc.body, tc.code, nil)
	}
}

func TestResponseFields(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	for path, field := range map[string]string{
		"review/session": "items", "words?filter=favorites": "items", "stats": "checkins",
	} {
		result := get[map[string]json.RawMessage](t, c, path)
		if string(result[field]) != "[]" {
			t.Errorf("%s: expected empty %s array", path, field)
		}
	}
	var session struct {
		Items []struct{ Word map[string]json.RawMessage }
	}
	c.request(t, "GET", "learn/session", "", 200, &session)
	if len(session.Items) == 0 {
		t.Fatal("missing learn items")
	}
	word := session.Items[0].Word
	for _, field := range []string{"variants", "poses", "senses", "examples"} {
		if raw := word[field]; len(raw) == 0 || raw[0] != '[' {
			t.Errorf("expected array for %s", field)
		}
	}
	if string(word["due_at"]) != "null" || string(word["is_favorite"]) != "false" {
		t.Error("missing nullable due date or favorite flag")
	}
	entry := get[map[string]json.RawMessage](t, c, "lookup?word=liepen")
	if string(entry["in_words"]) != "false" || entry["word_id"] != nil || entry["senses"] != nil || entry["entries"] == nil {
		t.Error("incorrect dictionary fallback fields")
	}
}

func (c client) due(t *testing.T, id int64) {
	t.Helper()
	tag, err := c.pool.Exec(t.Context(), `UPDATE user_progress SET due_at=now()-interval '1 day' WHERE user_id=$1 AND word_id=$2`, c.id, id)
	check(t, err)
	if tag.RowsAffected() != 1 {
		t.Fatal("missing progress")
	}
}

func graduationBody(session interfaceshttpstudy.LearnSessionResult, id int64, hadErrors bool) string {
	return fmt.Sprintf(`{"word_id":%d,"had_errors":%t,"deck_id":%d,"session_version":%d}`, id, hadErrors, session.DeckID, session.SessionVersion)
}
func ratingBody(id int64, rating string, version int64) string {
	return fmt.Sprintf(`{"word_id":%d,"rating":%q,"schedule_version":%d}`, id, rating, version)
}

func TestLifecycle(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	home := get[interfaceshttpstudy.HomeSummary](t, c, "home")
	decks := get[interfaceshttpstudy.DeckList](t, c, "decks").Decks
	if home.ActiveDeck.Slug != "dutch-general" || home.CheckedInToday || len(decks) != 6 {
		t.Fatal(home, len(decks))
	}
	deck := home.ActiveDeck.ID
	var settings interfaceshttpstudy.DeckSummary
	c.request(t, "PATCH", fmt.Sprintf("decks/%d/settings", deck), `{"daily_new_limit":1,"hide_article_before_answer":true}`, 200, &settings)
	learn := get[interfaceshttpstudy.LearnSessionResult](t, c, "learn/session")
	if home.SessionVersion != 1 || learn.SessionVersion != home.SessionVersion || learn.DeckID != deck || settings.ID != deck || len(learn.Items) != 1 || !learn.HideArticleBeforeAnswer || len(learn.Items[0].Choices) != 4 {
		t.Fatal(settings, len(learn.Items))
	}
	id := learn.Items[0].Word.ID
	graduate := graduationBody(learn, id, false)
	good := ratingBody(id, "good", 1)
	c.key = rand.Text()
	c.request(t, "POST", "review/submit", good, 409, nil)
	var first, repeat interfaceshttpstudy.GraduateResult
	c.key = rand.Text()
	c.request(t, "POST", "learn/graduate", graduate, 200, &first)
	c.key = rand.Text()
	c.request(t, "POST", "review/submit", good, 409, nil)
	other := learn.Items[0].Choices[0].WordID
	if other == id {
		other = learn.Items[0].Choices[1].WordID
	}
	c.key = rand.Text()
	c.request(t, "POST", "learn/graduate", graduationBody(learn, other, false), 409, nil)
	c.key = rand.Text()
	c.request(t, "POST", "learn/graduate", graduate, 200, &repeat)
	if first.WordID != id || first.AlreadyGraduated || !repeat.AlreadyGraduated || !first.DueAt.After(time.Now()) || !first.DueAt.Equal(repeat.DueAt) {
		t.Fatal(first, repeat)
	}
	c.due(t, id)
	review := get[interfaceshttpstudy.ReviewSessionResult](t, c, fmt.Sprintf("review/session?deck_id=%d", deck))
	if len(review.Items) != 1 || review.Items[0].Word.ID != id || review.Items[0].Intervals.Good.IntervalSeconds <= 0 {
		t.Fatal("missing due review")
	}
	for i, body := range []string{ratingBody(id, "again", 1), ratingBody(id, "good", 2)} {
		var result interfaceshttpstudy.ReviewResult
		c.key = rand.Text()
		c.request(t, "POST", "review/submit", body, 200, &result)
		if result.AlreadyReviewed || result.WordID != id || result.Reps != i+2 || !result.DueAt.After(time.Now()) {
			t.Fatal(result)
		}
		if (result.Intervals != nil) != (i == 0) {
			t.Fatal("expected intervals only for again")
		}
	}
	var duplicate interfaceshttpstudy.ReviewResult
	c.key = rand.Text()
	c.request(t, "POST", "review/submit", ratingBody(id, "good", 3), 200, &duplicate)
	if !duplicate.AlreadyReviewed || duplicate.Reps != 3 || duplicate.WordID != id {
		t.Fatal(duplicate)
	}
	for _, filter := range []string{"favorites", "mastered", "learned"} {
		list := get[interfaceshttpstudy.WordListResult](t, c, fmt.Sprintf("words?filter=%s&deck_id=%d&page=1&limit=1", filter, deck))
		if list.Limit != 1 || list.Page != 1 || list.Total != len(list.Items) || list.Items == nil {
			t.Fatal(filter, list.Total)
		}
		if filter == "learned" {
			if list.Total != 1 || list.Items[0].ID != id || list.Items[0].Reps != 3 {
				t.Fatal("invalid learned list")
			}
		} else if list.Total != 0 {
			t.Fatal(filter)
		}
	}
	var flags interfaceshttpstudy.WordFlagsResult
	c.request(t, "PATCH", fmt.Sprintf("words/%d/flags", id), `{"mastered":true,"is_favorite":true}`, 200, &flags)
	if !flags.IsFavorite || flags.Status != "mastered" || flags.WordID != id {
		t.Fatal(flags)
	}
	c.key = rand.Text()
	c.request(t, "POST", "learn/graduate", graduate, 409, nil)
	stats := get[interfaceshttpstudy.StatsResult](t, c, "stats?days=30")
	if stats.Totals != (interfaceshttpstudy.Totals{Mastered: 1, Favorites: 1}) || len(stats.Checkins) != 1 || stats.Checkins[0].LearnedCount != 1 || stats.Checkins[0].ReviewedCount != 1 {
		t.Fatal(stats)
	}
	for token, lemma := range map[string]string{"liepen": "lopen", "opgebeld": "opbellen"} {
		result := get[interfaceshttpdictionary.Result](t, c, "lookup?word="+token)
		if result.Lemma != lemma || len(result.Entries)+len(result.Senses) == 0 {
			t.Fatal(token, result.Lemma)
		}
	}
	if audio := get[interfaceshttpdictionary.AudioResult](t, c, "tts/lookup?word=lopen"); audio != (interfaceshttpdictionary.AudioResult{Lemma: "lopen"}) {
		t.Fatal(audio)
	}
	if audio := get[interfaceshttpdictionary.AudioResult](t, c, "tts/lookup?word=eten"); audio.Cached || audio.Available || audio.AudioURL != "" || audio.Lemma != "eten" {
		t.Fatal(audio)
	}
}

func TestIdempotencyKey(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	learn := get[interfaceshttpstudy.LearnSessionResult](t, a, "learn/session")
	items := learn.Items
	id, other := items[0].Word.ID, items[1].Word.ID
	graduate := graduationBody(learn, id, false)
	again := ratingBody(id, "again", 1)
	for _, invalid := range []string{"", "  ", "café", strings.Repeat("x", 129), "embedded\ttab"} {
		a.key = invalid
		a.request(t, "POST", "learn/graduate", graduate, 400, nil)
		a.request(t, "POST", "review/submit", again, 400, nil)
		a.request(t, "POST", "practice/sprint/finish", `{"total":2,"correct":1,"duration_ms":1000}`, 400, nil)
	}
	for _, c := range []client{a, b} {
		c.key = "graduate"
		var first, replay json.RawMessage
		c.request(t, "POST", "learn/graduate", graduate, 200, &first)
		c.request(t, "POST", "learn/graduate", graduate, 200, &replay)
		if string(first) != string(replay) {
			t.Fatal("graduation response changed on replay")
		}
		c.request(t, "POST", "learn/graduate", graduationBody(learn, other, false), 409, nil)
		c.request(t, "POST", "review/submit", again, 409, nil)
		c.due(t, id)
		c.key = "review"
		c.request(t, "POST", "review/submit", again, 200, &first)
		c.request(t, "POST", "review/submit", again, 200, &replay)
		if string(first) != string(replay) {
			t.Fatal("review response changed on replay")
		}
		session := get[interfaceshttpstudy.ReviewSessionResult](t, c, "review/session")
		if len(session.Items) != 1 || session.Items[0].Word.ID != id || session.Items[0].Word.Reps != 2 || session.TodayReviewed != 1 {
			t.Fatal("missing or duplicated review")
		}
	}
}

func TestConcurrentIsolation(t *testing.T) {
	server := start(t, true)
	users := []client{server.register(t, rand.Text()), server.register(t, rand.Text())}
	decks := get[interfaceshttpstudy.DeckList](t, users[0], "decks").Decks
	var targets []int64
	for _, d := range decks {
		if !d.IsActive && d.TotalWords > 0 {
			targets = append(targets, d.ID)
		}
	}
	initial := get[interfaceshttpstudy.LearnSessionResult](t, users[0], "learn/session")
	if len(initial.Items) < 2 || len(targets) < 2 {
		t.Fatal("insufficient sample data")
	}
	words := []int64{initial.Items[0].Word.ID, initial.Items[1].Word.ID}
	parallel := func(name string, step func(*testing.T, int, client)) {
		t.Run(name, func(t *testing.T) {
			for i, c := range users {
				t.Run(fmt.Sprintf("user%d", i), func(t *testing.T) {
					t.Parallel()
					step(t, i, c)
				})
			}
		})
	}
	parallel("write", func(t *testing.T, i int, c client) {
		t.Helper()
		other := users[1-i].id
		for j, id := range words {
			var grad interfaceshttpstudy.GraduateResult
			c.key = rand.Text()
			c.request(t, "POST", fmt.Sprintf("learn/graduate?user_id=%d", other), graduationBody(initial, id, i == 1), 200, &grad)
			if grad.AlreadyGraduated || grad.WordID != id || grad.Reps != 1 {
				t.Fatal(grad)
			}
			var flags interfaceshttpstudy.WordFlagsResult
			c.request(t, "PATCH", fmt.Sprintf("words/%d/flags?user_id=%d", id, other), fmt.Sprintf(`{"is_favorite":%t}`, i == j), 200, &flags)
			if flags.IsFavorite != (i == j) {
				t.Fatal(flags)
			}
		}
		var deck interfaceshttpstudy.DeckSummary
		c.request(t, "PATCH", fmt.Sprintf("decks/%d/settings?user_id=%d", targets[i], other), fmt.Sprintf(`{"is_active":true,"daily_new_limit":%d}`, i+3), 200, &deck)
		if !deck.IsActive || deck.ID != targets[i] {
			t.Fatal(deck)
		}
		c.due(t, words[i])
	})
	parallel("review", func(t *testing.T, i int, c client) {
		t.Helper()
		due := get[interfaceshttpstudy.ReviewSessionResult](t, c, fmt.Sprintf("review/session?user_id=%d", users[1-i].id))
		if len(due.Items) != 1 || due.Items[0].Word.ID != words[i] || !due.Items[0].Word.IsFavorite {
			t.Fatal("incorrect due queue")
		}
		if i == 1 {
			c.key = rand.Text()
			c.request(t, "POST", "review/submit", ratingBody(words[0], "hard", 1), 409, nil)
			c.due(t, words[0])
		}
		for j := 0; j <= i; j++ {
			var result interfaceshttpstudy.ReviewResult
			path := fmt.Sprintf("review/submit?user_id=%d", users[1-i].id)
			body := ratingBody(words[j], []string{"good", "hard"}[i], 1)
			c.key = rand.Text()
			c.request(t, "POST", path, body, 200, &result)
			if result.AlreadyReviewed || result.Reps != 2 || result.WordID != words[j] {
				t.Fatal(result)
			}
			var retry interfaceshttpstudy.ReviewResult
			c.request(t, "POST", path, body, 200, &retry)
			if retry != result {
				t.Fatal(retry, result)
			}
		}
	})
	parallel("read", func(t *testing.T, i int, c client) {
		t.Helper()
		forged := fmt.Sprintf("user_id=%d", users[1-i].id)
		home := get[interfaceshttpstudy.HomeSummary](t, c, "home?"+forged)
		if home.ActiveDeck.ID != targets[i] || home.TodayLearned != 2 || home.TodayReviewed != 1+i || home.ReviewDue != 0 || !home.CheckedInToday {
			t.Fatal(home)
		}
		list := get[interfaceshttpstudy.DeckList](t, c, "decks?"+forged)
		if len(list.Decks) != len(decks) {
			t.Fatal("missing decks")
		}
		for _, d := range list.Decks {
			if d.IsActive != (d.ID == targets[i]) || d.IsActive && d.DailyNewLimit != 3+i || d.ID == targets[1-i] && d.DailyNewLimit != 20 {
				t.Fatal(d)
			}
		}
		learn := get[interfaceshttpstudy.LearnSessionResult](t, c, "learn/session?"+forged)
		if learn.Deck.ID != targets[i] || learn.TodayLearned != 2 || learn.DailyNewLimit != 3+i || len(learn.Items) != home.LearnRemaining {
			t.Fatal(learn.Deck)
		}
		for _, item := range learn.Items {
			if item.Word.ID == words[0] || item.Word.ID == words[1] {
				t.Fatal("learned word in learn queue")
			}
		}
		review := get[interfaceshttpstudy.ReviewSessionResult](t, c, "review/session?"+forged)
		if review.TodayReviewed != 1+i || len(review.Items) != 0 {
			t.Fatal(review.TodayReviewed)
		}
		favorites := get[interfaceshttpstudy.WordListResult](t, c, "words?filter=favorites&"+forged)
		if favorites.Total != 1 || len(favorites.Items) != 1 || favorites.Items[0].ID != words[i] {
			t.Fatal("wrong favorite")
		}
		learned := get[interfaceshttpstudy.WordListResult](t, c, "words?filter=learned&"+forged)
		if learned.Total != 2 || len(learned.Items) != 2 {
			t.Fatal(learned.Total)
		}
		for _, w := range learned.Items {
			want := 2
			if i == 0 && w.ID == words[1] {
				want = 1
			}
			if w.Reps != want || w.IsFavorite != (w.ID == words[i]) {
				t.Fatal(w.ID, w.Reps, w.IsFavorite)
			}
		}
		stats := get[interfaceshttpstudy.StatsResult](t, c, "stats?"+forged)
		if stats.Totals != (interfaceshttpstudy.Totals{Learned: 2, Favorites: 1}) || len(stats.Checkins) != 1 || stats.Checkins[0].LearnedCount != 2 || stats.Checkins[0].ReviewedCount != 1+i {
			t.Fatal(stats)
		}
	})
}

func (c client) pack(t *testing.T, path, ifNoneMatch, wantTag string, status int) []byte {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, c.server.URL+"/api/"+path+"/pack", nil)
	check(t, err)
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("If-None-Match", ifNoneMatch)
	res, err := c.server.Client().Do(req)
	check(t, err)
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(res.Body)
	check(t, err)
	if res.StatusCode != status || res.Header.Get("ETag") != wantTag || res.Header.Get("Cache-Control") != "private, no-cache" || (status == 304 && len(data) > 0) {
		t.Fatal(res.StatusCode, res.Header, len(data))
	}
	return data
}

func TestCustomDeckLifecycleAndIsolation(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	home := get[interfaceshttpstudy.HomeSummary](t, a, "home")
	public := fmt.Sprintf("decks/%d", home.ActiveDeck.ID)
	if !home.ActiveDeck.IsPublic || home.ActiveDeck.Series != "frequency-dutch" || home.ActiveDeck.Level != "b1-b2" || home.ActiveDeck.ContentVersion != 1 {
		t.Fatal(home)
	}
	a.request(t, "DELETE", public+"/shelf", "", 200, new(map[string]bool))
	after := get[interfaceshttpstudy.HomeSummary](t, a, "home")
	if after.ActiveDeck.ID == home.ActiveDeck.ID || after.SessionVersion != home.SessionVersion+1 {
		t.Fatal(after)
	}
	a.request(t, "DELETE", public, "", 404, nil)
	a.request(t, "POST", public+"/words", `{"word_id":1}`, 404, nil)
	a.request(t, "DELETE", public+"/words/1", "", 404, nil)
	var deck interfaceshttpstudy.DeckSummary
	a.request(t, "POST", "decks", `{"name":"  My deck ","description":" Notes "}`, 201, &deck)
	if !deck.InShelf || deck.IsActive || deck.IsPublic || deck.ContentVersion != 1 || deck.Name != "My deck" || deck.Description != "Notes" || deck.SourceType != "user" || deck.Series != "user-custom" || deck.Level != "mixed" || !strings.HasPrefix(deck.Slug, fmt.Sprintf("user-%d-", a.id)) {
		t.Fatal(deck)
	}
	base := fmt.Sprintf("decks/%d", deck.ID)
	filter := fmt.Sprintf("deck_id=%d", deck.ID)
	tag := func(v int) string { return fmt.Sprintf(`"deck-%d-v%d"`, deck.ID, v) }
	a.request(t, "DELETE", base+"/shelf", "", 400, nil)
	a.request(t, "POST", base+"/words", `{"word_id":9223372036854775807}`, 404, nil)
	for _, tc := range []struct{ method, path, body string }{
		{"GET", base + "/pack", ""}, {"GET", "review/queue?" + filter, ""}, {"GET", "review/session?" + filter, ""}, {"GET", "words?filter=learned&" + filter, ""},
		{"PATCH", base + "/settings", `{"is_active":true}`}, {"POST", base + "/words", `{"word_id":1}`}, {"DELETE", base + "/words/1", ""}, {"DELETE", base + "/shelf", ""}, {"DELETE", base, ""},
	} {
		b.request(t, tc.method, tc.path, tc.body, 404, nil)
	}
	if len(get[interfaceshttpstudy.DeckList](t, b, "decks").Decks) != 6 || len(get[interfaceshttpstudy.PacksManifest](t, b, "packs/manifest").Packs) != 6 {
		t.Fatal("private deck exposed")
	}
	var empty interfaceshttpstudy.DeckPack
	check(t, json.Unmarshal(a.pack(t, base, "", tag(1), 200), &empty))
	if empty.WordIDs == nil || empty.Words == nil || empty.Sections == nil || len(empty.Words) != 0 {
		t.Fatal(empty)
	}
	for _, header := range []string{tag(1), `"other", W/` + tag(1), "*"} {
		a.pack(t, base, header, tag(1), 304)
	}
	items := get[interfaceshttpstudy.LearnSessionResult](t, a, "learn/session").Items
	first, second := items[1].Word.ID, items[0].Word.ID
	edit := func(method string, id int64, section string, want int) {
		t.Helper()
		path, body := base+"/words", fmt.Sprintf(`{"word_id":%d,"section":%q}`, id, section)
		if method == "DELETE" {
			path += fmt.Sprintf("/%d", id)
			body = ""
		}
		var result interfaceshttpstudy.DeckWordResult
		a.request(t, method, path, body, 200, &result)
		if result.DeckID != deck.ID || result.WordID != id || result.ContentVersion != want {
			t.Fatal(result)
		}
	}
	edit("POST", first, "A", 2)
	edit("POST", second, "", 3)
	edit("POST", first, " Chapter 1 ", 4)
	edit("POST", first, "Chapter 1", 4)
	raw := a.pack(t, base, tag(1), tag(4), 200)
	var pack interfaceshttpstudy.DeckPack
	check(t, json.Unmarshal(raw, &pack))
	if pack.SchemaVersion != 1 || pack.Slug != deck.Slug || pack.ContentVersion != 4 || pack.DeckID != deck.ID || !slices.Equal(pack.WordIDs, []int64{first, second}) || len(pack.Sections) != 1 || pack.Sections[fmt.Sprint(first)] != "Chapter 1" || len(pack.Words) != 2 || pack.Words[0].ID != first {
		t.Fatal(pack)
	}
	var fields struct{ Words []map[string]json.RawMessage }
	check(t, json.Unmarshal(raw, &fields))
	for _, w := range fields.Words {
		if len(w) != 18 {
			t.Fatal(w)
		}
		for _, key := range strings.Fields("id lemma syllables variants is_reflexive ipa pos poses article plural conjugations senses examples collocations derivatives morphology synonyms audio_word_url") {
			if w[key] == nil {
				t.Fatal(key)
			}
		}
	}
	edit("DELETE", first, "", 5)
	edit("DELETE", first, "", 5)
	a.pack(t, base, tag(4), tag(5), 200)
	var active interfaceshttpstudy.DeckSummary
	a.request(t, "PATCH", base+"/settings", `{"is_active":true}`, 200, &active)
	if !active.IsActive || active.TotalWords != 1 || active.ContentVersion != 5 {
		t.Fatal(active)
	}
	for range 2 {
		var removed map[string]bool
		a.request(t, "DELETE", public+"/shelf", "", 200, &removed)
		if !removed["removed"] {
			t.Fatal(removed)
		}
	}
	for _, d := range get[interfaceshttpstudy.DeckList](t, a, "decks").Decks {
		if d.ID == home.ActiveDeck.ID && (d.InShelf || d.SourceType != "anki") {
			t.Fatal(d)
		}
	}
	var deleted map[string]bool
	a.request(t, "DELETE", base, "", 200, &deleted)
	if !deleted["deleted"] || get[interfaceshttpstudy.HomeSummary](t, a, "home").ActiveDeck.ID != home.ActiveDeck.ID {
		t.Fatal(deleted)
	}
	a.request(t, "GET", base+"/pack", "", 404, nil)
}

func TestManifestFiles(t *testing.T) {
	a := start(t, true).register(t, rand.Text())
	var custom interfaceshttpstudy.DeckSummary
	a.request(t, "POST", "decks", `{"name":"Private","level":"a2"}`, 201, &custom)
	write := func(name, body string) {
		t.Helper()
		check(t, os.WriteFile(filepath.Join(a.packsDir, name), []byte(body), 0600))
	}
	write("dutch-general.v1.json", "{}")
	write("dutch-core.v1.json", "{}")
	write(custom.Slug+".v1.json", "{}")
	digest := strings.Repeat("a", 64)
	write("manifest.json", fmt.Sprintf(`{"packs":[{"slug":"dutch-general","content_version":1,"sha256":%q,"bytes":2},{"slug":"dutch-core","content_version":2,"sha256":"stale","bytes":3}]}`, digest))
	outside := filepath.Join(t.TempDir(), "outside")
	check(t, os.WriteFile(outside, []byte("{}"), 0600))
	check(t, os.Symlink(outside, filepath.Join(a.packsDir, "dutch-web.v1.json")))
	check(t, os.Mkdir(filepath.Join(a.packsDir, "dutch-fiction.v1.json"), 0700))
	packs := get[interfaceshttpstudy.PacksManifest](t, a, "packs/manifest").Packs
	if len(packs) != 7 || packs[6].DeckID != custom.ID || packs[6].IsPublic {
		t.Fatal(packs)
	}
	for i, p := range packs {
		if i > 0 && p.IsPublic && packs[i-1].DeckID >= p.DeckID {
			t.Fatal(p)
		}
		switch p.Slug {
		case "dutch-general":
			if p.PackURL != "/packs/dutch-general.v1.json" || p.SHA256 != digest || p.Bytes == nil || *p.Bytes != 2 || p.WordCount < 1 {
				t.Fatal(p)
			}
		case "dutch-core":
			if p.PackURL != "/packs/dutch-core.v1.json" || p.SHA256 != "" || p.Bytes != nil {
				t.Fatal(p)
			}
		default:
			if p.PackURL != fmt.Sprintf("/api/decks/%d/pack", p.DeckID) || p.Bytes != nil || p.SHA256 != "" {
				t.Fatal(p)
			}
		}
	}
}

func TestManifestPackIdentityChecks(t *testing.T) {
	a := start(t, true).register(t, rand.Text())
	var dbIdentity string
	check(t, a.pool.QueryRow(t.Context(), `SELECT encode(sha256(convert_to(jsonb_build_array(
		(SELECT jsonb_agg(jsonb_build_array(id, slug, content_version) ORDER BY id) FROM decks WHERE is_public AND owner_user_id IS NULL),
		(SELECT jsonb_agg(jsonb_build_array(id, lemma) ORDER BY id) FROM words)
	)::text, 'UTF8')), 'hex')`).Scan(&dbIdentity))
	var generalID, generalWords int
	for _, p := range get[interfaceshttpstudy.PacksManifest](t, a, "packs/manifest").Packs {
		if p.Slug == "dutch-general" {
			generalID, generalWords = int(p.DeckID), p.WordCount
		}
	}
	check(t, os.WriteFile(filepath.Join(a.packsDir, "dutch-general.v1.json"), []byte("{}"), 0600))
	writeManifest := func(identity string, deckID, wordCount, size int) {
		t.Helper()
		body := fmt.Sprintf(`{"pack_identity":%q,"packs":[{"deck_id":%d,"slug":"dutch-general","content_version":1,"word_count":%d,"sha256":%q,"bytes":%d}]}`,
			identity, deckID, wordCount, strings.Repeat("b", 64), size)
		check(t, os.WriteFile(filepath.Join(a.packsDir, "manifest.json"), []byte(body), 0600))
	}
	generalURL := func() string {
		for _, p := range get[interfaceshttpstudy.PacksManifest](t, a, "packs/manifest").Packs {
			if p.Slug == "dutch-general" {
				return p.PackURL
			}
		}
		return ""
	}
	writeManifest(dbIdentity, generalID, generalWords, 2)
	if got := generalURL(); got != "/packs/dutch-general.v1.json" {
		t.Fatalf("got %s on valid manifest", got)
	}
	for name, tc := range map[string]struct {
		id              string
		deck, wc, bytes int
	}{
		"identity": {"wrong-identity", generalID, generalWords, 2},
		"deck_id":  {dbIdentity, generalID + 999, generalWords, 2},
		"words":    {dbIdentity, generalID, generalWords + 1, 2},
		"bytes":    {dbIdentity, generalID, generalWords, 99},
	} {
		writeManifest(tc.id, tc.deck, tc.wc, tc.bytes)
		if got, want := generalURL(), fmt.Sprintf("/api/decks/%d/pack", generalID); got != want {
			t.Fatalf("%s mismatch: got %s, want %s", name, got, want)
		}
	}
}

func TestSyncPullAndReviewQueue(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	learn := get[interfaceshttpstudy.LearnSessionResult](t, a, "learn/session")
	id, other := learn.Items[0].Word.ID, learn.Items[1].Word.ID
	var grad, duplicate interfaceshttpstudy.GraduateResult
	body := graduationBody(learn, id, false)
	a.key = rand.Text()
	a.request(t, "POST", "learn/graduate", body, 200, &grad)
	a.key = rand.Text()
	a.request(t, "POST", "learn/graduate", body, 200, &duplicate)
	if grad.SyncSeq <= 0 || duplicate.SyncSeq != grad.SyncSeq || !duplicate.AlreadyGraduated {
		t.Fatal(grad, duplicate)
	}
	var flags interfaceshttpstudy.WordFlagsResult
	a.request(t, "PATCH", fmt.Sprintf("words/%d/flags", other), `{"is_favorite":true}`, 200, &flags)
	if flags.SyncSeq <= grad.SyncSeq {
		t.Fatal(flags)
	}
	first := get[interfaceshttpstudy.PullResult](t, a, "sync/pull?since_seq=0&limit=1")
	if first.ServerTime.IsZero() || len(first.Items) != 1 || first.Items[0].WordID != id || !first.HasMore || first.NextSeq != grad.SyncSeq {
		t.Fatal(first)
	}
	second := get[interfaceshttpstudy.PullResult](t, a, fmt.Sprintf("sync/pull?since_seq=%d&limit=1", first.NextSeq))
	if second.HasMore || second.NextSeq != flags.SyncSeq || len(second.Items) != 1 || !second.Items[0].IsFavorite || second.Items[0].DueAt != nil || second.Items[0].WordID != other || second.Items[0].UpdatedAt.IsZero() {
		t.Fatal(second)
	}
	empty := get[interfaceshttpstudy.PullResult](t, a, fmt.Sprintf("sync/pull?since_seq=%d", second.NextSeq))
	if empty.HasMore || empty.NextSeq != second.NextSeq || empty.Items == nil || len(empty.Items) != 0 {
		t.Fatal(empty)
	}
	isolated := get[interfaceshttpstudy.PullResult](t, b, fmt.Sprintf("sync/pull?user_id=%d", a.id))
	if isolated.Items == nil || len(isolated.Items) != 0 || isolated.NextSeq != 0 {
		t.Fatal(isolated)
	}
	a.due(t, id)
	since := flags.SyncSeq
	for _, rating := range []string{"again", "again", "good"} {
		filter := fmt.Sprintf("?deck_id=%d", learn.Deck.ID)
		full := get[interfaceshttpstudy.ReviewSessionResult](t, a, "review/session"+filter)
		raw := get[json.RawMessage](t, a, "review/queue"+filter)
		var queue interfaceshttpstudy.ReviewQueueResult
		check(t, json.Unmarshal(raw, &queue))
		if strings.Contains(string(raw), `"word"`) || strings.Contains(string(raw), `"lemma"`) || len(queue.Items) != 1 || len(full.Items) != 1 ||
			queue.Items[0].ScheduleVersion != full.Items[0].ScheduleVersion || queue.Items[0].WordID != full.Items[0].Word.ID || queue.TodayReviewed != full.TodayReviewed {
			t.Fatal(string(raw))
		}
		q, f := queue.Items[0].Intervals, full.Items[0].Intervals
		for _, pair := range [][2]interfaceshttpstudy.IntervalPreview{{q.Again, f.Again}, {q.Hard, f.Hard}, {q.Good, f.Good}} {
			if pair[0].IntervalSeconds != pair[1].IntervalSeconds || pair[0].Label != pair[1].Label || pair[0].DueAt.Sub(pair[1].DueAt).Abs() > time.Minute {
				t.Fatal(pair)
			}
		}
		var result interfaceshttpstudy.ReviewResult
		a.key = rand.Text()
		a.request(t, "POST", "review/submit", ratingBody(id, rating, queue.Items[0].ScheduleVersion), 200, &result)
		page := get[interfaceshttpstudy.PullResult](t, a, fmt.Sprintf("sync/pull?since_seq=%d", since))
		if result.ScheduleVersion != queue.Items[0].ScheduleVersion+1 || page.Items[0].ScheduleVersion != result.ScheduleVersion || result.SyncSeq <= since || page.NextSeq != result.SyncSeq || len(page.Items) != 1 || page.Items[0].SyncSeq != result.SyncSeq || page.Items[0].Reps != result.Reps || page.Items[0].Lapses != result.Lapses {
			t.Fatal(page, result)
		}
		since = result.SyncSeq
	}
	var repeat interfaceshttpstudy.ReviewResult
	a.key = rand.Text()
	a.request(t, "POST", "review/submit", ratingBody(id, "good", 4), 200, &repeat)
	if !repeat.AlreadyReviewed || repeat.SyncSeq != since {
		t.Fatal(repeat)
	}
	if items := get[interfaceshttpstudy.ReviewQueueResult](t, a, "review/queue").Items; items == nil || len(items) != 0 {
		t.Fatal(items)
	}
}

func TestDictionaryAndExport(t *testing.T) {
	c := start(t, true)
	for _, path := range []string{"dictionary/search?q=eten", "export", "lookup?word=eten"} {
		c.request(t, "GET", path, "", 401, nil)
	}
	a, b := c.register(t, rand.Text()), c.register(t, rand.Text())
	for _, args := range []string{"", "q=", "q=a&q=b", "q=a&limit=1&limit=2", "q=a&user_id=1", "q=%ff", "q=%00", "q=%09a", "q=" + strings.Repeat("x", 65), "q=a&limit=", "q=a&limit=0", "q=a&limit=31", "q=a&limit=x", "q=a&bad=%xx"} {
		a.request(t, "GET", "dictionary/search?"+args, "", 400, nil)
	}
	for _, args := range []string{"scope=bad", "scope=all&scope=notes", "user_id=1", "scope=all&bad=%xx"} {
		a.request(t, "GET", "export?"+args, "", 400, nil)
	}
	empty := get[interfaceshttpdictionary.SearchResult](t, a, "dictionary/search?q=zzzzzzzz")
	if empty.Items == nil || len(empty.Items) != 0 {
		t.Fatal(empty)
	}
	hits := get[interfaceshttpdictionary.SearchResult](t, a, "dictionary/search?q=Liepen!&limit=2")
	if hits.Query != "Liepen" || len(hits.Items) != 2 || hits.Items[0].Lemma != "liepen" || hits.Items[0].MatchedForm != nil || hits.Items[1].Lemma != "lopen" || hits.Items[1].MatchedForm == nil || *hits.Items[1].MatchedForm != "Liepen" || hits.Items[1].EN != "to walk" {
		t.Fatal(hits)
	}
	_, err := c.pool.Exec(t.Context(), `INSERT INTO user_progress(user_id,word_id,is_favorite) SELECT $1,id,true FROM words WHERE lemma='eten'`, a.id)
	check(t, err)
	for _, u := range []client{a, b} {
		entry := get[interfaceshttpdictionary.Result](t, u, "lookup?word=eten")
		if entry.IsFavorite == nil || *entry.IsFavorite != (u.id == a.id) {
			t.Fatal(entry)
		}
		if get[interfaceshttpdictionary.Result](t, u, "lookup?word=liepen").IsFavorite != nil {
			t.Fatal("dictionary-only favorite")
		}
	}
	for _, scope := range []string{"", "all", "favorites", "learned", "mastered", "sentences", "notes"} {
		data := get[interfaceshttpstudy.ExportResult](t, b, "export?scope="+scope)
		if data.Words == nil || data.Notes == nil || data.Sentences == nil || len(data.Words)+len(data.Notes)+len(data.Sentences) != 0 || data.ExportedAt.IsZero() || data.ExportedAt.Location() != time.UTC {
			t.Fatal(data)
		}
	}
	raw := get[json.RawMessage](t, a, "export")
	var data interfaceshttpstudy.ExportResult
	check(t, json.Unmarshal(raw, &data))
	if !bytes.Contains(raw, []byte(`"truncated":false`)) || strings.Contains(string(raw), "user_id") || strings.Contains(string(raw), "email") || data.Scope != "all" || len(data.Words) != 1 || !data.Words[0].IsFavorite || data.Words[0].Lemma != "eten" {
		t.Fatal(string(raw))
	}
}

func testPNG(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	check(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4))))
	return buf.Bytes()
}

func multipartCapture(t *testing.T, c client, fields [][2]string, fileField string, fileData []byte, want int) []byte {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if fileField != "" {
		part, err := form.CreateFormFile(fileField, "photo.png")
		check(t, err)
		_, err = part.Write(fileData)
		check(t, err)
	}
	for _, field := range fields {
		check(t, form.WriteField(field[0], field[1]))
	}
	check(t, form.Close())
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, c.server.URL+"/api/captures/enhance", &body)
	check(t, err)
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	res, err := c.server.Client().Do(req)
	check(t, err)
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(res.Body)
	check(t, err)
	if res.StatusCode != want {
		t.Fatalf("multipart capture: got %d %s, want %d", res.StatusCode, data, want)
	}
	return data
}

func assertJSONKeys(t *testing.T, object map[string]json.RawMessage, want ...string) {
	t.Helper()
	got := make([]string, 0, len(object))
	for key := range object {
		got = append(got, key)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("JSON keys %v, want %v", got, want)
	}
}

func TestAuthRateLimits(t *testing.T) {
	c := start(t, false)
	post := func(c client, path, email string, attempt, want int) {
		t.Helper()
		body := fmt.Sprintf(`{"email":%q,"password":%q}`, email, strings.Repeat("x", 73))
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, c.server.URL+"/api/auth/"+path, strings.NewReader(body))
		check(t, err)
		req.Header.Set("X-Forwarded-For", fmt.Sprintf("192.0.2.%d", attempt))
		res, err := c.server.Client().Do(req)
		check(t, err)
		defer func() { _ = res.Body.Close() }()
		if res.StatusCode != want || want == 429 && res.Header.Get("Retry-After") == "" {
			t.Fatal(path, attempt, res.StatusCode, res.Header)
		}
	}
	for i := range 10 {
		post(c, "login", " User@example.invalid ", i, 401)
	}
	post(c, "login", "user@EXAMPLE.invalid", 11, 429)
	for i := range 9 {
		post(c, "login", fmt.Sprintf("test%d@example.invalid", i), 12+i, 401)
	}
	post(c, "login", "unique@example.invalid", 21, 429)
	for i := range 10 {
		post(c, "register", "", i, 403)
	}
	post(c, "register", "", 11, 429)
	post(start(t, false), "login", "user@example.invalid", 1, 401)
}

type deadlineVision struct {
	onAnalyze chan func()
	remaining chan time.Duration
}

func (*deadlineVision) Enabled() bool { return true }
func (v *deadlineVision) Analyze(ctx context.Context, _ []byte) (d.Analysis, error) {
	deadline, _ := ctx.Deadline()
	v.remaining <- time.Until(deadline)
	select {
	case fn := <-v.onAnalyze:
		fn()
	default:
	}
	return d.Analysis{Category: "other", Text: "fiets"}, nil
}

func TestRequiredStudyHeadersAndVersions(t *testing.T) {
	c := start(t, true).register(t, rand.Text())
	learn := get[interfaceshttpstudy.LearnSessionResult](t, c, "learn/session")
	id := learn.Items[0].Word.ID
	for path, body := range map[string]string{
		"learn/graduate":         graduationBody(learn, id, false),
		"review/submit":          ratingBody(id, "good", 0),
		"practice/sprint/finish": `{"total":2,"correct":1,"duration_ms":1000}`,
	} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, c.server.URL+"/api/"+path, strings.NewReader(body))
		check(t, err)
		req.Header.Set("Authorization", "Bearer "+c.token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Add("Idempotency-Key", "one")
		req.Header.Add("Idempotency-Key", "two")
		res, err := c.server.Client().Do(req)
		check(t, err)
		check(t, res.Body.Close())
		if res.StatusCode != http.StatusBadRequest {
			t.Fatal(path, res.StatusCode)
		}
	}
	c.key = rand.Text()
	for _, body := range []string{`{"word_id":1,"had_errors":false,"deck_id":1}`, `{"word_id":1,"had_errors":false,"session_version":1}`, `{"word_id":1,"deck_id":1,"session_version":1}`} {
		c.request(t, "POST", "learn/graduate", body, 400, nil)
	}
	for _, body := range []string{`{"word_id":1,"rating":"good"}`, ratingBody(id, "good", -1), `{"word_id":1,"rating":"good","schedule_version":null}`} {
		c.request(t, "POST", "review/submit", body, 400, nil)
	}
	c.request(t, "POST", "review/submit", ratingBody(id, "good", 0), 409, nil)
}

func TestCaptureEndpoints(t *testing.T) {
	pool := testPool(t)
	v := &deadlineVision{remaining: make(chan time.Duration, 2)}
	server := startWithCaptures(t, true, pool, a.New(captures.New(pool), images.SanitizeImage, v, 1, time.UTC))
	server.request(t, "GET", "captures/capabilities", "", 401, nil)
	server.request(t, "POST", "captures/match", "", 401, nil)
	server.request(t, "POST", "captures/enhance", "", 401, nil)
	c := server.register(t, rand.Text())
	other := server.register(t, rand.Text())
	photo := testPNG(t)
	multipartCapture(t, c, nil, "image", nil, 400)
	multipartCapture(t, c, nil, "other", photo, 400)
	multipartCapture(t, c, nil, "image", []byte("bad"), 400)
	multipartCapture(t, c, nil, "image", make([]byte, 5<<20+1), 413)
	multipartCapture(t, c, [][2]string{{"user_id", "1"}}, "image", photo, 400)
	for _, body := range []string{`{"user_id":1}`, `{"lemmas":[{"lemma":""}]}`, `{"text":"` + strings.Repeat("x", 4001) + `"}`} {
		c.request(t, "POST", "captures/match", body, 400, nil)
	}
	var matches struct{ Words []dto.CaptureWord }
	c.request(t, "POST", "captures/match", `{"text":"kinderen opgebeld","lemmas":[{"lemma":"Fiets","surface_form":"Fiets"}]}`, 200, &matches)
	if len(matches.Words) != 3 || matches.Words[0].Lemma != "fiets" || matches.Words[1].Lemma != "opbellen" || matches.Words[2].WordID != nil || matches.Words[2].Lemma != "kind" {
		t.Fatal(matches)
	}
	caps := get[map[string]any](t, c, "captures/capabilities")
	if caps["vision_enabled"] != true || caps["remaining_today"] != float64(1) {
		t.Fatal(caps)
	}
	var result map[string]json.RawMessage
	check(t, json.Unmarshal(multipartCapture(t, c, nil, "image", photo, 200), &result))
	assertJSONKeys(t, result, "category", "extracted_text", "context", "words")
	if !bytes.Contains(result["words"], []byte("fiets")) {
		t.Fatal(string(result["words"]))
	}
	if left := <-v.remaining; left <= 30*time.Second || left > 40*time.Second {
		t.Fatal(left)
	}
	multipartCapture(t, c, nil, "image", photo, 429)
	if get[map[string]any](t, other, "captures/capabilities")["remaining_today"] != float64(1) {
		t.Fatal("shared quota")
	}
	for range 56 {
		c.request(t, "POST", "captures/match", "{}", 200, &matches)
	}
	c.request(t, "POST", "captures/match", "{}", 429, nil)
	other.request(t, "POST", "captures/match", "{}", 200, &matches)
}

func TestCaptureDisabledVision(t *testing.T) {
	pool := testPool(t)
	c := startWithCaptures(t, true, pool, a.New(captures.New(pool), images.SanitizeImage, images.NoopVisionClient{}, 1, time.UTC)).register(t, rand.Text())
	multipartCapture(t, c, nil, "image", testPNG(t), 503)
	var n int
	check(t, pool.QueryRow(t.Context(), "SELECT count(*) FROM capture_daily_usage WHERE user_id=$1", c.id).Scan(&n))
	if n != 0 {
		t.Fatal(n)
	}
}
