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

func DemoGuard(isDemo func(int64) bool, onActivity func(int64)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if uid, ok := UserIDFromContext(r.Context()); ok && isDemo != nil && isDemo(uid) {
				if onActivity != nil {
					onActivity(uid)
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
