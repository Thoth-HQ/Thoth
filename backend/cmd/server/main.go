package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/joho/godotenv"
	"thoth/backend/internal/auth"
	"thoth/backend/internal/config"
	"thoth/backend/internal/db"
	"thoth/backend/internal/httpapi"
	"thoth/backend/internal/lookup"
	"thoth/backend/internal/srs"
	"thoth/backend/internal/study"
)

func main() {
	_ = godotenv.Load(".env")
	_ = godotenv.Load("../.env")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	authSvc := auth.New(pool, cfg.JWTSecret, cfg.AllowRegistration)
	if err := authSvc.EnsureSeedAdmin(ctx, cfg.SeedAdminEmail, cfg.SeedAdminPassword); err != nil {
		return errors.New("seed admin initialization failed")
	}
	engine := srs.New()
	var tts lookup.TTSProvider = lookup.NoopTTSProvider{}
	if strings.TrimSpace(cfg.AzureSpeechKey) != "" {
		tts = lookup.NewAzureTTSProvider(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, cfg.TTSVoice)
	}
	lookupSvc := lookup.New(pool, cfg.AudioDir, tts)
	studySvc := study.New(pool, engine, cfg.Location)
	router := httpapi.NewRouter(pool, authSvc, studySvc, lookupSvc)
	server := &http.Server{
		Addr: ":" + cfg.Port, Handler: router,
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second,
	}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		if err := <-done; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
