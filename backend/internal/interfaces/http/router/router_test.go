package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/account"
	"thoth/backend/internal/interfaces/http/dictionary"
	"thoth/backend/internal/interfaces/http/router"
	"thoth/backend/internal/interfaces/http/study"
)

type client struct {
	pool   *pgxpool.Pool
	server *httptest.Server
	token  string
	key    string
	email  string
	id     int64
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func start(t *testing.T, allow bool) client {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	check(t, err)
	t.Cleanup(pool.Close)
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)
	tokens := infrasecurity.NewJWTManager(rand.Text(), 7*24*time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, allow)
	study := applicationstudy.New(infrastudy.NewCatalog(pool), infrastudy.NewProgress(pool), domainsrs.New(), loc)
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return client{server: server, pool: pool}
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
	defer res.Body.Close()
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
	for _, route := range []string{"GET home", "GET decks", "PATCH decks/1/settings", "GET learn/session", "POST learn/graduate", "GET review/session", "POST review/submit", "GET words", "PATCH words/1/flags", "GET stats", "GET lookup", "GET tts/lookup"} {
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
		"lookup", "tts/lookup",
	} {
		c.request(t, "GET", path, "", 400, nil)
	}
	for _, path := range []string{"words?filter=learned&deck_id=9223372036854775807", "review/session?deck_id=9223372036854775807", "lookup?word=zzzzthothunknown"} {
		c.request(t, "GET", path, "", 404, nil)
	}
	for _, tc := range []struct {
		method, path, body string
		code               int
	}{
		{"PATCH", "decks/x/settings", `{"is_active":true}`, 400},
		{"PATCH", "words/0/flags", `{"mastered":true}`, 400},
		{"PATCH", "words/1/flags", `{"mastered":true,"user_id":999}`, 400},
		{"PATCH", "decks/1/settings", `{"daily_new_limit":0}`, 400},
		{"PATCH", "words/1/flags", "{}", 400},
		{"POST", "review/submit", `{"word_id":0,"rating":"good"}`, 400},
		{"POST", "review/submit", `{"word_id":1,"rating":"easy"}`, 400},
		{"POST", "learn/graduate", `{"word_id":-1}`, 400},
		{"POST", "learn/graduate", `{"word_id":1,"user_id":999}`, 400},
		{"POST", "learn/graduate", `{"word_id":9223372036854775807}`, 404},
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
	if settings.ID != deck || len(learn.Items) != 1 || !learn.HideArticleBeforeAnswer || len(learn.Items[0].Choices) != 4 {
		t.Fatal(settings, len(learn.Items))
	}
	id := learn.Items[0].Word.ID
	graduate := fmt.Sprintf(`{"word_id":%d,"had_errors":false}`, id)
	good := fmt.Sprintf(`{"word_id":%d,"rating":"good"}`, id)
	c.request(t, "POST", "review/submit", good, 409, nil)
	var first, repeat interfaceshttpstudy.GraduateResult
	c.request(t, "POST", "learn/graduate", graduate, 200, &first)
	c.request(t, "POST", "review/submit", good, 409, nil)
	other := learn.Items[0].Choices[0].WordID
	if other == id {
		other = learn.Items[0].Choices[1].WordID
	}
	c.request(t, "POST", "learn/graduate", fmt.Sprintf(`{"word_id":%d}`, other), 409, nil)
	c.request(t, "POST", "learn/graduate", graduate, 200, &repeat)
	if first.WordID != id || first.AlreadyGraduated || !repeat.AlreadyGraduated || !first.DueAt.After(time.Now()) || !first.DueAt.Equal(repeat.DueAt) {
		t.Fatal(first, repeat)
	}
	c.due(t, id)
	review := get[interfaceshttpstudy.ReviewSessionResult](t, c, fmt.Sprintf("review/session?deck_id=%d", deck))
	if len(review.Items) != 1 || review.Items[0].Word.ID != id || review.Items[0].Intervals.Good.IntervalSeconds <= 0 {
		t.Fatal("missing due review")
	}
	for i, body := range []string{strings.Replace(good, "good", "again", 1), good} {
		var result interfaceshttpstudy.ReviewResult
		c.request(t, "POST", "review/submit", body, 200, &result)
		if result.AlreadyReviewed || result.WordID != id || result.Reps != i+2 || !result.DueAt.After(time.Now()) {
			t.Fatal(result)
		}
		if (result.Intervals != nil) != (i == 0) {
			t.Fatal("expected intervals only for again")
		}
	}
	var duplicate interfaceshttpstudy.ReviewResult
	c.request(t, "POST", "review/submit", good, 200, &duplicate)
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
	if audio := get[interfaceshttpdictionary.AudioResult](t, c, "tts/lookup?word=eten"); !audio.Cached || !audio.Available || audio.AudioURL == "" || audio.Lemma != "eten" {
		t.Fatal(audio)
	}
}

func TestIdempotencyKey(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	items := get[interfaceshttpstudy.LearnSessionResult](t, a, "learn/session").Items
	id, other := items[0].Word.ID, items[1].Word.ID
	graduate := fmt.Sprintf(`{"word_id":%d,"had_errors":false}`, id)
	again := fmt.Sprintf(`{"word_id":%d,"rating":"again"}`, id)
	for _, invalid := range []string{strings.Repeat("x", 129), "embedded\ttab"} {
		a.key = invalid
		a.request(t, "POST", "learn/graduate", graduate, 400, nil)
		a.request(t, "POST", "review/submit", again, 400, nil)
	}
	for _, c := range []client{a, b} {
		c.key = "graduate"
		var first, replay json.RawMessage
		c.request(t, "POST", "learn/graduate", graduate, 200, &first)
		c.request(t, "POST", "learn/graduate", graduate, 200, &replay)
		if string(first) != string(replay) {
			t.Fatal("graduation response changed on replay")
		}
		c.request(t, "POST", "learn/graduate", fmt.Sprintf(`{"word_id":%d}`, other), 409, nil)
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
		other := users[1-i].id
		var deck interfaceshttpstudy.DeckSummary
		c.request(t, "PATCH", fmt.Sprintf("decks/%d/settings?user_id=%d", targets[i], other), fmt.Sprintf(`{"is_active":true,"daily_new_limit":%d,"daily_review_limit":%d}`, i+3, i+5), 200, &deck)
		if !deck.IsActive || deck.ID != targets[i] {
			t.Fatal(deck)
		}
		for j, id := range words {
			var grad interfaceshttpstudy.GraduateResult
			c.request(t, "POST", fmt.Sprintf("learn/graduate?user_id=%d", other), fmt.Sprintf(`{"word_id":%d,"had_errors":%t}`, id, i == 1), 200, &grad)
			if grad.AlreadyGraduated || grad.WordID != id || grad.Reps != 1 {
				t.Fatal(grad)
			}
			var flags interfaceshttpstudy.WordFlagsResult
			c.request(t, "PATCH", fmt.Sprintf("words/%d/flags?user_id=%d", id, other), fmt.Sprintf(`{"is_favorite":%t}`, i == j), 200, &flags)
			if flags.IsFavorite != (i == j) {
				t.Fatal(flags)
			}
		}
		c.due(t, words[i])
	})
	parallel("review", func(t *testing.T, i int, c client) {
		due := get[interfaceshttpstudy.ReviewSessionResult](t, c, fmt.Sprintf("review/session?user_id=%d", users[1-i].id))
		if due.DailyReviewLimit != 5+i || len(due.Items) != 1 || due.Items[0].Word.ID != words[i] || !due.Items[0].Word.IsFavorite {
			t.Fatal("incorrect due queue")
		}
		if i == 1 {
			c.request(t, "POST", "review/submit", fmt.Sprintf(`{"word_id":%d,"rating":"hard"}`, words[0]), 409, nil)
			c.due(t, words[0])
		}
		for j := 0; j <= i; j++ {
			var result interfaceshttpstudy.ReviewResult
			path := fmt.Sprintf("review/submit?user_id=%d", users[1-i].id)
			body := fmt.Sprintf(`{"word_id":%d,"rating":%q}`, words[j], []string{"good", "hard"}[i])
			c.request(t, "POST", path, body, 200, &result)
			if result.AlreadyReviewed || result.Reps != 2 || result.WordID != words[j] {
				t.Fatal(result)
			}
			var retry interfaceshttpstudy.ReviewResult
			c.request(t, "POST", path, body, 200, &retry)
			result.AlreadyReviewed = true
			if retry != result {
				t.Fatal(retry, result)
			}
		}
	})
	parallel("read", func(t *testing.T, i int, c client) {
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
