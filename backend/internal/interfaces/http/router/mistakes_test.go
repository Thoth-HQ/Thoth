package interfaceshttprouter_test

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/interfaces/http/router"
	"thoth/backend/internal/interfaces/http/study"
)

func TestPracticeHTTPValidation(t *testing.T) {
	server := start(t, true)
	for path, method := range map[string]string{"practice/attempts": "POST", "practice/mistakes": "GET", "practice/mistakes/dismiss": "POST", "practice/cloze": "GET"} {
		server.request(t, method, path, "", 401, nil)
	}
	c := server.register(t, rand.Text())
	for _, path := range []string{"practice/mistakes", "practice/cloze"} {
		for _, query := range []string{"limit=0", "limit=51", "limit=x", "limit=1&limit=2", "user_id=1", "unknown=3", "bad=%zz"} {
			c.request(t, "GET", path+"?"+query, "", 400, nil)
		}
	}
	for _, query := range []string{"source=other", "source=all&source=captures", "word_id=0", "capture_id=-1", "sentence_id=1&sentence_id=2", "sentence_id=", "capture_id=3;limit=3"} {
		c.request(t, "GET", "practice/cloze?"+query, "", 400, nil)
	}
	const attempt = "practice/attempts"
	const base = `{"target_kind":"grammar","target_key":"grammar:v2","skill":"word_order","exercise_type":"token_order","prompt_hash":"p"`
	const body = base + `,"correct":false}`
	for _, key := range []string{"", " ", strings.Repeat("x", 129)} {
		c.key = key
		c.request(t, "POST", attempt, body, 400, nil)
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, c.server.URL+"/api/"+attempt, strings.NewReader(body))
	check(t, err)
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Add("Idempotency-Key", "first")
	req.Header.Add("Idempotency-Key", "second")
	res, err := c.server.Client().Do(req)
	check(t, err)
	if err := res.Body.Close(); err != nil {
		t.Error(err)
	}
	if res.StatusCode != http.StatusBadRequest {
		t.Fatal(res.StatusCode)
	}
	c.key = "attempt"
	for _, bad := range []string{"{}", "null", body + "{}", base + "}", base + `,"correct":null}`, base + `,"correct":1}`,
		strings.Replace(body, "word_order", "invalid", 1), strings.Replace(body, "grammar:v2", " ", 1)} {
		c.request(t, "POST", attempt, bad, 400, nil)
	}
	for _, field := range []string{`"word_id":1`, `"error_code":null`, `"hint_used":null`, `"user_id":2`, `"sample_prompt":[]`, `"sample_prompt":null`, `"sample_prompt":{"bad":"\u0000"}`, `"duration_ms":null`, `"duration_ms":600001`} {
		c.request(t, "POST", attempt, base+`,"correct":false,`+field+"}", 400, nil)
	}
	c.request(t, "POST", attempt, `{"target_kind":"word","target_key":"word:missing","word_id":9223372036854775807,"skill":"article","exercise_type":"choice","prompt_hash":"p","correct":false}`, 404, nil)
	for _, bad := range []string{"{}", `{"target_id":0,"skill":"article"}`, `{"target_id":1,"skill":"other"}`, `{"target_id":1,"skill":"article","user_id":1}`} {
		c.request(t, "POST", "practice/mistakes/dismiss", bad, 400, nil)
	}
	for _, forms := range []string{"null", "[null]", "[3]", `["a\nb"]`, `["a","b","c","d","e","f","g","h","i"]`} {
		c.request(t, "POST", "sentences", `{"nl":"x","target_forms":`+forms+"}", 400, nil)
	}
	var result interfaceshttpstudy.PracticeAttemptResult
	c.request(t, "POST", attempt, strings.Replace(body, "false", "true", 1), 200, &result)
	if !result.Recorded || result.MistakeState != "" {
		t.Fatal(result)
	}
}

func TestPracticeHTTPMistakesAndMetrics(t *testing.T) {
	pool := testPool(t)
	metrics := inframetrics.New()
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, ""), infrastudy.NewProgress(pool), nil, time.UTC)
	server := client{pool: pool, server: httptest.NewServer(interfaceshttprouter.NewRouter(pool, tokens, accounts, study, nil, metrics))}
	t.Cleanup(server.server.Close)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	var id int64
	check(t, pool.QueryRow(t.Context(), "SELECT id FROM words WHERE lemma='fiets'").Scan(&id))
	const attempts = "practice/attempts"
	const mistakes = "practice/mistakes"
	body := fmt.Sprintf(`{"target_kind":"word","target_key":"word:fiets","word_id":%d,"skill":"article","exercise_type":"choice","correct":false,"error_code":"wrong_article","prompt_hash":"p1","sample_prompt":{"nl":"De fiets."},"duration_ms":200}`, id)
	a.key = "first"
	var result interfaceshttpstudy.PracticeAttemptResult
	for _, replay := range []bool{false, true} {
		a.request(t, "POST", attempts, body, 200, &result)
		if result.AlreadyRecorded != replay || !result.Recorded || result.MistakeState != "open" || result.TargetID <= 0 || result.Skill != "article" {
			t.Fatal(result)
		}
	}
	right := strings.Replace(body, "false", "true", 1)
	a.request(t, "POST", attempts, right, 409, nil)
	a.key = "second"
	a.request(t, "POST", attempts, right, 200, &result)
	if result.MistakeState != "clearing" || result.AlreadyRecorded {
		t.Fatal(result)
	}
	list := get[interfaceshttpstudy.MistakeListResult](t, a, mistakes+"?limit=1")
	if list.Total != 1 || len(list.Items) != 1 {
		t.Fatal(list)
	}
	item := list.Items[0]
	if item.TargetID != result.TargetID || item.TargetKind != "word" || item.TargetKey != "word:fiets" || item.Lemma != "fiets" ||
		item.LastPromptHash != "p1" || item.State != "clearing" || item.LapseCount != 1 || item.LastErrorCode != "wrong_article" ||
		item.AlternateExamples == nil || !strings.Contains(string(item.SamplePrompt), "De fiets.") || item.UpdatedAt.IsZero() {
		t.Fatal(item)
	}
	dismiss := fmt.Sprintf(`{"target_id":%d,"skill":"article"}`, result.TargetID)
	b.request(t, "POST", mistakes+"/dismiss", dismiss, 404, nil)
	if other := get[interfaceshttpstudy.MistakeListResult](t, b, mistakes); other.Total != 0 || other.Items == nil || len(other.Items) != 0 {
		t.Fatal(other)
	}
	if get[interfaceshttpstudy.StatsResult](t, a, "stats").Totals.Mistakes != 1 || get[interfaceshttpstudy.StatsResult](t, b, "stats").Totals.Mistakes != 0 {
		t.Fatal("mistake total scope")
	}
	var dismissed interfaceshttpstudy.DismissMistakeResult
	a.request(t, "POST", mistakes+"/dismiss", dismiss, 200, &dismissed)
	if dismissed.State != "dismissed" || dismissed.Skill != "article" || dismissed.TargetID != result.TargetID || get[interfaceshttpstudy.StatsResult](t, a, "stats").Totals.Mistakes != 0 {
		t.Fatal(dismissed)
	}
	w := httptest.NewRecorder()
	metrics.Handler().ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	if !strings.Contains(w.Body.String(), "thoth_study_events_total{event=\"practice_attempt\"} 2\n") {
		t.Fatal("expected exactly two fresh practice attempts")
	}
}

func TestPracticeHTTPCloze(t *testing.T) {
	server := start(t, true)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	var legacy map[string]json.RawMessage
	a.request(t, "POST", "sentences", `{"nl":"Geen doel."}`, 201, &legacy)
	if string(legacy["target_forms"]) != "[]" {
		t.Fatal(legacy)
	}
	var id int64
	check(t, a.pool.QueryRow(t.Context(), "SELECT id FROM words WHERE lemma='opbellen'").Scan(&id))
	var saved interfaceshttpstudy.FavoriteExample
	a.request(t, "POST", "sentences", fmt.Sprintf(`{"word_id":%d,"nl":"Ik bel je op.","target_forms":[" bel ","op","bel",""]}`, id), 201, &saved)
	if !slices.Equal(saved.TargetForms, []string{"bel", "op"}) {
		t.Fatal(saved)
	}
	page := get[interfaceshttpstudy.Page[interfaceshttpstudy.FavoriteExample]](t, a, "sentences?after_id=0")
	if len(page.Items) != 2 || !slices.Equal(page.Items[1].TargetForms, saved.TargetForms) {
		t.Fatal(page)
	}
	path := fmt.Sprintf("practice/cloze?source=sentences&sentence_id=%d&word_id=%d&limit=1", saved.ID, id)
	list := get[interfaceshttpstudy.ClozePracticeResult](t, a, path)
	if len(list.Items) != 1 {
		t.Fatal(list)
	}
	item := list.Items[0]
	if item.SourceType != "sentence" || item.SourceID != saved.ID || item.NL != saved.NL || item.PromptHash == "" || item.DegradedSingleBlank ||
		len(item.Blanks) != 2 || item.Blanks[0].Start != 3 || item.Blanks[0].End != 6 || item.Blanks[0].Answer != "bel" || item.Blanks[1].Kind != "particle" {
		t.Fatal(item)
	}
	var capture int64
	check(t, a.pool.QueryRow(t.Context(), `INSERT INTO user_captures(user_id,image_path) VALUES($1,'example.jpg') RETURNING id`, a.id).Scan(&capture))
	_, err := a.pool.Exec(t.Context(), `INSERT INTO capture_words(user_id,capture_id,lemma,word_id,surface_form,context_sentence) VALUES($1,$2,'opbellen',$3,'bel','Ik bel je op maandag op.')`, a.id, capture, id)
	check(t, err)
	capturePath := fmt.Sprintf("practice/cloze?source=captures&capture_id=%d", capture)
	list = get[interfaceshttpstudy.ClozePracticeResult](t, a, capturePath)
	if len(list.Items) != 1 || list.Items[0].SourceType != "capture" || !list.Items[0].DegradedSingleBlank || len(list.Items[0].Blanks) != 1 || list.Items[0].TargetKey != item.TargetKey {
		t.Fatal(list)
	}
	for _, url := range []string{path, capturePath, "practice/cloze?source=all"} {
		if other := get[interfaceshttpstudy.ClozePracticeResult](t, b, url); other.Items == nil || len(other.Items) != 0 {
			t.Fatal(other)
		}
	}
}
