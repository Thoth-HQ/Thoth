package infralogging

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

func TestContextLogger(t *testing.T) {
	var out bytes.Buffer
	ctx := WithUserID(WithRequestID(t.Context(), "req"), 42)
	old := slog.Default()
	defer slog.SetDefault(old)
	slog.SetDefault(New(&out, slog.LevelDebug, "json"))
	slog.DebugContext(ctx, "debug")
	slog.InfoContext(ctx, "info")
	slog.ErrorContext(ctx, "error")
	for i, line := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		var fields map[string]any
		if json.Unmarshal([]byte(line), &fields) != nil || fields["request_id"] != "req" || fields["user_id"] != float64(42) || fields["level"] != []string{"DEBUG", "INFO", "ERROR"}[i] {
			t.Fatal(line)
		}
	}
	if bytes.Count(out.Bytes(), []byte("\n")) != 3 {
		t.Fatal(out.String())
	}
	out.Reset()
	l := slog.Default().With("request_id", "caller")
	l.InfoContext(ctx, "explicit", "user_id", 11)
	if strings.Count(out.String(), "request_id") != 1 || strings.Count(out.String(), "user_id") != 1 || !strings.Contains(out.String(), `"user_id":11`) || !strings.Contains(out.String(), "caller") {
		t.Fatal(out.String())
	}
	out.Reset()
	l.WithGroup("nested").With("k", "v").InfoContext(ctx, "group")
	if strings.Count(out.String(), "request_id") != 1 || !strings.Contains(out.String(), `"nested":{"k":"v","user_id":42}`) {
		t.Fatal(out.String())
	}
	out.Reset()
	slog.Default().With("request_id", "preset", "user_id", int64(7)).WithGroup("sub").InfoContext(ctx, "msg", "k", "v")
	if strings.Count(out.String(), "request_id") != 1 || strings.Count(out.String(), "user_id") != 1 || !strings.Contains(out.String(), `"sub":{"k":"v"}`) {
		t.Fatal(out.String())
	}
}

func TestTextFilter(t *testing.T) {
	var out bytes.Buffer
	ctx := WithUserID(WithRequestID(t.Context(), "req"), 7)
	l := New(&out, slog.LevelInfo, "text")
	l.DebugContext(ctx, "hidden")
	l.WithGroup("auth").InfoContext(ctx, "visible")
	if strings.Contains(out.String(), "hidden") || !strings.Contains(out.String(), "level=INFO msg=visible auth.request_id=req auth.user_id=7") {
		t.Fatal(out.String())
	}
}
