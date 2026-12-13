package auth

import (
	"context"
	"errors"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

var (
	ErrInvalidCredentials   = errors.New("invalid credentials")
	ErrRegistrationDisabled = errors.New("registration disabled")
	ErrEmailTaken           = errors.New("email taken")
	ErrInvalidInput         = errors.New("invalid input")
	ErrUnauthorized         = errors.New("unauthorized")
)

const dummyHash = "$2b$10$012345678901234567890u0MddFRmvv809YSSqlHiS9p1IEXUhP8S"

type User struct {
	ID          int64     `json:"id"`
	Email       string    `json:"email"`
	DisplayName string    `json:"display_name"`
	Role        string    `json:"role"`
	CreatedAt   time.Time `json:"created_at"`
}

type AuthResult struct {
	Token string `json:"token"`
	User  User   `json:"user"`
}

type Service struct {
	pool              *pgxpool.Pool
	jwtSecret         []byte
	allowRegistration bool
	tokenTTL          time.Duration
	now               func() time.Time
}

func New(pool *pgxpool.Pool, jwtSecret string, allowRegistration bool) *Service {
	return &Service{
		pool:              pool,
		jwtSecret:         []byte(jwtSecret),
		allowRegistration: allowRegistration,
		tokenTTL:          7 * 24 * time.Hour,
		now:               time.Now,
	}
}

func (s *Service) AllowRegistration() bool { return s.allowRegistration }

func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

func hashCredentials(email, password string) ([]byte, error) {
	addr, err := mail.ParseAddress(email)
	_, domain, ok := strings.Cut(email, "@")
	if err != nil || addr.Address != email || !ok || !strings.Contains(domain, ".") || strings.IndexFunc(email, unicode.IsSpace) >= 0 {
		return nil, ErrInvalidInput
	}
	if len(password) > 72 || utf8.RuneCountInString(password) < 8 {
		return nil, ErrInvalidInput
	}
	return bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
}

func (s *Service) EnsureSeedAdmin(ctx context.Context, email, password string) error {
	email = normalizeEmail(email)
	if email == "" {
		return nil
	}
	if password == "changeme" {
		return ErrInvalidInput
	}
	hash, err := hashCredentials(email, password)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `INSERT INTO users (email, password_hash, display_name, role)
        VALUES ($1, $2, 'Admin', 'admin') ON CONFLICT (email) DO NOTHING`, email, string(hash))
	return err
}

func (s *Service) Register(ctx context.Context, email, password, displayName string) (AuthResult, error) {
	if !s.allowRegistration {
		return AuthResult{}, ErrRegistrationDisabled
	}
	email = normalizeEmail(email)
	hash, err := hashCredentials(email, password)
	if err != nil {
		return AuthResult{}, err
	}
	var u User
	err = s.pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, display_name, role)
        VALUES ($1, $2, $3, 'user')
        RETURNING id, email, display_name, role, created_at`, email, string(hash), strings.TrimSpace(displayName)).
		Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.CreatedAt)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return AuthResult{}, ErrEmailTaken
		}
		return AuthResult{}, err
	}
	return s.issue(u)
}

func (s *Service) Login(ctx context.Context, email, password string) (AuthResult, error) {
	if len(password) > 72 {
		return AuthResult{}, ErrInvalidCredentials
	}
	var u User
	var hash string
	err := s.pool.QueryRow(ctx, `SELECT id, email, password_hash, display_name, role, created_at
        FROM users WHERE email = $1`, normalizeEmail(email)).
		Scan(&u.ID, &u.Email, &hash, &u.DisplayName, &u.Role, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = bcrypt.CompareHashAndPassword([]byte(dummyHash), []byte(password))
		return AuthResult{}, ErrInvalidCredentials
	}
	if err != nil {
		return AuthResult{}, err
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil {
		return AuthResult{}, ErrInvalidCredentials
	}
	return s.issue(u)
}
