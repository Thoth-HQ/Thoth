package domainaccount

import (
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	DefaultDemoEmail = "demo@demo.thothlang.app"
	RoleAdmin        = "admin"
	RoleUser         = "user"
	MaxPasswordBytes = 72
)

type User struct {
	ID                 int64
	Email              string
	DisplayName        string
	Role               string
	CreatedAt          time.Time
	IsDemo             bool
	DemoSessionVersion int32
}

type Credentials struct {
	User         User
	PasswordHash string
}

func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

func ValidateEmail(email string) error {
	addr, err := mail.ParseAddress(email)
	_, domain, ok := strings.Cut(email, "@")
	if err != nil || addr.Address != email || !ok || !strings.Contains(domain, ".") || strings.IndexFunc(email, unicode.IsSpace) >= 0 {
		return ErrInvalidInput
	}
	return nil
}

func ValidatePassword(password string) error {
	if len(password) > MaxPasswordBytes || utf8.RuneCountInString(password) < 8 {
		return ErrInvalidInput
	}
	return nil
}

func ValidateSeedPassword(password string) error {
	if password == "changeme" {
		return ErrInvalidInput
	}
	return ValidatePassword(password)
}

type UserSummary struct {
	ID           int64
	Email        string
	DisplayName  string
	Role         string
	CreatedAt    time.Time
	StudiedWords int64
}

func ValidateRole(role string) error {
	if role != RoleUser && role != RoleAdmin {
		return ErrInvalidInput
	}
	return nil
}
