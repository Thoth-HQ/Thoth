package interfaceshttprouter_test

import (
	"crypto/rand"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/persistence/corpus"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/interfaces/http/router"
)

func TestCorpusRoutes(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	check(t, err)
	t.Cleanup(pool.Close)
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(nil, nil, tokens, false)
	corpus := applicationcorpus.New(infracorpus.New(pool))
	server := httptest.NewServer(interfaceshttprouter.NewRouter(pool, tokens, accounts, nil, nil, corpus))
	t.Cleanup(server.Close)
	c := client{server: server, pool: pool}
	var id int64
	check(t, pool.QueryRow(t.Context(), "SELECT id FROM words WHERE lemma='opbellen'").Scan(&id))
	examples := fmt.Sprintf("words/%d/examples", id)
	for _, token := range []string{"", "invalid"} {
		c.token = token
		for _, path := range []string{"corpus/search?q=eten", examples} {
			c.request(t, "GET", path, "", 401, nil)
		}
	}
	c.token, err = tokens.Issue(domainaccount.User{ID: 1, Role: "user"})
	check(t, err)
	for _, path := range []string{
		"corpus/search", "corpus/search?q=", "corpus/search?q=%20", "corpus/search?q=a%00", "corpus/search?q=%FF",
		"corpus/search?q=" + strings.Repeat("a", 101), "corpus/search?q=eten&q=eten",
		"words/0/examples", "words/-1/examples", "words/abc/examples", examples + "?q=eten",
	} {
		c.request(t, "GET", path, "", 400, nil)
	}
	for _, params := range []string{"limit=0", "limit=-1", "limit=31", "limit=1&limit=1", "offset=201", "offset=-1", "offset=",
		"offset=0&offset=0", "register=casual", "register=all&register=all", "other=value", "limit=1.5"} {
		c.request(t, "GET", "corpus/search?q=eten&"+params, "", 400, nil)
		c.request(t, "GET", examples+"?"+params, "", 400, nil)
	}
	c.request(t, "GET", "words/9223372036854775807/examples", "", 404, nil)

	search := get[map[string]any](t, c, "corpus/search?q=+aan++het+&register=all&limit=1&offset=0")
	items, ok := search["items"].([]any)
	if !ok || len(items) != 1 || len(search) != 3 || search["query"] != "aan het" || search["has_more"] != true {
		t.Fatal(search)
	}
	item := items[0].(map[string]any)
	if len(item) != 6 || item["id"].(float64) <= 0 || item["nl"] != "Hij is aan het koken in de keuken." || item["en"] == "" || item["register"] != "spoken" || item["word_count"] != float64(8) || fmt.Sprint(item["highlights"]) != "[aan het]" {
		t.Fatal(item)
	}
	word := get[map[string]any](t, c, examples+"?register=spoken")
	items, ok = word["items"].([]any)
	if !ok || len(items) != 1 || len(word) != 4 || word["word_id"] != float64(id) || word["lemma"] != "opbellen" || word["has_more"] != false || fmt.Sprint(items[0].(map[string]any)["highlights"]) != "[bel op]" {
		t.Fatal(word)
	}
	for _, path := range []string{"corpus/search?q=xyzzy", examples + "?limit=30&offset=200"} {
		empty := get[map[string]any](t, c, path)
		items, ok := empty["items"].([]any)
		if !ok || len(items) != 0 || empty["has_more"] != false {
			t.Fatal(empty)
		}
	}
	literal := get[map[string]any](t, c, "corpus/search?q=%25")
	highlights, ok := literal["items"].([]any)[0].(map[string]any)["highlights"].([]any)
	if !ok || len(highlights) != 0 {
		t.Fatal(literal)
	}
}
