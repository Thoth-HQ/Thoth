package infraconfig

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"
)

type Config struct {
	CapturesDir       string
	VisionAPIKey      string
	VisionBaseURL     string
	VisionModel       string
	CaptureDailyLimit int
	CaptureMaxPerUser int
	DatabaseURL       string
	Port              string
	AppTZ             string
	Location          *time.Location
	JWTSecret         string
	AllowRegistration bool
	TrustCaddy        bool
	SeedAdminEmail    string
	SeedAdminPassword string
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
	c := Config{
		CapturesDir:       env("CAPTURES_DIR", "./data/captures"),
		VisionAPIKey:      os.Getenv("VISION_API_KEY"),
		VisionBaseURL:     env("VISION_BASE_URL", env("LLM_BASE_URL", "https://api.openai.com/v1")),
		VisionModel:       env("VISION_MODEL", env("LLM_MODEL", "gpt-4o-mini")),
		DatabaseURL:       os.Getenv("DATABASE_URL"),
		Port:              env("PORT", "8080"),
		AppTZ:             env("APP_TZ", "Europe/Amsterdam"),
		JWTSecret:         os.Getenv("JWT_SECRET"),
		SeedAdminEmail:    strings.TrimSpace(os.Getenv("SEED_ADMIN_EMAIL")),
		SeedAdminPassword: os.Getenv("SEED_ADMIN_PASSWORD"),
		PacksDir:          env("PACKS_DIR", "./data/packs"),
		AudioDir:          env("AUDIO_DIR", "./data/audio"),
		AzureSpeechKey:    os.Getenv("AZURE_SPEECH_KEY"),
		AzureSpeechRegion: env("AZURE_SPEECH_REGION", "westeurope"),
		TTSVoice:          env("TTS_VOICE", "nl-NL-ColetteNeural"),
	}
	if strings.TrimSpace(c.DatabaseURL) == "" {
		return Config{}, errors.New("DATABASE_URL is required")
	}
	port, err := strconv.ParseUint(c.Port, 10, 16)
	if err != nil || port == 0 {
		return Config{}, errors.New("PORT must be between 1 and 65535")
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
	return c, nil
}
