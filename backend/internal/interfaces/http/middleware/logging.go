package interfaceshttpmiddleware

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"runtime/debug"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/metrics"
)

type metaKey struct{}

type RequestMeta struct {
	mu     sync.Mutex
	userID int64
	err    error
}

func RecordUserID(ctx context.Context, uid int64) {
	if meta, ok := ctx.Value(metaKey{}).(*RequestMeta); ok {
		meta.mu.Lock()
		defer meta.mu.Unlock()
		meta.userID = uid
	}
}

func RecordError(ctx context.Context, err error) {
	if meta, ok := ctx.Value(metaKey{}).(*RequestMeta); ok && err != nil {
		meta.mu.Lock()
		defer meta.mu.Unlock()
		if meta.err == nil || errors.Is(err, errPanic) {
			meta.err = err
		}
	}
}

func (m *RequestMeta) snapshot() (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.userID, m.err
}

var errPanic = errors.New("panic")
var validSQLState = regexp.MustCompile(`^[0-9A-Z]{5}$`)

func classifyError(err error) (kind, sqlstate string) {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, errPanic):
		return "panic", ""
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout", ""
	case errors.Is(err, context.Canceled):
		return "canceled", ""
	case errors.As(err, &pgErr) && pgErr != nil && validSQLState.MatchString(pgErr.Code):
		return "sql_error", pgErr.Code
	default:
		return "internal_error", ""
	}
}

func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const key = "X-Request-Id"
		var b [12]byte
		rand.Read(b[:])
		id := hex.EncodeToString(b[:])
		w.Header().Set(key, id)
		next.ServeHTTP(w, r.WithContext(infralogging.WithRequestID(r.Context(), id)))
	})
}

type responseWriter struct {
	http.ResponseWriter
	status, bytes int
}

func (w *responseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *responseWriter) WriteHeader(status int) {
	if w.status != 0 {
		return
	}
	w.ResponseWriter.WriteHeader(status)
	if status >= 200 || status == http.StatusSwitchingProtocols {
		w.status = status
	}
}

func (w *responseWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.bytes += n
	return n, err
}

type flushingWriter struct{ *responseWriter }

func (w flushingWriter) Flush() {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	w.ResponseWriter.(http.Flusher).Flush()
}

func wrap(w http.ResponseWriter) (*responseWriter, http.ResponseWriter) {
	rw := &responseWriter{ResponseWriter: w}
	if _, ok := w.(http.Flusher); ok {
		return rw, flushingWriter{rw}
	}
	return rw, rw
}

func routePattern(r *http.Request) string {
	if route := chi.RouteContext(r.Context()); route != nil {
		if pattern := route.RoutePattern(); pattern != "" {
			return pattern
		}
	}
	return "unmatched"
}

func (w *responseWriter) statusCode() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

func Metrics(m *inframetrics.Metrics) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if m == nil {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			m.IncInFlight()
			defer m.DecInFlight()
			rw, wrapped := wrap(w)
			next.ServeHTTP(wrapped, r)
			m.ObserveHTTP(r.Method, routePattern(r), rw.statusCode(), time.Since(start))
		})
	}
}

func AccessLog(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			meta := &RequestMeta{}
			ctx := context.WithValue(r.Context(), metaKey{}, meta)
			rw, wrapped := wrap(w)
			next.ServeHTTP(wrapped, r.WithContext(ctx))
			route := routePattern(r)
			status := rw.statusCode()
			level := slog.LevelInfo
			switch {
			case status >= 500:
				level = slog.LevelError
			case status >= 400:
				level = slog.LevelWarn
			case r.Method == http.MethodGet && route == "/api/health" && status == http.StatusOK:
				level = slog.LevelDebug
			}
			if !logger.Enabled(ctx, level) {
				return
			}
			attrs := []slog.Attr{
				slog.String("method", r.Method), slog.String("route", route), slog.Int("status", status),
				slog.Int64("duration_ms", time.Since(start).Milliseconds()), slog.Int("bytes", rw.bytes),
			}
			if id, ok := infralogging.RequestIDFromContext(ctx); ok {
				attrs = append(attrs, slog.String("request_id", id))
			}
			uid, err := meta.snapshot()
			if uid != 0 {
				attrs = append(attrs, slog.Int64("user_id", uid))
			}
			if status == 401 || status == 403 || status == 429 || logger.Enabled(ctx, slog.LevelDebug) {
				attrs = append(attrs, slog.String("client_ip", ClientIP(r)))
			}
			if status >= 500 || errors.Is(err, errPanic) {
				kind, state := classifyError(err)
				attrs = append(attrs, slog.String("error_kind", kind))
				if state != "" {
					attrs = append(attrs, slog.String("sqlstate", state))
				}
				if err != nil && logger.Enabled(ctx, slog.LevelDebug) {
					logger.DebugContext(ctx, "http request error", "err", err)
				}
			}
			logger.LogAttrs(ctx, level, "http_request", attrs...)
		})
	}
}

func Recoverer(logger *slog.Logger) func(http.Handler) http.Handler {
	return RecovererWithMetrics(logger, nil)
}

func RecovererWithMetrics(logger *slog.Logger, m *inframetrics.Metrics) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var rw *responseWriter
			switch writer := w.(type) {
			case *responseWriter:
				rw = writer
			case flushingWriter:
				rw = writer.responseWriter
			default:
				rw, w = wrap(w)
			}
			ctx := r.Context()
			defer func() {
				rec := recover()
				if rec == nil {
					return
				}
				if err, ok := rec.(error); ok && errors.Is(err, http.ErrAbortHandler) {
					panic(rec)
				}
				m.IncPanic()
				RecordError(ctx, errPanic)
				if meta, ok := ctx.Value(metaKey{}).(*RequestMeta); ok {
					if uid, _ := meta.snapshot(); uid != 0 {
						ctx = infralogging.WithUserID(ctx, uid)
					}
				}
				logger.ErrorContext(ctx, "http panic recovered", "method", r.Method, "route", routePattern(r),
					"panic_type", fmt.Sprintf("%T", rec), "stack", string(debug.Stack()))
				if rw.status == 0 {
					w.Header().Set("Content-Type", "application/json")
					w.Header().Del("Content-Length")
					w.WriteHeader(http.StatusInternalServerError)
					_, _ = w.Write([]byte(`{"error":"Internal Server Error"}`))
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}
