package infraconfig

import (
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func setDefaults(t *testing.T) {
	t.Helper()
	for _, key := range strings.Fields("STUDIO_SYNC_ENABLED STUDIO_SYNC_INTERVAL LOG_LEVEL LOG_FORMAT PORT METRICS_ADDR TRUST_CADDY VISION_API_KEY VISION_BASE_URL VISION_MODEL LLM_API_KEY LLM_BASE_URL LLM_MODEL CAPTURE_DAILY_LIMIT APP_TZ ALLOW_REGISTRATION SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD DEMO_USER_EMAIL DEMO_MODE AUDIO_DIR PACKS_DIR AZURE_SPEECH_KEY AZURE_SPEECH_REGION TTS_VOICE") {
		t.Setenv(key, "")
	}
	t.Setenv("DATABASE_URL", "postgres://example.invalid/test")
	t.Setenv("JWT_SECRET", strings.Repeat("x", 16))
}

func TestDefaults(t *testing.T) {
	setDefaults(t)
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !c.StudioSyncEnabled || c.StudioSyncInterval != 6*time.Hour || c.LogLevel != slog.LevelInfo || c.LogFormat != "json" || c.Port != "8080" || c.Location == nil || c.Location.String() != "Europe/Amsterdam" || c.AllowRegistration || c.PacksDir != "./data/packs" || c.AudioDir != "./data/audio" || c.AzureSpeechRegion != "westeurope" || c.TTSVoice != "nl-NL-ColetteNeural" || c.AzureSpeechKey != "" || c.SeedAdminEmail != "" || c.SeedAdminPassword != "" || c.DemoUserEmail != "" || c.DemoMode {
		t.Fatal("unexpected configuration defaults")
	}
}

func TestInvalidConfig(t *testing.T) {
	setDefaults(t)
	for _, tc := range []struct{ name, key, value string }{
		{"sync", "STUDIO_SYNC_ENABLED", "sometimes"}, {"interval", "STUDIO_SYNC_INTERVAL", "59s"}, {"level", "LOG_LEVEL", "verbose"}, {"format", "LOG_FORMAT", "csv"},
		{"no database", "DATABASE_URL", ""},
		{"no secret", "JWT_SECRET", ""},
		{"placeholder secret", "JWT_SECRET", "changeme"},
		{"short secret", "JWT_SECRET", strings.Repeat("é", 15)},
		{"zero", "PORT", "0"},
		{"overflow", "PORT", "65536"},
		{"negative", "PORT", "-1"},
		{"nonnumeric", "PORT", "http"},
		{"proxy", "TRUST_CADDY", "invalid"},
		{"registration", "ALLOW_REGISTRATION", "sometimes"},
		{"missing password", "SEED_ADMIN_PASSWORD", ""},
		{"placeholder password", "SEED_ADMIN_PASSWORD", "changeme"},
		{"short password", "SEED_ADMIN_PASSWORD", "1234567"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("SEED_ADMIN_EMAIL", "admin@example.invalid")
			t.Setenv("SEED_ADMIN_PASSWORD", strings.Repeat("y", 8))
			t.Setenv(tc.key, tc.value)
			if _, err := Load(); err == nil || !strings.Contains(err.Error(), tc.key) {
				t.Fatalf("expected validation failure for %s", tc.key)
			}
		})
	}
	t.Setenv("SEED_ADMIN_PASSWORD", strings.Repeat("y", 8))
	if _, err := Load(); err == nil {
		t.Fatal("accepted password without email")
	}
}

func TestOverrides(t *testing.T) {
	setDefaults(t)
	t.Setenv("SEED_ADMIN_EMAIL", "admin@example.invalid")
	t.Setenv("SEED_ADMIN_PASSWORD", strings.Repeat("y", 8))
	t.Setenv("AZURE_SPEECH_KEY", strings.Repeat("z", 10))
	t.Setenv("APP_TZ", "UTC")
	t.Setenv("PACKS_DIR", "/packs")
	t.Setenv("PORT", "65535")
	for value, want := range map[string]bool{"true": true, "false": false, "1": true, "0": false} {
		t.Setenv("ALLOW_REGISTRATION", value)
		c, err := Load()
		if err != nil {
			t.Fatal(err)
		}
		if c.AllowRegistration != want || c.Location.String() != "Europe/Amsterdam" || c.Port != "65535" || c.PacksDir != "/packs" {
			t.Fatal("incorrect override")
		}
		formatted := fmt.Sprintf("%v %+v %#v", c, c, c)
		for _, secret := range []string{c.DatabaseURL, c.JWTSecret, c.SeedAdminPassword, c.AzureSpeechKey} {
			if secret == "" || strings.Contains(formatted, secret) {
				t.Fatal("secret missing or exposed by formatting")
			}
		}
	}
}

func TestCaptureConfig(t *testing.T) {
	setDefaults(t)
	c, err := Load()
	if err != nil || c.VisionModel != "gpt-4o-mini" || c.VisionBaseURL != "https://api.openai.com/v1" || c.CaptureDailyLimit != 20 {
		t.Fatal("defaults")
	}
	for _, key := range []string{"API_KEY", "BASE_URL", "MODEL"} {
		t.Setenv("LLM_"+key, "fallback")
	}
	c, err = Load()
	if err != nil || c.VisionAPIKey != "" || c.VisionBaseURL != "https://api.openai.com/v1" || c.VisionModel != "gpt-4o-mini" {
		t.Fatal("unexpected LLM_* inheritance or defaults")
	}
	t.Setenv("VISION_API_KEY", "direct-secret")
	t.Setenv("VISION_BASE_URL", "https://vision.example.invalid/v1")
	t.Setenv("VISION_MODEL", "vision-custom")
	c, err = Load()
	if err != nil || c.VisionAPIKey != "direct-secret" || c.VisionBaseURL != "https://vision.example.invalid/v1" || c.VisionModel != "vision-custom" || strings.Contains(fmt.Sprintf("%v %+v %#v", c, c, c), "direct-secret") {
		t.Fatal("override or redaction")
	}
	t.Setenv("VISION_API_KEY", "")
	for _, v := range []string{"-1", "1001", "nan", "0", "1000"} {
		t.Setenv("CAPTURE_DAILY_LIMIT", v)
		_, err = Load()
		if (err == nil) != (v == "0" || v == "1000") {
			t.Fatal(v)
		}
	}
}

func TestAdminConfig(t *testing.T) {
	setDefaults(t)
	c, err := LoadAdmin()
	if err != nil || c.PacksDir != "./data/packs" || c.LogLevel != slog.LevelInfo || c.LogFormat != "json" || c.DatabaseURL == "" {
		t.Fatal(c, err)
	}
	if fmt.Sprintf("%v %#v", c, c) != "AdminConfig{redacted} AdminConfig{redacted}" {
		t.Fatal("admin config leaked")
	}
	t.Setenv("LOG_FORMAT", "TeXt")
	t.Setenv("PACKS_DIR", "/test")
	for level, want := range map[string]slog.Level{"DEBUG": slog.LevelDebug, "inFo": slog.LevelInfo, "warn": slog.LevelWarn, "ERROR": slog.LevelError} {
		t.Setenv("LOG_LEVEL", level)
		cfg, err := Load()
		if err != nil || cfg.LogLevel != want || cfg.LogFormat != "text" {
			t.Fatal(cfg, err)
		}
	}
	t.Setenv("LOG_LEVEL", "ERROR")
	t.Setenv("PORT", "bad")
	t.Setenv("APP_TZ", "bad")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SEED_ADMIN_EMAIL", "bad")
	c, err = LoadAdmin()
	if err != nil || c.PacksDir != "/test" || c.LogLevel != slog.LevelError || c.LogFormat != "text" {
		t.Fatal(c, err)
	}
	for key, value := range map[string]string{"DATABASE_URL": "", "LOG_LEVEL": "trace", "LOG_FORMAT": "other"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, value)
			if _, err := LoadAdmin(); err == nil || !strings.Contains(err.Error(), key) {
				t.Fatal(err)
			}
		})
	}
}

func TestMetricsAddr(t *testing.T) {
	setDefaults(t)
	for _, addr := range []string{"", ":9090", "127.0.0.1:9090", "[::1]:9090"} {
		t.Setenv("METRICS_ADDR", addr)
		if c, err := Load(); err != nil || c.MetricsAddr != addr {
			t.Errorf("METRICS_ADDR %q: got %q, %v", addr, c.MetricsAddr, err)
		}
	}
	for _, addr := range []string{"9090", ":0", ":70000", ":abc"} {
		t.Setenv("METRICS_ADDR", addr)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "METRICS_ADDR") {
			t.Errorf("accepted invalid METRICS_ADDR %q or wrong error: %v", addr, err)
		}
	}
}

func TestDemoConfig(t *testing.T) {
	setDefaults(t)
	t.Setenv("DEMO_USER_EMAIL", " Demo@Example.INVALID ")
	if _, err := Load(); err == nil {
		t.Fatal("implicit demo")
	}
	t.Setenv("DEMO_MODE", "true")
	if c, err := Load(); err != nil || !c.DemoMode || c.DemoUserEmail != "demo@example.invalid" {
		t.Fatal(c, err)
	}
	if a, err := LoadAdmin(); err != nil || !a.DemoMode || a.Location.String() != "Europe/Amsterdam" {
		t.Fatal(a, err)
	}
	t.Setenv("DEMO_USER_EMAIL", "")
	if c, err := Load(); err != nil || c.DemoUserEmail != "demo@demo.thothlang.app" {
		t.Fatal(c, err)
	}
	for k, v := range map[string]string{"DEMO_MODE": "invalid", "DEMO_USER_EMAIL": "invalid", "ALLOW_REGISTRATION": "true", "SEED_ADMIN_PASSWORD": "x", "SEED_ADMIN_EMAIL": "admin@example.invalid"} {
		t.Run(k, func(t *testing.T) {
			t.Setenv(k, v)
			if k == "SEED_ADMIN_EMAIL" {
				t.Setenv("SEED_ADMIN_PASSWORD", strings.Repeat("x", 10))
			}
			if _, err := Load(); err == nil {
				t.Fatal("accepted conflicting config")
			}
		})
	}
}

func TestStudioDemoOverride(t *testing.T) {
	setDefaults(t)
	t.Setenv("DEMO_MODE", "true")
	cfg, err := Load()
	if err != nil || cfg.StudioSyncEnabled {
		t.Fatal(err)
	}
	t.Setenv("STUDIO_SYNC_ENABLED", "true")
	t.Setenv("STUDIO_SYNC_INTERVAL", "0")
	cfg, err = Load()
	if err != nil || !cfg.StudioSyncEnabled || cfg.StudioSyncInterval != 0 {
		t.Fatal(err)
	}
}
