package infralogging

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
)

func ParseLevel(raw string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug, nil
	case "", "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return 0, errors.New("LOG_LEVEL must be debug, info, warn or error")
	}
}

func ParseFormat(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "json":
		return "json", nil
	case "text":
		return "text", nil
	default:
		return "", errors.New("LOG_FORMAT must be json or text")
	}
}

type requestKey struct{}

type userKey struct{}

func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestKey{}, id)
}

func RequestIDFromContext(ctx context.Context) (string, bool) {
	id, ok := ctx.Value(requestKey{}).(string)
	return id, ok
}

func WithUserID(ctx context.Context, uid int64) context.Context {
	return context.WithValue(ctx, userKey{}, uid)
}

func UserIDFromContext(ctx context.Context) (int64, bool) {
	id, ok := ctx.Value(userKey{}).(int64)
	return id, ok
}

func New(w io.Writer, level slog.Level, format string) *slog.Logger {
	opts := &slog.HandlerOptions{Level: level}
	var h slog.Handler
	if format == "text" {
		h = slog.NewTextHandler(w, opts)
	} else {
		h = slog.NewJSONHandler(w, opts)
	}
	return slog.New(contextHandler{Handler: h})
}

type contextHandler struct {
	slog.Handler
	contextFields
}

type contextFields struct {
	hasRequest, hasUser bool
}

func (h *contextFields) observe(a slog.Attr) bool {
	switch a.Key {
	case "request_id":
		h.hasRequest = true
	case "user_id":
		h.hasUser = true
	case "":
		if a.Value.Kind() == slog.KindGroup {
			for _, attr := range a.Value.Group() {
				h.observe(attr)
			}
		}
	}
	return !h.hasRequest || !h.hasUser
}

func (h contextHandler) Handle(ctx context.Context, r slog.Record) error {
	r.Attrs(h.observe)
	r = r.Clone()
	if id, ok := RequestIDFromContext(ctx); ok && !h.hasRequest {
		r.AddAttrs(slog.String("request_id", id))
	}
	if id, ok := UserIDFromContext(ctx); ok && !h.hasUser {
		r.AddAttrs(slog.Int64("user_id", id))
	}
	return h.Handler.Handle(ctx, r)
}

func (h contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	for _, a := range attrs {
		h.observe(a)
	}
	h.Handler = h.Handler.WithAttrs(attrs)
	return h
}

func (h contextHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	h.Handler = h.Handler.WithGroup(name)
	return h
}
