package infraconfig

import (
	"fmt"
	"strings"
	"testing"
)

func setDefaults(t *testing.T) {
	t.Helper()
	for _, key := range strings.Fields("PORT APP_TZ ALLOW_REGISTRATION SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD AUDIO_DIR PACKS_DIR AZURE_SPEECH_KEY AZURE_SPEECH_REGION TTS_VOICE") {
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
	if c.Port != "8080" || c.AppTZ != "Europe/Amsterdam" || c.Location == nil || c.Location.String() != c.AppTZ || c.AllowRegistration || c.PacksDir != "./data/packs" || c.AudioDir != "./data/audio" || c.AzureSpeechRegion != "westeurope" || c.TTSVoice != "nl-NL-ColetteNeural" || c.AzureSpeechKey != "" || c.SeedAdminEmail != "" || c.SeedAdminPassword != "" {
		t.Fatal("unexpected configuration defaults")
	}
}

func TestInvalidConfig(t *testing.T) {
	setDefaults(t)
	for _, tc := range []struct{ name, key, value string }{
		{"no database", "DATABASE_URL", ""},
		{"no secret", "JWT_SECRET", ""},
		{"placeholder secret", "JWT_SECRET", "changeme"},
		{"short secret", "JWT_SECRET", strings.Repeat("é", 15)},
		{"timezone", "APP_TZ", "Invalid/Zone"},
		{"zero", "PORT", "0"},
		{"overflow", "PORT", "65536"},
		{"negative", "PORT", "-1"},
		{"nonnumeric", "PORT", "http"},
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
