package interfaceshttprouter_test

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"slices"
	"testing"

	"thoth/backend/internal/interfaces/http/study"
)

func TestClozeHTTPValidation(t *testing.T) {
	server := start(t, true)
	server.request(t, "GET", "practice/cloze", "", 401, nil)
	c := server.register(t, rand.Text())
	for _, query := range []string{"limit=0", "limit=51", "limit=x", "limit=1&limit=2", "user_id=1", "unknown=3", "bad=%zz"} {
		c.request(t, "GET", "practice/cloze?"+query, "", 400, nil)
	}
	for _, query := range []string{"source=other", "source=all&source=captures", "word_id=0", "capture_id=-1", "sentence_id=1&sentence_id=2", "sentence_id=", "capture_id=3;limit=3"} {
		c.request(t, "GET", "practice/cloze?"+query, "", 400, nil)
	}
	for _, forms := range []string{"null", "[null]", "[3]", `["a\nb"]`, `["a","b","c","d","e","f","g","h","i"]`} {
		c.request(t, "POST", "sentences", `{"nl":"x","target_forms":`+forms+"}", 400, nil)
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
