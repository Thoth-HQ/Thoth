package infraconfig

import (
	"errors"
	"log/slog"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"

	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/logging"
)

type AdminConfig struct {
	DemoMode    bool
	Location    *time.Location
	DatabaseURL string
	PacksDir    string
	LogLevel    slog.Level
	LogFormat   string
}

func (AdminConfig) String() string   { return "AdminConfig{redacted}" }
func (AdminConfig) GoString() string { return "AdminConfig{redacted}" }

func LoadAdmin() (AdminConfig, error) {
	c := AdminConfig{DatabaseURL: os.Getenv("DATABASE_URL"), PacksDir: env("PACKS_DIR", "./data/packs")}
	if strings.TrimSpace(c.DatabaseURL) == "" {
		return AdminConfig{}, errors.New("DATABASE_URL is required")
	}
	var err error
	c.Location, err = time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		return AdminConfig{}, err
	}
	c.DemoMode, err = strconv.ParseBool(env("DEMO_MODE", "false"))
	if err != nil {
		return AdminConfig{}, errors.New("DEMO_MODE must be boolean")
	}
	if c.LogLevel, err = infralogging.ParseLevel(os.Getenv("LOG_LEVEL")); err != nil {
		return AdminConfig{}, err
	}
	if c.LogFormat, err = infralogging.ParseFormat(os.Getenv("LOG_FORMAT")); err != nil {
		return AdminConfig{}, err
	}
	return c, nil
}

type Config struct {
	LogLevel          slog.Level
	LogFormat         string
	VisionAPIKey      string
	VisionBaseURL     string
	VisionModel       string
	CaptureDailyLimit int
	DatabaseURL       string
	Port              string
	MetricsAddr       string
	Location          *time.Location
	JWTSecret         string
	AllowRegistration bool
	TrustCaddy        bool
	SeedAdminEmail    string
	SeedAdminPassword string
	DemoUserEmail     string
	DemoMode          bool
	AudioDir          string
	PacksDir          string
	AzureSpeechKey    string
	AzureSpeechRegion string
	TTSVoice          string

	StudioSyncEnabled  bool
	StudioSyncInterval time.Duration
}

func (Config) String() string   { return "Config{redacted}" }
func (Config) GoString() string { return "Config{redacted}" }

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func Load() (Config, error) {
	base, err := LoadAdmin()
	if err != nil {
		return Config{}, err
	}
	c := Config{
		LogLevel:          base.LogLevel,
		LogFormat:         base.LogFormat,
		VisionAPIKey:      os.Getenv("VISION_API_KEY"),
		VisionBaseURL:     env("VISION_BASE_URL", "https://api.openai.com/v1"),
		VisionModel:       env("VISION_MODEL", "gpt-4o-mini"),
		DatabaseURL:       base.DatabaseURL,
		Port:              env("PORT", "8080"),
		MetricsAddr:       os.Getenv("METRICS_ADDR"),
		JWTSecret:         os.Getenv("JWT_SECRET"),
		SeedAdminEmail:    strings.TrimSpace(os.Getenv("SEED_ADMIN_EMAIL")),
		SeedAdminPassword: os.Getenv("SEED_ADMIN_PASSWORD"),
		DemoUserEmail:     domainaccount.NormalizeEmail(os.Getenv("DEMO_USER_EMAIL")),
		PacksDir:          base.PacksDir,
		AudioDir:          env("AUDIO_DIR", "./data/audio"),
		AzureSpeechKey:    os.Getenv("AZURE_SPEECH_KEY"),
		AzureSpeechRegion: env("AZURE_SPEECH_REGION", "westeurope"),
		TTSVoice:          env("TTS_VOICE", "nl-NL-ColetteNeural"),
	}
	port, err := strconv.ParseUint(c.Port, 10, 16)
	if err != nil || port == 0 {
		return Config{}, errors.New("PORT must be between 1 and 65535")
	}
	if c.MetricsAddr != "" {
		_, port, splitErr := net.SplitHostPort(c.MetricsAddr)
		n, portErr := strconv.ParseUint(port, 10, 16)
		if splitErr != nil || portErr != nil || n == 0 {
			return Config{}, errors.New("METRICS_ADDR requires host:port with port between 1 and 65535")
		}
	}
	c.CaptureDailyLimit, err = strconv.Atoi(env("CAPTURE_DAILY_LIMIT", "20"))
	if err != nil || c.CaptureDailyLimit < 0 || c.CaptureDailyLimit > 1000 {
		return Config{}, errors.New("CAPTURE_DAILY_LIMIT must be between 0 and 1000")
	}
	c.Location = base.Location
	c.DemoMode = base.DemoMode
	c.StudioSyncEnabled, err = strconv.ParseBool(env("STUDIO_SYNC_ENABLED", strconv.FormatBool(!c.DemoMode)))
	if err != nil {
		return Config{}, errors.New("STUDIO_SYNC_ENABLED must be boolean")
	}
	c.StudioSyncInterval, err = time.ParseDuration(env("STUDIO_SYNC_INTERVAL", "6h"))
	if err != nil || c.StudioSyncInterval != 0 && c.StudioSyncInterval < time.Minute {
		return Config{}, errors.New("STUDIO_SYNC_INTERVAL must be zero or at least one minute")
	}
	if utf8.RuneCountInString(strings.TrimSpace(c.JWTSecret)) < 16 {
		return Config{}, errors.New("JWT_SECRET requires at least 16 characters")
	}
	c.TrustCaddy, err = strconv.ParseBool(env("TRUST_CADDY", "false"))
	if err != nil {
		return Config{}, errors.New("TRUST_CADDY must be boolean")
	}
	c.AllowRegistration, err = strconv.ParseBool(env("ALLOW_REGISTRATION", "false"))
	if err != nil {
		return Config{}, errors.New("ALLOW_REGISTRATION must be boolean")
	}
	if c.SeedAdminEmail == "" && c.SeedAdminPassword != "" {
		return Config{}, errors.New("SEED_ADMIN_PASSWORD requires SEED_ADMIN_EMAIL")
	}
	password := strings.TrimSpace(c.SeedAdminPassword)
	if c.SeedAdminEmail != "" && (password == "changeme" || utf8.RuneCountInString(password) < 8) {
		return Config{}, errors.New("SEED_ADMIN_PASSWORD requires at least 8 characters and cannot be a placeholder")
	}
	if !c.DemoMode && c.DemoUserEmail != "" {
		return Config{}, errors.New("DEMO_USER_EMAIL requires DEMO_MODE=true")
	}
	if c.DemoMode {
		if c.AllowRegistration || c.SeedAdminEmail != "" || c.SeedAdminPassword != "" {
			return Config{}, errors.New("DEMO_MODE conflicts with registration or seed admin")
		}
		if c.DemoUserEmail == "" {
			c.DemoUserEmail = domainaccount.DefaultDemoEmail
		}
		if domainaccount.ValidateEmail(c.DemoUserEmail) != nil {
			return Config{}, errors.New("DEMO_USER_EMAIL must be a valid email")
		}
	}
	return c, nil
}
