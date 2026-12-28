package interfaceshttprouter

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/studio"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/interfaces/http/account"
	"thoth/backend/internal/interfaces/http/capture"
	"thoth/backend/internal/interfaces/http/corpus"
	"thoth/backend/internal/interfaces/http/dictionary"
	"thoth/backend/internal/interfaces/http/health"
	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
	"thoth/backend/internal/interfaces/http/studio"
	"thoth/backend/internal/interfaces/http/study"
)

func NewRouter(db interfaceshttphealth.Pinger, verifier interfaceshttpmiddleware.TokenVerifier,
	accounts *applicationaccount.Service, study *applicationstudy.Service, dictionary *applicationdictionary.Service,
	services ...any,
) http.Handler {
	var metrics *inframetrics.Metrics
	logger := slog.Default()
	for _, service := range services {
		switch svc := service.(type) {
		case *slog.Logger:
			if svc != nil {
				logger = svc
			}
		case *inframetrics.Metrics:
			metrics = svc
		}
	}
	auth := interfaceshttpaccount.New(accounts).WithMetrics(metrics)
	learning := interfaceshttpstudy.New(study).WithMetrics(metrics)
	lookup := interfaceshttpdictionary.New(dictionary)

	r := chi.NewRouter()
	r.Use(interfaceshttpmiddleware.RequestID, interfaceshttpmiddleware.Metrics(metrics),
		interfaceshttpmiddleware.AccessLog(logger), interfaceshttpmiddleware.RecovererWithMetrics(logger, metrics))
	standard := middleware.Timeout(30 * time.Second)
	r.NotFound(func(w http.ResponseWriter, _ *http.Request) {
		interfaceshttprespond.Failure(w, http.StatusNotFound)
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
		interfaceshttprespond.Failure(w, http.StatusMethodNotAllowed)
	})
	r.With(standard).Get("/api/health", interfaceshttphealth.New(db, accounts.AllowRegistration(), accounts.DemoEnabled()))
	r.With(standard).Post("/api/auth/login", auth.Login)
	r.With(standard).Post("/api/auth/register", auth.Register)
	r.With(standard).Post("/api/auth/demo", auth.DemoLogin)
	r.Group(func(r chi.Router) {
		authFailLimits := interfaceshttpmiddleware.NewRateLimiter()
		apiLimits := interfaceshttpmiddleware.NewRateLimiter()
		r.Use(interfaceshttpmiddleware.AuthWithRateLimit(verifier, authFailLimits, 120, metrics, accounts.DemoEnabled()))
		r.Use(interfaceshttpmiddleware.DemoGuard(accounts.DemoEnabled(), accounts.ValidateDemoSession))
		limitSearch := interfaceshttpmiddleware.LimitByUser(apiLimits, "user_search", 60, metrics)
		limitExport := interfaceshttpmiddleware.LimitByUser(apiLimits, "user_export", 10, metrics)
		limitTTS := interfaceshttpmiddleware.LimitByUser(apiLimits, "user_tts", 30, metrics)
		slow := r.With(middleware.Timeout(40 * time.Second))
		r = r.With(standard)
		writable := r.With(interfaceshttpmiddleware.BlockDemo)
		for _, service := range services {
			switch svc := service.(type) {
			case *applicationstudio.Service:
				studio := interfaceshttpstudio.Handler{Service: svc}
				fetch := interfaceshttpmiddleware.LimitByUser(apiLimits, "user_studio_fetch", 20, metrics)
				paste := interfaceshttpmiddleware.LimitByUser(apiLimits, "user_studio_url", 10, metrics)
				r.With(limitSearch).Get("/api/studio/items", interfaceshttprespond.Protected(studio.List))
				r.With(limitSearch).Get("/api/studio/vocab-highlights", interfaceshttprespond.Protected(studio.Highlights))
				r.With(fetch).Get("/api/studio/items/{id}/content", studio.Content)
				writable.With(paste).Post("/api/studio/fetch-url", studio.FetchURL)
				writable.Put("/api/studio/items/{id}/progress", interfaceshttprespond.Protected(studio.Progress))
				writable.Post("/api/words/promote", studio.Promote)
			case *applicationcapture.Service:
				interfaceshttpcapture.Register(r, slow, svc, metrics, limitSearch)
			case *applicationcorpus.Service:
				examples := interfaceshttpcorpus.New(svc)
				r.With(limitSearch).Get("/api/corpus/search", interfaceshttprespond.Protected(examples.Search))
				r.With(limitSearch).Get("/api/words/{id}/examples", interfaceshttprespond.Protected(examples.WordExamples))
			}
		}
		r.Get("/api/home", interfaceshttprespond.Protected(learning.Home))
		r.Get("/api/preferences", interfaceshttprespond.Protected(learning.Preferences))
		r.Patch("/api/preferences", interfaceshttprespond.Protected(learning.UpdatePreferences))
		r.Get("/api/words/{id}/note", interfaceshttprespond.Protected(learning.WordNote))
		writable.Put("/api/words/{id}/note", interfaceshttprespond.Protected(learning.SetWordNote))
		r.Get("/api/notes", interfaceshttprespond.Protected(learning.ListWordNotes))
		r.Get("/api/sentences", interfaceshttprespond.Protected(learning.ListFavoriteExamples))
		writable.Post("/api/sentences", learning.SaveFavoriteExample)
		writable.Delete("/api/sentences/{id}", interfaceshttprespond.Protected(learning.DeleteFavoriteExample))
		r.Get("/api/practice/cloze", interfaceshttprespond.Protected(learning.ClozePractice))
		r.Get("/api/practice/verbs", interfaceshttprespond.Protected(learning.VerbPractice))
		r.Get("/api/practice/spelling", interfaceshttprespond.Protected(learning.SpellingPractice))
		r.Get("/api/practice/articles", interfaceshttprespond.Protected(learning.ArticlePractice))
		r.Post("/api/practice/sprint/finish", interfaceshttprespond.Protected(learning.FinishSprint))
		r.Get("/api/decks", interfaceshttprespond.Protected(learning.ListDecks))
		writable.Post("/api/decks", learning.CreateDeck)
		writable.Delete("/api/decks/{id}", interfaceshttprespond.Protected(learning.DeleteDeck))
		r.Delete("/api/decks/{id}/shelf", interfaceshttprespond.Protected(learning.RemoveFromShelf))
		writable.Post("/api/decks/{id}/words", interfaceshttprespond.Protected(learning.AddDeckWord))
		writable.Delete("/api/decks/{id}/words/{word_id}", interfaceshttprespond.Protected(learning.DeleteDeckWord))
		r.Get("/api/decks/{id}/pack", learning.DeckPack)
		r.Get("/api/packs/manifest", interfaceshttprespond.Protected(learning.PacksManifest))
		r.Get("/api/sync/pull", interfaceshttprespond.Protected(learning.PullProgress))
		r.Get("/api/review/queue", interfaceshttprespond.Protected(learning.ReviewQueue))
		r.Patch("/api/decks/{id}/settings", interfaceshttprespond.Protected(learning.UpdateDeckSettings))
		r.Get("/api/learn/session", interfaceshttprespond.Protected(learning.LearnSession))
		r.Post("/api/learn/graduate", interfaceshttprespond.Protected(learning.GraduateLearn))
		r.Get("/api/review/session", interfaceshttprespond.Protected(learning.ReviewSession))
		r.Post("/api/review/submit", interfaceshttprespond.Protected(learning.SubmitReview))
		r.Get("/api/words", interfaceshttprespond.Protected(learning.ListWords))
		r.Patch("/api/words/{id}/flags", interfaceshttprespond.Protected(learning.UpdateWordFlags))
		r.Get("/api/stats", interfaceshttprespond.Protected(learning.Stats))
		r.With(limitSearch).Get("/api/dictionary/search", interfaceshttprespond.Protected(lookup.Search))
		r.With(limitExport).Get("/api/export", interfaceshttprespond.Protected(learning.Export))
		r.Get("/api/lookup", interfaceshttprespond.Protected(lookup.Lookup))
		r.With(limitTTS).Get("/api/tts/lookup", interfaceshttprespond.Protected(lookup.LookupAudio))

	})
	return r
}
