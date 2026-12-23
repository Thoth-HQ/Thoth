package interfaceshttphealth

import (
	"context"
	"net/http"
	"time"

	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
)

type Pinger interface {
	Ping(context.Context) error
}

func New(db Pinger, allowRegistration bool, demoEnabled ...bool) http.HandlerFunc {
	demo := len(demoEnabled) > 0 && demoEnabled[0]
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		code, status, database := http.StatusOK, "ok", "ok"
		if err := db.Ping(ctx); err != nil {
			interfaceshttpmiddleware.RecordError(r.Context(), err)
			code, status, database = http.StatusServiceUnavailable, "degraded", "error"
		}
		interfaceshttprespond.WriteJSON(w, code, map[string]any{
			"status": status, "db": database, "allow_registration": allowRegistration, "demo_enabled": demo,
		})
	}
}
