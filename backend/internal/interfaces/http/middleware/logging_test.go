package interfaceshttpmiddleware

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"thoth/backend/internal/infra/logging"
)

var requestIDPattern = regexp.MustCompile("^[0-9a-f]{24}$")

func TestRequestIDs(t *testing.T) {
	seen := map[string]bool{}
	for _, id := range []string{"", "A-1._", "A-1._", strings.Repeat("a", 24), strings.Repeat("X", 64), strings.Repeat("y", 65), "bad id", "/", "x\ny", "é"} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil)
		if id != "" {
			req.Header.Set("X-Request-Id", id)
		}
		w := httptest.NewRecorder()
		RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got, ok := infralogging.RequestIDFromContext(r.Context())
			if !ok || got != w.Header().Get("X-Request-Id") {
				t.Fatal("header and context differ")
			}
			if !requestIDPattern.MatchString(got) || got == id || seen[got] {
				t.Fatal("expected fresh server request ID")
			}
			seen[got] = true
		})).ServeHTTP(w, req)
	}
}

func TestAccessLog(t *testing.T) {
	for _, status := range []int{200, 302, 400, 401, 403, 429, 500, 503} {
		var buf bytes.Buffer
		logger := infralogging.New(&buf, slog.LevelInfo, "json")
		r := chi.NewRouter()
		r.Use(RequestID, AccessLog(logger))
		r.Get("/items/{id}", func(w http.ResponseWriter, r *http.Request) {
			if _, ok := w.(interface{ Unwrap() http.ResponseWriter }); !ok {
				t.Fatal("missing Unwrap")
			}
			RecordError(r.Context(), nil)
			RecordError(r.Context(), context.DeadlineExceeded)
			ctx := r.Context()
			var group sync.WaitGroup
			for range 4 {
				group.Go(func() { RecordUserID(ctx, 73); RecordError(ctx, errors.New("later")) })
			}
			group.Wait()
			if status != 200 {
				w.WriteHeader(status)
			}
			_, _ = w.Write([]byte("body"))
			w.WriteHeader(http.StatusNotFound)
		})
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/items/secret?key=private", nil)
		req.Header.Set("X-Request-Id", "forged-trace")
		req.Header.Set("Authorization", "Bearer hidden-token")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		id := w.Header().Get("X-Request-Id")
		if !requestIDPattern.MatchString(id) || strings.Contains(buf.String(), "forged-trace") || strings.Contains(buf.String(), "hidden-token") {
			t.Fatal("invalid request ID or exposed headers")
		}
		var m map[string]any
		level := "INFO"
		if status >= 500 {
			level = "ERROR"
		} else if status >= 400 {
			level = "WARN"
		}
		if json.Unmarshal(buf.Bytes(), &m) != nil || m["level"] != level || m["msg"] != "http_request" || m["route"] != "/items/{id}" || m["bytes"] != float64(4) || m["status"] != float64(status) ||
			m["user_id"] != float64(73) || m["request_id"] != id || strings.Count(buf.String(), "request_id") != 1 || strings.Contains(buf.String(), "private") || strings.Contains(buf.String(), "secret") {
			t.Fatal(buf.String())
		}
		if (m["client_ip"] != nil) != (status == 401 || status == 403 || status == 429) || m["err"] != nil || (m["error_kind"] == "timeout") != (status >= 500) {
			t.Fatal(m)
		}
	}
}

func TestServerErrorPrivacy(t *testing.T) {
	password := rand.Text()
	secret := "postgres://user:" + password + "@host"
	for _, tc := range []struct {
		err   error
		kind  string
		state any
	}{
		{nil, "internal_error", nil},
		{errors.New(secret), "internal_error", nil},
		{fmt.Errorf("%s: %w", secret, context.Canceled), "canceled", nil},
		{fmt.Errorf("%s: %w", secret, context.DeadlineExceeded), "timeout", nil},
		{fmt.Errorf("query: %w", &pgconn.PgError{Code: "42P01", Message: secret, Detail: "raw-param"}), "sql_error", "42P01"},
		{&pgconn.PgError{Code: "42p01", Message: secret}, "internal_error", nil},
		{&pgconn.PgError{Code: "23505-secret"}, "internal_error", nil},
	} {
		var out bytes.Buffer
		logger := infralogging.New(&out, slog.LevelError, "json")
		handler := RequestID(AccessLog(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			RecordError(r.Context(), tc.err)
			RecordUserID(r.Context(), 73)
			w.WriteHeader(http.StatusInternalServerError)
		})))
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/?key=private", nil)
		req.Header.Set("Authorization", "Bearer hidden-token")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		var m map[string]any
		if json.Unmarshal(out.Bytes(), &m) != nil || m["error_kind"] != tc.kind || m["sqlstate"] != tc.state ||
			m["request_id"] != w.Header().Get("X-Request-Id") || m["user_id"] != float64(73) || m["err"] != nil {
			t.Fatalf("unexpected error metadata for %s", tc.kind)
		}
		for _, private := range []string{password, "secret", "private", "raw-param", "hidden-token"} {
			if strings.Contains(out.String(), private) {
				t.Fatal("sensitive error data in log")
			}
		}
	}
}

func TestRecoverer(t *testing.T) {
	for _, committed := range []bool{false, true} {
		var out bytes.Buffer
		logger := infralogging.New(&out, slog.LevelInfo, "json")
		r := chi.NewRouter()
		r.Use(RequestID, AccessLog(logger), Recoverer(logger))
		r.Get("/panic", func(w http.ResponseWriter, r *http.Request) {
			if committed {
				w.(http.Flusher).Flush()
			}
			RecordUserID(r.Context(), 73)
			RecordError(r.Context(), context.Canceled)
			panic("secret-panic-payload")
		})
		w := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/panic?key=private", nil)
		req.Header.Set("Authorization", "Bearer hidden-token")
		r.ServeHTTP(w, req)
		if committed {
			if w.Code != 200 || !w.Flushed || w.Body.Len() != 0 {
				t.Fatal("committed response overwritten")
			}
		} else if w.Code != 500 || w.Body.String() != `{"error":"Internal Server Error"}` || w.Header().Get("Content-Type") != "application/json" {
			t.Fatal(w.Code, w.Body)
		}
		var recovered, access map[string]any
		decoder := json.NewDecoder(&out)
		raw := out.String()
		if decoder.Decode(&recovered) != nil || decoder.Decode(&access) != nil || decoder.More() ||
			recovered["msg"] != "http panic recovered" || recovered["route"] != "/panic" || recovered["method"] != "GET" ||
			recovered["panic_type"] != "string" || recovered["panic"] != nil || recovered["stack"] == nil ||
			access["msg"] != "http_request" || access["error_kind"] != "panic" || access["err"] != nil {
			t.Fatal("unexpected panic metadata")
		}
		for _, record := range []map[string]any{recovered, access} {
			if record["request_id"] != w.Header().Get("X-Request-Id") || record["user_id"] != float64(73) {
				t.Fatal("missing panic trace")
			}
		}
		if strings.Contains(raw, "secret-panic-payload") || strings.Contains(raw, "private") || strings.Contains(raw, "hidden-token") {
			t.Fatal("sensitive panic data in log")
		}
	}
}

func TestAbortHandler(t *testing.T) {
	defer func() {
		if err, ok := recover().(error); !ok || !errors.Is(err, http.ErrAbortHandler) {
			t.Fatal("abort swallowed")
		}
	}()
	Recoverer(slog.Default())(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })).ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil))
}
