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
	"sync"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/joho/godotenv"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/application/capture"
	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/application/studio"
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
	"thoth/backend/internal/infra/persistence/studio"
	"thoth/backend/internal/infra/persistence/study"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/infra/studio"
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
	if cfg.DemoMode {
		svc.WithDemo(infraaccount.NewDemo(pool, domainsrs.New(), cfg.Location))
	}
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
	slog.InfoContext(ctx, "server starting", "port", cfg.Port, "app_tz", cfg.Location.String(), "allow_registration", cfg.AllowRegistration,
		"demo_enabled", cfg.DemoMode, "trust_caddy", cfg.TrustCaddy, "vision_enabled", visionEnabled,
		"tts_enabled", ttsEnabled, "metrics_enabled", cfg.MetricsAddr != "",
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
	seed, err := infraadmin.New(pool).SeedStarter(ctx, true)
	if err != nil {
		return fmt.Errorf("seed starter deck: %w", err)
	}
	if seed.Skipped {
		slog.DebugContext(ctx, "starter deck skipped, public decks exist")
	} else {
		slog.InfoContext(ctx, "starter deck seeded", "slug", seed.Slug, "words_inserted", seed.WordsInserted, "deck_words_linked", seed.DeckWordsLinked)
	}
	tokens := infrasecurity.NewJWTManager(cfg.JWTSecret, 7*24*time.Hour)
	accounts := applicationaccount.New(infraaccount.New(pool), infrasecurity.BcryptHasher{}, tokens, cfg.AllowRegistration)
	if err := accounts.EnsureSeedAdmin(ctx, cfg.SeedAdminEmail, cfg.SeedAdminPassword); err != nil {
		return errors.New("seed admin initialization failed")
	}
	slog.DebugContext(ctx, "seed admin ensured", "configured", cfg.SeedAdminEmail != "")
	srsEngine := domainsrs.New()
	if cfg.DemoMode {
		accounts = accounts.WithDemo(infraaccount.NewDemo(pool, srsEngine, cfg.Location), cfg.DemoUserEmail)
		if err := accounts.EnsureDemoUser(ctx); err != nil {
			return fmt.Errorf("demo user initialization failed: %w", err)
		}
		slog.DebugContext(ctx, "demo user ensured", "enabled", true)
	}
	metrics := inframetrics.New()
	metrics.RegisterDBPool(pool)
	var tts applicationdictionary.TTSProvider = infratts.NoopProvider{}
	if ttsEnabled {
		tts = infratts.NewAzureProvider(cfg.AzureSpeechKey, cfg.AzureSpeechRegion, cfg.TTSVoice).WithMetrics(metrics)
	}
	dictionary := applicationdictionary.New(infradictionary.New(pool), infratts.NewLocalAudioStore(cfg.AudioDir), tts)
	progress := infrastudy.NewProgress(pool)
	study := applicationstudy.New(infrastudy.NewCatalog(pool, cfg.PacksDir), progress, srsEngine, cfg.Location)
	corpus := applicationcorpus.New(infracorpus.New(pool))
	var vision applicationcapture.Vision = infracapture.NoopVisionClient{}
	if visionEnabled {
		vision = infracapture.NewOpenAIVisionClient(cfg.VisionBaseURL, cfg.VisionAPIKey, cfg.VisionModel).WithMetrics(metrics)
	}
	captures := applicationcapture.New(infrapersistencecapture.New(pool), infracapture.SanitizeImage, vision, cfg.CaptureDailyLimit, cfg.Location)
	studio := applicationstudio.New(infrapersistencestudio.New(pool), infrastudio.NewClient(), infrastudio.NewCache(), cfg.DemoMode)
	if cfg.StudioSyncEnabled {
		workerCtx, cancel := context.WithCancel(ctx)
		var worker sync.WaitGroup
		worker.Go(func() { studio.RunSync(workerCtx, cfg.StudioSyncInterval) })
		defer func() { cancel(); worker.Wait() }()
	}
	router := interfaceshttprouter.NewRouter(pool, tokens, accounts, study, dictionary, corpus, captures, studio, logger, metrics)
	if cfg.TrustCaddy {
		router = middleware.ClientIPFromHeader("X-Real-IP")(router)
	}
	server := &http.Server{
		Addr: ":" + cfg.Port, Handler: router,
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second,
	}
	var metricsServer *http.Server
	if cfg.MetricsAddr != "" {
		mux := http.NewServeMux()
		mux.Handle("GET /metrics", metrics.Handler())
		metricsServer = &http.Server{
			Addr: cfg.MetricsAddr, Handler: mux,
			ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
			WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second,
		}
	}
	var reset func(context.Context, time.Time) error
	if cfg.DemoMode {
		reset = accounts.ScheduledResetDemo
	}
	return serve(ctx, server, metricsServer, progress.PruneExpired, reset)
}

func serve(ctx context.Context, api, metrics *http.Server, prune func(context.Context) error, reset func(context.Context, time.Time) error) error {
	apiListener, err := new(net.ListenConfig).Listen(ctx, "tcp", api.Addr)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	if reset != nil {
		wg.Go(func() { runDemoResetSchedule(ctx, time.Now, reset) })
	}
	wg.Go(func() { pruneStudyReplays(ctx, prune) })
	if metrics != nil {
		listener, err := new(net.ListenConfig).Listen(ctx, "tcp", metrics.Addr)
		if err != nil {
			slog.ErrorContext(ctx, "metrics server failed to bind", "addr", metrics.Addr)
			metrics = nil
		} else {
			metricsAddr := listener.Addr().String()
			slog.InfoContext(ctx, "metrics server listening", "addr", metricsAddr)
			wg.Go(func() {
				if err := metrics.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
					slog.ErrorContext(ctx, "metrics server stopped", "addr", metricsAddr)
				}
			})
		}
	}

	var apiErr error
	slog.InfoContext(ctx, "server listening", "addr", apiListener.Addr().String())
	wg.Go(func() {
		defer cancel()
		if err := api.Serve(apiListener); !errors.Is(err, http.ErrServerClosed) {
			apiErr = err
		}
	})
	<-ctx.Done()
	slog.InfoContext(ctx, "server shutdown started")
	shutdown, stop := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer stop()
	for _, server := range []*http.Server{api, metrics} {
		if server != nil {
			wg.Go(func() {
				if err := server.Shutdown(shutdown); err != nil {
					_ = server.Close()
				}
			})
		}
	}
	wg.Wait()
	slog.InfoContext(ctx, "server stopped")
	return apiErr
}

func pruneStudyReplays(ctx context.Context, prune func(context.Context) error) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if err := prune(ctx); err != nil && ctx.Err() == nil {
			slog.WarnContext(ctx, "study replay cleanup failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func nextDemoReset(now time.Time) time.Time { return now.UTC().Truncate(time.Hour).Add(time.Hour) }

func runDemoResetSchedule(ctx context.Context, nowFn func() time.Time, resetFn func(context.Context, time.Time) error) {
	for ctx.Err() == nil {
		now := nowFn()
		timer := time.NewTimer(nextDemoReset(now).Sub(now))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			if ctx.Err() != nil {
				return
			}
			if err := resetFn(ctx, nowFn().UTC()); err != nil {
				slog.WarnContext(ctx, "scheduled demo reset failed", "err", err)
			} else {
				slog.InfoContext(ctx, "scheduled demo reset complete")
			}
		}
	}
}
