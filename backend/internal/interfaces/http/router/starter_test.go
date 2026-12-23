package interfaceshttprouter_test

import (
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/admin"
	"thoth/backend/internal/infra/persistence/corpus"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/account"
	"thoth/backend/internal/interfaces/http/dictionary"
	"thoth/backend/internal/interfaces/http/router"
	"thoth/backend/internal/interfaces/http/study"
	"thoth/backend/internal/testdb"
)

func TestStarterRoutes(t *testing.T) {
	pool := testdb.Fresh(t)
	ctx := t.Context()
	_, err := infraadmin.New(pool).SeedStarter(ctx, true)
	check(t, err)
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)
	engine := domainsrs.New()
	tokens := infrasecurity.NewJWTManager(rand.Text(), time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, true).
		WithDemo(infraaccount.NewDemo(pool, engine, loc), "demo@example.invalid", 15*time.Minute)
	check(t, accounts.EnsureDemoUser(ctx))
	study := applicationstudy.New(infrastudy.NewCatalog(pool, t.TempDir()), infrastudy.NewProgress(pool), engine, loc)
	dict := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	corpus := applicationcorpus.New(infracorpus.New(pool))
	server := httptest.NewServer(interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dict, corpus))
	t.Cleanup(server.Close)
	guest := client{pool: pool, server: server}
	learner := guest.register(t, rand.Text())
	checkDeck := func(c client) {
		t.Helper()
		decks := get[interfaceshttpstudy.DeckList](t, c, "decks").Decks
		if len(decks) != 1 || decks[0].Slug != "dutch-essentials" || decks[0].Name != "Dutch Essentials" || decks[0].TotalWords != 100 || !decks[0].IsActive {
			t.Fatal(decks)
		}
	}
	home := get[interfaceshttpstudy.HomeSummary](t, learner, "home")
	if home.ActiveDeck.Slug != "dutch-essentials" || home.LearnRemaining != 20 {
		t.Fatal(home)
	}
	checkDeck(learner)
	for path, minItems := range map[string]int{"practice/articles": 10, "practice/spelling": 10, "practice/verbs": 10, "corpus/search?q=fiets": 1} {
		result := get[struct{ Items []json.RawMessage }](t, learner, path)
		if len(result.Items) < minItems {
			t.Fatal(path, len(result.Items))
		}
	}
	for form, lemma := range map[string]string{"liepen": "lopen", "kinderen": "kind", "opgebeld": "opbellen"} {
		result := get[interfaceshttpdictionary.Result](t, learner, "lookup?word="+form)
		if result.Lemma != lemma || !result.InWords {
			t.Fatal(form, result)
		}
	}

	var auth interfaceshttpaccount.DemoAuthResult
	guest.request(t, "POST", "auth/demo", "", 200, &auth)
	if !auth.User.IsDemo || auth.Token == "" || auth.User.ID != accounts.DemoUserID() {
		t.Fatal("expected initialized demo account")
	}
	demo := guest
	demo.token = auth.Token
	home = get[interfaceshttpstudy.HomeSummary](t, demo, "home")
	if home.ActiveDeck.Slug != "dutch-essentials" || home.LearnRemaining < 1 || home.ReviewDue < 1 || home.StreakDays != 4 {
		t.Fatal(home)
	}
	checkDeck(demo)
	for path, minTotal := range map[string]int{"practice/mistakes": 2, "notes": 1, "sentences": 2} {
		result := get[struct{ Total int }](t, demo, path)
		if result.Total < minTotal {
			t.Fatal(path, result.Total)
		}
	}
}
