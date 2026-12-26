package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

type serverErrorLog struct {
	slog.Handler
	messages chan string
}

func (l serverErrorLog) Handle(_ context.Context, r slog.Record) error {
	if r.Level == slog.LevelError {
		l.messages <- r.Message
	}
	return nil
}

func TestServe(t *testing.T) {
	for _, tc := range []struct {
		name                              string
		failAPI, failMetrics, busyMetrics bool
	}{
		{name: "shutdown"},
		{name: "api failure", failAPI: true},
		{name: "metrics failure", failMetrics: true},
		{name: "metrics bind failure", busyMetrics: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			logs := serverErrorLog{slog.Default().Handler(), make(chan string, 2)}
			defer slog.SetDefault(slog.Default())
			slog.SetDefault(slog.New(logs))
			apiReady, metricsReady := make(chan net.Listener, 1), make(chan net.Listener, 1)
			newServer := func(ready chan<- net.Listener) *http.Server {
				return &http.Server{
					ReadHeaderTimeout: time.Second,
					Addr:              "127.0.0.1:0",
					Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
						w.WriteHeader(http.StatusOK)
					}),
					BaseContext: func(l net.Listener) context.Context {
						ready <- l
						return context.Background()
					},
				}
			}
			api, metrics := newServer(apiReady), newServer(metricsReady)
			if tc.busyMetrics {
				busy, err := new(net.ListenConfig).Listen(t.Context(), "tcp", metrics.Addr)
				if err != nil {
					t.Fatal(err)
				}
				defer func() { _ = busy.Close() }()
				metrics.Addr = busy.Addr().String()
			}
			done := make(chan error, 1)
			cleanup := make(chan struct{})
			go func() {
				done <- serve(ctx, api, metrics, func(ctx context.Context) error { close(cleanup); <-ctx.Done(); return ctx.Err() }, func(context.Context, time.Time) error { return nil })
			}()
			select {
			case <-cleanup:
			case <-ctx.Done():
				t.Fatal("cleanup did not start")
			}
			waitReady := func(ready <-chan net.Listener) net.Listener {
				t.Helper()
				select {
				case l := <-ready:
					return l
				case err := <-done:
					t.Fatalf("startup failed: %v", err)
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				return nil
			}
			apiListener := waitReady(apiReady)
			listeners := []net.Listener{apiListener}
			if !tc.busyMetrics {
				metricsListener := waitReady(metricsReady)
				listeners = append(listeners, metricsListener)
				if tc.failMetrics {
					if err := metricsListener.Close(); err != nil {
						t.Fatal(err)
					}
				}
			}
			var want error
			if tc.failAPI {
				if err := apiListener.Close(); err != nil {
					t.Fatal(err)
				}
				want = net.ErrClosed
			} else {
				if tc.failMetrics || tc.busyMetrics {
					message := "metrics server stopped"
					if tc.busyMetrics {
						message = "metrics server failed to bind"
					}
					select {
					case got := <-logs.messages:
						if got != message {
							t.Fatalf("got %q, want %q", got, message)
						}
					case err := <-done:
						t.Fatalf("metrics failure stopped API: %v", err)
					case <-ctx.Done():
						t.Fatal("metrics failure not logged")
					}
				}
				client := &http.Client{Timeout: 2 * time.Second}
				req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+apiListener.Addr().String(), nil)
				if err != nil {
					t.Fatal(err)
				}
				resp, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				if err := resp.Body.Close(); err != nil {
					t.Error(err)
				}
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("API returned %s", resp.Status)
				}
				cancel()
			}
			select {
			case err := <-done:
				if !errors.Is(err, want) {
					t.Fatalf("serve returned %v, want %v", err, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("servers did not shut down together")
			}
			for i, l := range listeners {
				if err := l.Close(); !errors.Is(err, net.ErrClosed) {
					t.Errorf("listener %d still open: %v", i, err)
				}
			}
		})
	}
}

func TestServeAPIBindFailure(t *testing.T) {
	busy, err := new(net.ListenConfig).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = busy.Close() }()
	api := &http.Server{ReadHeaderTimeout: time.Second, Addr: busy.Addr().String()}
	if err := serve(t.Context(), api, nil, nil, nil); err == nil {
		t.Fatal("expected API bind error")
	}
}

func TestPruneStudyReplays(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		var calls atomic.Int32
		go pruneStudyReplays(ctx, func(context.Context) error { calls.Add(1); return nil })
		synctest.Wait()
		if calls := calls.Load(); calls != 1 {
			t.Fatal("startup", calls)
		}
		time.Sleep(time.Hour)
		synctest.Wait()
		if calls := calls.Load(); calls != 2 {
			t.Fatal("hourly", calls)
		}
		cancel()
		synctest.Wait()
		time.Sleep(time.Hour)
		synctest.Wait()
		if calls := calls.Load(); calls != 2 {
			t.Fatal("after shutdown", calls)
		}
	})
}

func TestDemoSchedule(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		time.Sleep(23 * time.Minute)
		start := time.Now()
		var calls []time.Time
		done := make(chan struct{})
		go func() {
			defer close(done)
			runDemoResetSchedule(ctx, time.Now, func(_ context.Context, at time.Time) error {
				calls = append(calls, at)
				if len(calls) == 1 {
					return errors.New("temporary")
				}
				return nil
			})
		}()
		synctest.Wait()
		time.Sleep(97 * time.Minute)
		synctest.Wait()
		cancel()
		<-done
		if len(calls) != 2 || !calls[0].Equal(start.Add(37*time.Minute)) || !calls[1].Equal(calls[0].Add(time.Hour)) {
			t.Fatal(calls)
		}
	})
}
