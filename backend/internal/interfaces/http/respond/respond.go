package interfaceshttprespond

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/domain/corpus"
	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/interfaces/http/middleware"
)

var ErrBadRequest = errors.New("invalid request")

func Protected(handler func(http.ResponseWriter, *http.Request, int64) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := interfaceshttpmiddleware.UserIDFromContext(r.Context())
		if !ok {
			Failure(w, 401)
			return
		}
		result, err := handler(w, r, uid)
		RespondContext(r.Context(), w, 200, result, err)
	}
}

func DecodeStrict[T any](w http.ResponseWriter, r *http.Request, dst *T) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(&dst) == nil && dst != nil && dec.Decode(new(any)) == io.EOF
}

func PositiveID(raw string) (int64, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, ErrBadRequest
	}
	return id, nil
}

func OptionalDeckID(q url.Values) (*int64, error) {
	if !q.Has("deck_id") {
		return nil, nil
	}
	if len(q["deck_id"]) != 1 {
		return nil, ErrBadRequest
	}
	id, err := PositiveID(q.Get("deck_id"))
	return &id, err
}

func QueryInt(q url.Values, key string, fallback int) (int, bool) {
	if !q.Has(key) {
		return fallback, true
	}
	n, err := strconv.Atoi(q.Get(key))
	return n, err == nil && n > 0 && len(q[key]) == 1
}

func Respond(w http.ResponseWriter, code int, result any, err error) {
	RespondContext(context.Background(), w, code, result, err)
}

func RespondContext(ctx context.Context, w http.ResponseWriter, code int, result any, err error) {
	switch {
	case err == nil:
		WriteJSON(w, code, result)
	case errors.Is(err, ErrBadRequest), errors.Is(err, domainaccount.ErrInvalidInput), errors.Is(err, domainstudy.ErrInvalidInput), errors.Is(err, domainsrs.ErrInvalidRating), errors.Is(err, domaindictionary.ErrInvalidInput), errors.Is(err, domaincorpus.ErrInvalidInput):
		Failure(w, 400)
	case errors.Is(err, domainaccount.ErrInvalidCredentials), errors.Is(err, domainaccount.ErrUnauthorized):
		Failure(w, 401)
	case errors.Is(err, domainaccount.ErrRegistrationDisabled):
		Failure(w, 403)
	case errors.Is(err, domainaccount.ErrDemoForbidden):
		WriteJSON(w, http.StatusForbidden, map[string]string{"error": "Unavailable in demo mode"})
	case errors.Is(err, domainaccount.ErrDemoDisabled), errors.Is(err, domainstudy.ErrNotFound), errors.Is(err, domaindictionary.ErrNotFound), errors.Is(err, domaincorpus.ErrNotFound):
		Failure(w, 404)
	case errors.Is(err, domainaccount.ErrEmailTaken), errors.Is(err, domainstudy.ErrWordMastered), errors.Is(err, domainstudy.ErrNotLearned),
		errors.Is(err, domainstudy.ErrNotDue), errors.Is(err, domainstudy.ErrDailyLimitReached), errors.Is(err, domainstudy.ErrConflict):
		Failure(w, 409)
	case errors.Is(err, context.DeadlineExceeded):
		interfaceshttpmiddleware.RecordError(ctx, err)
		Failure(w, http.StatusServiceUnavailable)
	default:
		interfaceshttpmiddleware.RecordError(ctx, err)
		Failure(w, 500)
	}
}

func Failure(w http.ResponseWriter, code int) {
	WriteJSON(w, code, map[string]string{"error": http.StatusText(code)})
}

func WriteJSON(w http.ResponseWriter, code int, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(result)
}
