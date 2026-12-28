package interfaceshttprouter_test

import (
	"context"
	"crypto/rand"
	"fmt"
	"strings"
	"testing"
	"time"

	app "thoth/backend/internal/application/studio"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/testdb"
)

func TestStudioRoutes(t *testing.T) {
	pool := testdb.Fresh(t)
	_, err := pool.Exec(t.Context(), `
 INSERT INTO decks (slug,name) VALUES ('public','Public');
 INSERT INTO words(lemma,senses,examples) VALUES ('huis','[{"en":"house"}]','[]');
 INSERT INTO dict_entries(lemma,pos,article,entries) VALUES ('maatregel','noun','de','[{"pos":"noun","senses":["measure"]}]');
 INSERT INTO dict_forms(form,lemma) VALUES ('maatregelen','maatregel');
 INSERT INTO studio_media_items(source,external_id,channel,title,url,published_at) VALUES
 ('nos_news','1','tech','20% lager','https://nos.nl/l/1','2026-11-30 23:30:00+00'),
 ('nos_news','2','tech','Ook lager','https://nos.nl/l/2','2026-11-30 23:30:00+00');`)
	check(t, err)
	server := startWithPool(t, true, pool)
	a, b := server.register(t, rand.Text()), server.register(t, rand.Text())
	const list = "studio/items?source=nos_news"
	for _, param := range []string{"status=", "limit=0", "limit=51", "source=nos_mt", "month=2026-13", "cursor=oops", "user_id=1", "q=a&q=b"} {
		a.request(t, "GET", list+"&"+param, "", 400, nil)
	}
	type page struct {
		Items []struct {
			ID       int64
			Progress struct{ Status string }
		}
		Next *string `json:"next_cursor"`
	}
	first := get[page](t, a, list+"&month=2026-12&channel=TECH&limit=1")
	if first.Next == nil || len(first.Items) != 1 || first.Items[0].ID != 2 {
		t.Fatal(first)
	}
	second := get[page](t, a, list+"&cursor="+*first.Next+"&limit=1")
	if second.Next != nil || len(second.Items) != 1 || second.Items[0].ID != 1 {
		t.Fatal(second)
	}
	if p := get[page](t, a, list+"&q=%25"); len(p.Items) != 1 || p.Items[0].ID != 1 {
		t.Fatal(p)
	}
	a.request(t, "PUT", "studio/items/2/progress", `{"status":"done","scroll_ratio":1}`, 200, &map[string]any{})
	a.request(t, "PUT", "studio/items/2/progress", `{"status":"done","scroll_ratio":1.1}`, 400, nil)
	a.request(t, "PUT", "studio/items/999/progress", `{"status":"done"}`, 404, nil)
	if len(get[page](t, a, list+"&status=unread").Items) != 1 || len(get[page](t, b, list+"&status=unread").Items) != 2 {
		t.Fatal("progress crossed accounts")
	}
	a.request(t, "POST", "studio/fetch-url", `{"url":"https://localhost/l/1"}`, 400, nil)
	for _, raw := range []string{"https://127.0.0.1/watch?v=Abcd1234-xy", "https://10.0.0.1/Abcd1234-xy", "https://youtube.com.invalid/watch?v=Abcd1234-xy"} {
		a.request(t, "POST", "studio/fetch-url", fmt.Sprintf(`{"url":%q}`, raw), 400, nil)
	}
	a.request(t, "GET", "studio/items/999/content", "", 404, nil)
	for range 19 {
		a.request(t, "GET", "studio/items/999/content", "", 404, nil)
	}
	a.request(t, "GET", "studio/items/999/content", "", 429, nil)
	b.request(t, "GET", "studio/items/999/content", "", 404, nil)
	_, err = pool.Exec(t.Context(), `INSERT INTO user_progress (user_id,word_id,lapses) VALUES ($1,1,2)`, a.id)
	check(t, err)
	type highlights struct {
		Items map[string]struct{ Lapses int }
	}
	if get[highlights](t, a, "studio/vocab-highlights").Items["huis"].Lapses != 2 || len(get[highlights](t, b, "studio/vocab-highlights").Items) != 0 {
		t.Fatal("incorrect highlight projection")
	}
	const promote = "words/promote"
	a.request(t, "POST", promote, `{"lemma":"unknown"}`, 404, nil)
	a.request(t, "POST", promote, `{"lemma":"huis","deck_id":1}`, 403, nil)
	a.request(t, "POST", promote, `{"lemma":"huis","context_sentence":{"nl":"ja","source_url":"javascript:alert()"}}`, 400, nil)
	a.key = strings.Repeat("x", 129)
	a.request(t, "POST", promote, `{"lemma":"huis"}`, 400, nil)
	a.key = "studio"
	const body = `{"lemma":"maatregelen","context_sentence":{"nl":"Een maatregel.","source_title":"Nieuws","source_url":"https://nos.nl/l/1"}}`
	var result struct {
		Word struct {
			ID                int64
			Source, Lemma, EN string
		}
		Deck    int64 `json:"deck_id"`
		Created bool
		Added   bool `json:"added_to_deck"`
	}
	a.request(t, "POST", promote, body, 201, &result)
	if !result.Created || !result.Added || result.Word.Source != "promoted" || result.Word.EN != "measure" || result.Word.Lemma != "maatregel" {
		t.Fatal(result)
	}
	a.request(t, "POST", promote, body, 200, &result)
	if result.Created || result.Added {
		t.Fatal(result)
	}
	b.request(t, "POST", promote, fmt.Sprintf(`{"lemma":"huis","deck_id":%d}`, result.Deck), 404, nil)
	a.request(t, "POST", promote, `{"lemma":"Huis"}`, 200, &result)
	if result.Word.Source != "curated" || result.Word.EN != "house" || !result.Added {
		t.Fatal(result)
	}
	a.request(t, "POST", "sentences", `{"nl":"Nog een.","source_type":"studio","source_title":" Nieuws ","source_url":" https://nos.nl/l/1 "}`, 201, &map[string]any{})
	for path, field := range map[string]string{"sentences": "items", "export": "sentences"} {
		data := get[map[string]any](t, a, path)
		items := data[field].([]any)
		if len(items) != 2 {
			t.Fatal(items)
		}
		for _, item := range items {
			v := item.(map[string]any)
			if v["source_type"] != "studio" || v["source_title"] != "Nieuws" || v["source_url"] != "https://nos.nl/l/1" {
				t.Fatal(v)
			}
		}
	}
}

type videoFetcher struct{ app.Fetcher }

func (videoFetcher) Media(_ context.Context, raw string) (d.Item, d.Content, error) {
	id := "Abcd1234-xy"
	if raw == "https://youtu.be/Curated1234" {
		id = "Curated1234"
	}
	return d.Item{Source: "nos_mt", Channel: "Unsaved", ExternalID: id, YouTubeID: &id, Title: "Video", URL: "https://www.youtube.com/watch?v=" + id, PublishedAt: time.Now()}, d.Content{}, nil
}

func TestStudioVideoImport(t *testing.T) {
	pool := testdb.Fresh(t)
	_, err := pool.Exec(t.Context(), `INSERT INTO studio_media_items(source,external_id,channel,title,url,published_at,youtube_id) VALUES ('nos_mt','Curated1234','nos_mt','Nieuws','https://www.youtube.com/watch?v=Curated1234',now(),'Curated1234')`)
	check(t, err)
	c := startWithServices(t, true, pool, nil, videoFetcher{}).register(t, rand.Text())
	var id int64
	for _, raw := range []string{"https://youtube.com/watch?v=Abcd1234-xy", "https://youtu.be/Abcd1234-xy", "https://youtu.be/Curated1234"} {
		var r struct {
			Item struct {
				ID      int64
				Channel string
			}
			Transcript *bool `json:"transcript_available"`
			Cues       []any
			Video      string `json:"youtube_id"`
		}
		c.request(t, "POST", "studio/fetch-url", fmt.Sprintf(`{"url":%q}`, raw), 200, &r)
		if r.Transcript == nil || *r.Transcript || r.Cues == nil || len(r.Cues) != 0 {
			t.Fatal(r)
		}
		if r.Video == "Curated1234" {
			if r.Item.Channel != "nos_mt" {
				t.Fatal(r)
			}
			continue
		}
		if r.Video != "Abcd1234-xy" || r.Item.Channel != "Unsaved" || id != 0 && r.Item.ID != id {
			t.Fatal(r)
		}
		id = r.Item.ID
	}
	page := get[struct{ Items []struct{ ID int64 } }](t, c, "studio/items?source=nos_mt&channel=Unsaved")
	if len(page.Items) != 1 || page.Items[0].ID != id {
		t.Fatal(page)
	}
}
