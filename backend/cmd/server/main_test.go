package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"testing"
	"time"
)

func TestServeStopsBothListeners(t *testing.T) {
	for _, tc := range []struct {
		name string
		fail int
	}{
		{"shutdown", -1},
		{"api failure", 0},
		{"metrics failure", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			servers := make([]*http.Server, 2)
			ready := make([]chan net.Listener, len(servers))
			for i := range servers {
				ready[i] = make(chan net.Listener, 1)
				servers[i] = &http.Server{
					Addr: "127.0.0.1:0",
					BaseContext: func(l net.Listener) context.Context {
						ready[i] <- l
						return context.Background()
					},
				}
			}
			done := make(chan error, 1)
			go func() { done <- serve(ctx, servers) }()
			listeners := make([]net.Listener, len(servers))
			for i := range listeners {
				select {
				case listeners[i] = <-ready[i]:
				case err := <-done:
					t.Fatalf("startup failed: %v", err)
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}

			var want error
			if tc.fail < 0 {
				cancel()
			} else {
				if err := listeners[tc.fail].Close(); err != nil {
					t.Fatal(err)
				}
				want = net.ErrClosed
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
