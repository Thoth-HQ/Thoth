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
	CapturesDir       string
	VisionAPIKey      string
	VisionBaseURL     string
	VisionModel       string
	CaptureDailyLimit int
	CaptureMaxPerUser int
	DatabaseURL       string
	Port              string
	MetricsAddr       string
	AppTZ             string
	Location          *time.Location
	JWTSecret         string
	AllowRegistration bool
	TrustCaddy        bool
	SeedAdminEmail    string
	SeedAdminPassword string
	DemoUserEmail     string
	DemoResetIdle     time.Duration
	AudioDir          string
	PacksDir          string
	AzureSpeechKey    string
	AzureSpeechRegion string
	TTSVoice          string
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
		CapturesDir:       env("CAPTURES_DIR", "./data/captures"),
		VisionAPIKey:      os.Getenv("VISION_API_KEY"),
		VisionBaseURL:     env("VISION_BASE_URL", "https://api.openai.com/v1"),
		VisionModel:       env("VISION_MODEL", "gpt-4o-mini"),
		DatabaseURL:       base.DatabaseURL,
		Port:              env("PORT", "8080"),
		MetricsAddr:       os.Getenv("METRICS_ADDR"),
		AppTZ:             env("APP_TZ", "Europe/Amsterdam"),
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
	c.CaptureMaxPerUser, err = strconv.Atoi(env("CAPTURE_MAX_PER_USER", "500"))
	if err != nil || c.CaptureMaxPerUser < 1 || c.CaptureMaxPerUser > 10000 {
		return Config{}, errors.New("CAPTURE_MAX_PER_USER must be between 1 and 10000")
	}
	c.Location, err = time.LoadLocation(c.AppTZ)
	if err != nil {
		return Config{}, errors.New("invalid APP_TZ")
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
	demoIdleMinutes, err := strconv.Atoi(env("DEMO_RESET_IDLE_MINUTES", "15"))
	if err != nil || demoIdleMinutes < 1 || demoIdleMinutes > 1440 {
		return Config{}, errors.New("DEMO_RESET_IDLE_MINUTES must be between 1 and 1440")
	}
	c.DemoResetIdle = time.Duration(demoIdleMinutes) * time.Minute
	if c.DemoUserEmail != "" {
		if err := domainaccount.ValidateEmail(c.DemoUserEmail); err != nil {
			return Config{}, errors.New("DEMO_USER_EMAIL must be a valid email")
		}
		if c.SeedAdminEmail != "" && c.DemoUserEmail == domainaccount.NormalizeEmail(c.SeedAdminEmail) {
			return Config{}, errors.New("DEMO_USER_EMAIL cannot match SEED_ADMIN_EMAIL")
		}
	}
	return c, nil
}
