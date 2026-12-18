package interfaceshttpmiddleware

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"thoth/backend/internal/infra/logging"
)

func TestRequestIDs(t *testing.T) {
	for _, id := range []string{"", "A-1._", strings.Repeat("X", 64), strings.Repeat("y", 65), "bad id", "/", "x\ny", "é"} {
		req := httptest.NewRequest("GET", "/", nil)
		if id != "" {
			req.Header.Set("X-Request-Id", id)
		}
		w := httptest.NewRecorder()
		RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got, ok := infralogging.RequestIDFromContext(r.Context())
			if !ok || got != w.Header().Get("X-Request-Id") {
				t.Fatal("header and context differ")
			}
			if id == "A-1._" || id == strings.Repeat("X", 64) {
				if got != id {
					t.Fatal("valid id rejected")
				}
			} else if !regexp.MustCompile("^[0-9a-f]{24}$").MatchString(got) {
				t.Fatal("invalid id accepted")
			}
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
			RecordError(r.Context(), errors.New("first"))
			var group sync.WaitGroup
			for range 4 {
				group.Go(func() { RecordUserID(r.Context(), 73); RecordError(r.Context(), errors.New("later")) })
			}
			group.Wait()
			if status != 200 {
				w.WriteHeader(status)
			}
			_, _ = w.Write([]byte("body"))
			w.WriteHeader(404)
		})
		req := httptest.NewRequest("GET", "/items/secret?key=private", nil)
		req.Header.Set("X-Request-Id", "abc")
		r.ServeHTTP(httptest.NewRecorder(), req)
		var m map[string]any
		level := "INFO"
		if status >= 500 {
			level = "ERROR"
		} else if status >= 400 {
			level = "WARN"
		}
		if json.Unmarshal(buf.Bytes(), &m) != nil || m["level"] != level || m["msg"] != "http_request" || m["route"] != "/items/{id}" || m["bytes"] != float64(4) || m["status"] != float64(status) ||
			m["user_id"] != float64(73) || m["request_id"] != "abc" || strings.Count(buf.String(), "request_id") != 1 || strings.Contains(buf.String(), "private") || strings.Contains(buf.String(), "secret") {
			t.Fatal(buf.String())
		}
		if (m["client_ip"] != nil) != (status == 401 || status == 403 || status == 429) || (m["err"] == "first") != (status >= 500) {
			t.Fatal(m)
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
			panic("broken")
		})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/panic", nil))
		if committed {
			if w.Code != 200 || !w.Flushed || w.Body.Len() != 0 {
				t.Fatal("committed response overwritten")
			}
		} else if w.Code != 500 || w.Body.String() != `{"error":"Internal Server Error"}` || w.Header().Get("Content-Type") != "application/json" || !strings.Contains(out.String(), `"err":"panic: broken"`) {
			t.Fatal(w.Code, w.Body)
		}
		if !strings.Contains(out.String(), `"msg":"http panic recovered"`) || !strings.Contains(out.String(), `"stack":`) || !strings.Contains(out.String(), `"panic":"broken"`) || strings.Count(out.String(), `"msg":"http_request"`) != 1 {
			t.Fatal(out.String())
		}
	}
}

func TestAbortHandler(t *testing.T) {
	defer func() {
		if recover() != http.ErrAbortHandler {
			t.Fatal("abort swallowed")
		}
	}()
	Recoverer(slog.Default())(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
}
