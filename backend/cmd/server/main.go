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

	"github.com/go-chi/chi/v5/middleware"
	"github.com/joho/godotenv"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/capture"
	"thoth/backend/internal/infra/config"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/capture"
	"thoth/backend/internal/infra/persistence/corpus"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/http/router"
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
	cfg, err := infraconfig.Load()
	if err != nil {
		return err
	}
	pool, err := infradatabase.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := infradatabase.Migrate(ctx, pool); err != nil {
		return err
	}
	tokens := infrasecurity.NewJWTManager(cfg.JWTSecret, 7*24*time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, cfg.AllowRegistration)
	if err := accounts.EnsureSeedAdmin(ctx, cfg.SeedAdminEmail, cfg.SeedAdminPassword); err != nil {
		return errors.New("seed admin initialization failed")
	}
	var tts applicationdictionary.TTSProvider = infratts.NoopProvider{}
	if strings.TrimSpace(cfg.AzureSpeechKey) != "" {
		tts = infratts.NewAzureProvider(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, cfg.TTSVoice)
	}
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(cfg.AudioDir), tts)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, cfg.PacksDir), infrastudy.NewProgress(pool), domainsrs.New(), cfg.Location)
	corpus := applicationcorpus.New(infracorpus.New(pool))
	var vision applicationcapture.Vision = infracapture.NoopVisionClient{}
	if strings.TrimSpace(cfg.VisionAPIKey) != "" && cfg.CaptureDailyLimit > 0 {
		vision = infracapture.NewOpenAIVisionClient(cfg.VisionBaseURL, cfg.VisionAPIKey, cfg.VisionModel)
	}
	captures := applicationcapture.New(infrapersistencecapture.New(pool), infracapture.NewLocalImageStore(cfg.CapturesDir), vision, cfg.CaptureDailyLimit, cfg.CaptureMaxPerUser, cfg.Location)
	drainCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	if err := captures.DrainPendingDeletes(drainCtx); err != nil {
		log.Print("capture file cleanup pending")
	}
	cancel()
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, corpus, captures)
	if cfg.TrustCaddy {
		router = middleware.ClientIPFromHeader("X-Real-IP")(router)
	}
	server := &http.Server{
		Addr: ":" + cfg.Port, Handler: router,
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second,
	}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 15*time.Second)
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
