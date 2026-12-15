package interfaceshttphealth

import (
	"context"
	"net/http"
	"time"

	"thoth/backend/internal/interfaces/http/respond"
)

type Pinger interface {
	Ping(context.Context) error
}

func New(db Pinger, allowRegistration bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		code, status, database := http.StatusOK, "ok", "ok"
		if db.Ping(ctx) != nil {
			code, status, database = http.StatusServiceUnavailable, "degraded", "error"
		}
		interfaceshttprespond.WriteJSON(w, code, map[string]any{
			"status": status, "db": database, "allow_registration": allowRegistration,
		})
	}
}
