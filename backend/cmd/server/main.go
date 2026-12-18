package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/joho/godotenv"
	"golang.org/x/sync/errgroup"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/capture"
	"thoth/backend/internal/infra/config"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/logging"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/infra/persistence/account"
	"thoth/backend/internal/infra/persistence/admin"
	"thoth/backend/internal/infra/persistence/capture"
	"thoth/backend/internal/infra/persistence/corpus"
	"thoth/backend/internal/infra/persistence/dictionary"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/tts"
	"thoth/backend/internal/interfaces/cli"
	"thoth/backend/internal/interfaces/http/router"
)

func main() {
	os.Exit(execute(os.Args[1:]))
}

func execute(args []string) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	switch {
	case len(args) == 0 || len(args) == 1 && args[0] == "serve":
		_ = godotenv.Load(".env")
		_ = godotenv.Load("../.env")
		if err := run(ctx); err != nil {
			slog.ErrorContext(ctx, "server failed", "err", err)
			return 1
		}
		return 0
	case args[0] == "admin":
		return runAdmin(ctx, args[1:])
	default:
		fmt.Fprintln(os.Stderr, "Usage: thoth-server [serve | admin <command>]")
		return 2
	}
}

func runAdmin(ctx context.Context, args []string) int {
	if !interfacescli.AdminNeedsDatabase(args) {
		return interfacescli.RunAdmin(ctx, args, os.Stdin, os.Stdout, os.Stderr, nil, "")
	}
	cfg, err := infraconfig.LoadAdmin()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	slog.SetDefault(infralogging.New(os.Stderr, cfg.LogLevel, cfg.LogFormat))
	pool, err := infradatabase.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.ErrorContext(ctx, "database unavailable", "err", err)
		return 1
	}
	defer pool.Close()
	repo := infraadmin.New(pool)
	svc := applicationadmin.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, repo, repo)
	return interfacescli.RunAdmin(ctx, args, os.Stdin, os.Stdout, os.Stderr, svc, cfg.PacksDir)
}

func run(ctx context.Context) error {
	cfg, err := infraconfig.Load()
	if err != nil {
		return err
	}
	logger := infralogging.New(os.Stdout, cfg.LogLevel, cfg.LogFormat)
	slog.SetDefault(logger)
	slog.DebugContext(ctx, "config loaded")
	visionEnabled := strings.TrimSpace(cfg.VisionAPIKey) != "" && cfg.CaptureDailyLimit > 0
	ttsEnabled := strings.TrimSpace(cfg.AzureSpeechKey) != ""
	slog.InfoContext(ctx, "server starting", "port", cfg.Port, "app_tz", cfg.AppTZ, "allow_registration", cfg.AllowRegistration,
		"trust_caddy", cfg.TrustCaddy, "vision_enabled", visionEnabled, "tts_enabled", ttsEnabled, "metrics_enabled", cfg.MetricsAddr != "",
		"log_level", cfg.LogLevel.String(), "log_format", cfg.LogFormat)
	pool, err := infradatabase.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	slog.DebugContext(ctx, "database ready")
	if err := infradatabase.Migrate(ctx, pool); err != nil {
		return err
	}
	slog.DebugContext(ctx, "migrations complete")
	tokens := infrasecurity.NewJWTManager(cfg.JWTSecret, 7*24*time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, cfg.AllowRegistration)
	if err := accounts.EnsureSeedAdmin(ctx, cfg.SeedAdminEmail, cfg.SeedAdminPassword); err != nil {
		return errors.New("seed admin initialization failed")
	}
	slog.DebugContext(ctx, "seed admin ensured", "configured", cfg.SeedAdminEmail != "")
	var tts applicationdictionary.TTSProvider = infratts.NoopProvider{}
	if ttsEnabled {
		tts = infratts.NewAzureProvider(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, cfg.TTSVoice)
	}
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(cfg.AudioDir), tts)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, cfg.PacksDir), infrastudy.NewProgress(pool), domainsrs.New(), cfg.Location)
	corpus := applicationcorpus.New(infracorpus.New(pool))
	var vision applicationcapture.Vision = infracapture.NoopVisionClient{}
	if visionEnabled {
		vision = infracapture.NewOpenAIVisionClient(cfg.VisionBaseURL, cfg.VisionAPIKey, cfg.VisionModel)
	}
	captures := applicationcapture.New(infrapersistencecapture.New(pool), infracapture.NewLocalImageStore(cfg.CapturesDir), vision, cfg.CaptureDailyLimit, cfg.CaptureMaxPerUser, cfg.Location)
	drainCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	if err := captures.DrainPendingDeletes(drainCtx); err != nil {
		slog.WarnContext(ctx, "capture file cleanup pending")
	} else {
		slog.DebugContext(ctx, "pending capture deletes drained")
	}
	cancel()
	metrics := inframetrics.New()
	metrics.RegisterDBPool(pool)
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, corpus, captures, logger, metrics)
	if cfg.TrustCaddy {
		router = middleware.ClientIPFromHeader("X-Real-IP")(router)
	}
	server := &http.Server{
		Addr: ":" + cfg.Port, Handler: router,
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second,
	}
	servers := []*http.Server{server}
	if cfg.MetricsAddr != "" {
		mux := http.NewServeMux()
		mux.Handle("GET /metrics", metrics.Handler())
		servers = append(servers, &http.Server{
			Addr: cfg.MetricsAddr, Handler: mux,
			ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
			WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second,
		})
	}
	return serve(ctx, servers)
}

func serve(ctx context.Context, servers []*http.Server) error {
	listeners := make([]net.Listener, 0, len(servers))
	for _, server := range servers {
		listener, err := net.Listen("tcp", server.Addr)
		if err != nil {
			for _, bound := range listeners {
				_ = bound.Close()
			}
			return err
		}
		listeners = append(listeners, listener)
	}

	var group errgroup.Group
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	for i, server := range servers {
		message := "server listening"
		if i > 0 {
			message = "metrics server listening"
		}
		slog.InfoContext(ctx, message, "addr", listeners[i].Addr().String())
		group.Go(func() error {
			defer cancel()
			err := server.Serve(listeners[i])
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		})
	}
	<-ctx.Done()
	slog.InfoContext(ctx, "server shutdown started")
	shutdown, stop := context.WithTimeout(context.Background(), 15*time.Second)
	defer stop()
	for _, server := range servers {
		group.Go(func() error {
			if err := server.Shutdown(shutdown); err != nil {
				_ = server.Close()
				return err
			}
			return nil
		})
	}
	err := group.Wait()
	slog.InfoContext(ctx, "server stopped")
	return err
}
