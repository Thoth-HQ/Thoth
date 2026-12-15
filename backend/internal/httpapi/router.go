package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
	"thoth/backend/internal/auth"
	"thoth/backend/internal/lookup"
	"thoth/backend/internal/srs"
	"thoth/backend/internal/study"
)

var errBadRequest = errors.New("invalid request")

func NewRouter(pool *pgxpool.Pool, authSvc *auth.Service, studySvc *study.Service, lookupSvc *lookup.Service) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID, middleware.RealIP, middleware.Recoverer, middleware.Timeout(30*time.Second))
	r.NotFound(func(w http.ResponseWriter, r *http.Request) { failure(w, 404) })
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) { failure(w, 405) })
	r.Get("/api/health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		code, status, db := 200, "ok", "ok"
		if pool.Ping(ctx) != nil {
			code, status, db = 503, "degraded", "error"
		}
		writeJSON(w, code, map[string]any{"status": status, "db": db, "allow_registration": authSvc.AllowRegistration()})
	})
	r.Post("/api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}
		if !decode(w, r, &in) {
			failure(w, 400)
			return
		}
		result, err := authSvc.Login(r.Context(), in.Email, in.Password)
		respond(w, 200, result, err)
	})
	r.Post("/api/auth/register", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Email       string `json:"email"`
			Password    string `json:"password"`
			DisplayName string `json:"display_name"`
		}
		if !decode(w, r, &in) {
			failure(w, 400)
			return
		}
		result, err := authSvc.Register(r.Context(), in.Email, in.Password, in.DisplayName)
		respond(w, 201, result, err)
	})
	r.Group(func(r chi.Router) {
		r.Use(authSvc.Middleware)
		r.Get("/api/home", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			return studySvc.Home(r.Context(), uid)
		}))
		r.Get("/api/decks", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			decks, err := studySvc.ListDecks(r.Context(), uid)
			return map[string][]study.DeckSummary{"decks": decks}, err
		}))
		r.Patch("/api/decks/{id}/settings", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			id, err := positiveID(chi.URLParam(r, "id"))
			var patch study.DeckSettingsPatch
			if err != nil || !decode(w, r, &patch) {
				return nil, errBadRequest
			}
			return studySvc.UpdateDeckSettings(r.Context(), uid, id, patch)
		}))
		r.Get("/api/learn/session", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			return studySvc.LearnSession(r.Context(), uid)
		}))
		r.Post("/api/learn/graduate", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			var in struct {
				WordID    int64 `json:"word_id"`
				HadErrors bool  `json:"had_errors"`
			}
			if !decode(w, r, &in) || in.WordID <= 0 {
				return nil, errBadRequest
			}
			ctx := study.WithIdempotencyKey(r.Context(), r.Header.Get("Idempotency-Key"))
			return studySvc.GraduateLearn(ctx, uid, in.WordID, in.HadErrors)
		}))
		r.Get("/api/review/session", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			deck, err := deckID(r.URL.Query())
			if err != nil {
				return nil, err
			}
			return studySvc.ReviewSession(r.Context(), uid, deck)
		}))
		r.Post("/api/review/submit", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			var in struct {
				WordID int64      `json:"word_id"`
				Rating srs.Rating `json:"rating"`
			}
			if !decode(w, r, &in) || in.WordID <= 0 {
				return nil, errBadRequest
			}
			ctx := study.WithIdempotencyKey(r.Context(), r.Header.Get("Idempotency-Key"))
			return studySvc.SubmitReview(ctx, uid, in.WordID, in.Rating)
		}))
		r.Get("/api/words", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			q := r.URL.Query()
			deck, err := deckID(q)
			page, validPage := queryInt(q, "page", 0)
			limit, validLimit := queryInt(q, "limit", 0)
			if err != nil || !validPage || !validLimit || len(q["filter"]) != 1 {
				return nil, errBadRequest
			}
			return studySvc.ListWords(r.Context(), uid, q.Get("filter"), deck, page, limit)
		}))
		r.Patch("/api/words/{id}/flags", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			id, err := positiveID(chi.URLParam(r, "id"))
			var patch study.WordFlagsPatch
			if err != nil || !decode(w, r, &patch) {
				return nil, errBadRequest
			}
			return studySvc.UpdateWordFlags(r.Context(), uid, id, patch)
		}))
		r.Get("/api/stats", protected(func(w http.ResponseWriter, r *http.Request, uid int64) (any, error) {
			days, ok := queryInt(r.URL.Query(), "days", 30)
			if !ok {
				return nil, errBadRequest
			}
			return studySvc.Stats(r.Context(), uid, days)
		}))
		r.Get("/api/lookup", protected(func(w http.ResponseWriter, r *http.Request, _ int64) (any, error) {
			return lookupSvc.Lookup(r.Context(), r.URL.Query().Get("word"))
		}))
		r.Get("/api/tts/lookup", protected(func(w http.ResponseWriter, r *http.Request, _ int64) (any, error) {
			return lookupSvc.LookupAudio(r.Context(), r.URL.Query().Get("word"))
		}))
	})
	return r
}

func protected(handler func(http.ResponseWriter, *http.Request, int64) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := auth.UserIDFromContext(r.Context())
		if !ok {
			failure(w, 401)
			return
		}
		result, err := handler(w, r, uid)
		respond(w, 200, result, err)
	}
}

func decode[T any](w http.ResponseWriter, r *http.Request, dst *T) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(&dst) == nil && dst != nil && dec.Decode(new(any)) == io.EOF
}

func positiveID(raw string) (int64, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, errBadRequest
	}
	return id, nil
}

func deckID(q url.Values) (*int64, error) {
	if !q.Has("deck_id") {
		return nil, nil
	}
	if len(q["deck_id"]) != 1 {
		return nil, errBadRequest
	}
	id, err := positiveID(q.Get("deck_id"))
	return &id, err
}

func queryInt(q url.Values, key string, fallback int) (int, bool) {
	if !q.Has(key) {
		return fallback, true
	}
	n, err := strconv.Atoi(q.Get(key))
	return n, err == nil && n > 0 && len(q[key]) == 1
}

func respond(w http.ResponseWriter, code int, result any, err error) {
	switch {
	case err == nil:
		writeJSON(w, code, result)
	case errors.Is(err, errBadRequest), errors.Is(err, auth.ErrInvalidInput), errors.Is(err, study.ErrInvalidInput), errors.Is(err, srs.ErrInvalidRating), errors.Is(err, lookup.ErrInvalidInput):
		failure(w, 400)
	case errors.Is(err, auth.ErrInvalidCredentials), errors.Is(err, auth.ErrUnauthorized):
		failure(w, 401)
	case errors.Is(err, auth.ErrRegistrationDisabled):
		failure(w, 403)
	case errors.Is(err, study.ErrNotFound), errors.Is(err, lookup.ErrNotFound):
		failure(w, 404)
	case errors.Is(err, auth.ErrEmailTaken), errors.Is(err, study.ErrWordMastered), errors.Is(err, study.ErrNotLearned),
		errors.Is(err, study.ErrNotDue), errors.Is(err, study.ErrDailyLimitReached), errors.Is(err, study.ErrConflict):
		failure(w, 409)
	default:
		failure(w, 500)
	}
}

func failure(w http.ResponseWriter, code int) {
	writeJSON(w, code, map[string]string{"error": http.StatusText(code)})
}

func writeJSON(w http.ResponseWriter, code int, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(result)
}
