package interfaceshttpmiddleware

import (
	"context"
	"net/http"
)

type demoKey struct{}

func WithDemo(ctx context.Context, demo bool) context.Context {
	return context.WithValue(ctx, demoKey{}, demo)
}

func IsDemoFromContext(ctx context.Context) bool {
	demo, _ := ctx.Value(demoKey{}).(bool)
	return demo
}

func rejectSession(w http.ResponseWriter, demo bool) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnauthorized)
	if demo {
		_, _ = w.Write([]byte(`{"error":"demo_session_reset"}`))
	} else {
		_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
	}
}

func DemoGuard(enabled bool, validate func(context.Context, int64, bool, int32) (bool, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := ClaimsFromContext(r.Context())
			if !ok || (!enabled && claims.IsDemo) {
				rejectSession(w, false)
				return
			}
			if enabled {
				valid, err := validate(r.Context(), claims.UserID, claims.IsDemo, claims.SessionVersion)
				if err != nil {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusInternalServerError)
					_, _ = w.Write([]byte(`{"error":"Internal Server Error"}`))
					return
				}
				if !valid {
					rejectSession(w, true)
					return
				}
				r = r.WithContext(WithDemo(r.Context(), true))
			}
			next.ServeHTTP(w, r)
		})
	}
}

func BlockDemo(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if IsDemoFromContext(r.Context()) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"Unavailable in demo mode"}`))
			return
		}
		next.ServeHTTP(w, r)
	})
}
