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
	for _, key := range strings.Fields("LOG_LEVEL LOG_FORMAT PORT METRICS_ADDR TRUST_CADDY CAPTURES_DIR VISION_API_KEY VISION_BASE_URL VISION_MODEL LLM_API_KEY LLM_BASE_URL LLM_MODEL CAPTURE_DAILY_LIMIT CAPTURE_MAX_PER_USER APP_TZ ALLOW_REGISTRATION SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD DEMO_USER_EMAIL DEMO_RESET_IDLE_MINUTES AUDIO_DIR PACKS_DIR AZURE_SPEECH_KEY AZURE_SPEECH_REGION TTS_VOICE") {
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
	if c.LogLevel != slog.LevelInfo || c.LogFormat != "json" || c.Port != "8080" || c.AppTZ != "Europe/Amsterdam" || c.Location == nil || c.Location.String() != c.AppTZ || c.AllowRegistration || c.PacksDir != "./data/packs" || c.AudioDir != "./data/audio" || c.AzureSpeechRegion != "westeurope" || c.TTSVoice != "nl-NL-ColetteNeural" || c.AzureSpeechKey != "" || c.SeedAdminEmail != "" || c.SeedAdminPassword != "" || c.DemoUserEmail != "" || c.DemoResetIdle != 15*time.Minute {
		t.Fatal("unexpected configuration defaults")
	}
}

func TestInvalidConfig(t *testing.T) {
	setDefaults(t)
	for _, tc := range []struct{ name, key, value string }{
		{"level", "LOG_LEVEL", "verbose"}, {"format", "LOG_FORMAT", "csv"},
		{"no database", "DATABASE_URL", ""},
		{"no secret", "JWT_SECRET", ""},
		{"placeholder secret", "JWT_SECRET", "changeme"},
		{"short secret", "JWT_SECRET", strings.Repeat("é", 15)},
		{"timezone", "APP_TZ", "Invalid/Zone"},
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
		if c.AllowRegistration != want || c.Location.String() != "UTC" || c.Port != "65535" || c.PacksDir != "/packs" {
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
	if err != nil || c.CapturesDir != "./data/captures" || c.VisionModel != "gpt-4o-mini" || c.VisionBaseURL != "https://api.openai.com/v1" || c.CaptureDailyLimit != 20 || c.CaptureMaxPerUser != 500 {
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
	t.Setenv("CAPTURES_DIR", "/captures")
	c, err = Load()
	if err != nil || c.VisionAPIKey != "direct-secret" || c.VisionBaseURL != "https://vision.example.invalid/v1" || c.VisionModel != "vision-custom" || c.CapturesDir != "/captures" || strings.Contains(fmt.Sprintf("%v %+v %#v", c, c, c), "direct-secret") {
		t.Fatal("override or redaction")
	}
	t.Setenv("VISION_API_KEY", "")
	for _, v := range []string{"0", "10001", "nan", "1", "10000"} {
		t.Setenv("CAPTURE_MAX_PER_USER", v)
		_, err = Load()
		if (err == nil) != (v == "1" || v == "10000") {
			t.Fatal(v)
		}
	}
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
	t.Setenv("SEED_ADMIN_EMAIL", "admin@example.invalid")
	t.Setenv("SEED_ADMIN_PASSWORD", strings.Repeat("y", 8))
	c, err := Load()
	if err != nil || c.DemoUserEmail != "demo@example.invalid" || c.DemoResetIdle != 15*time.Minute {
		t.Fatalf("unexpected demo config: %+v %v", c, err)
	}
	t.Setenv("DEMO_USER_EMAIL", "bad-email")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "DEMO_USER_EMAIL") {
		t.Fatalf("expected invalid email error, got %v", err)
	}
	t.Setenv("DEMO_USER_EMAIL", "ADMIN@example.invalid")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "DEMO_USER_EMAIL") {
		t.Fatalf("expected admin collision error, got %v", err)
	}
	t.Setenv("DEMO_USER_EMAIL", "demo@example.invalid")
	for _, v := range []string{"0", "1441", "nan", "1", "1440"} {
		t.Setenv("DEMO_RESET_IDLE_MINUTES", v)
		got, err := Load()
		valid := v == "1" || v == "1440"
		if (err == nil) != valid {
			t.Fatalf("DEMO_RESET_IDLE_MINUTES=%q: err=%v, wantValid=%v", v, err, valid)
		}
		if valid && got.DemoResetIdle != map[string]time.Duration{"1": time.Minute, "1440": 1440 * time.Minute}[v] {
			t.Fatalf("DEMO_RESET_IDLE_MINUTES=%q: got %v", v, got.DemoResetIdle)
		}
	}
}
