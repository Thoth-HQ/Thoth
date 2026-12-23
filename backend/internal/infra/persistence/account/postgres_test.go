package infraaccount

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/security"
)

func testRepository(t *testing.T) (*Repository, pgx.Tx) {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := tx.Rollback(context.Background()); err != nil {
			t.Error(err)
		}
	})
	return New(tx), tx
}

func TestSeedAdminAndRegistration(t *testing.T) {
	for _, role := range []string{domainaccount.RoleAdmin, domainaccount.RoleUser} {
		t.Run(role, func(t *testing.T) {
			ctx := t.Context()
			repo, _ := testRepository(t)
			tokens := infrasecurity.NewJWTManager(rand.Text(), 7*24*time.Hour)
			s := applicationaccount.New(repo, infrasecurity.BcryptHasher{}, tokens, role == domainaccount.RoleUser)
			email := strings.ToLower(rand.Text()) + "@example.com"
			input := " " + strings.ToUpper(email) + " "
			password := rand.Text()
			if _, err := repo.FindByEmail(ctx, email); !errors.Is(err, domainaccount.ErrNotFound) {
				t.Fatal("missing user", err)
			}
			name := "Admin"
			if role == domainaccount.RoleAdmin {
				if err := s.EnsureSeedAdmin(ctx, input, password); err != nil {
					t.Fatal(err)
				}
			} else {
				name = "Learner"
				result, err := s.Register(ctx, input, password, " Learner ")
				if err != nil {
					t.Fatal(err)
				}
				claims, err := tokens.ParseToken(result.Token)
				if err != nil || claims.UserID != result.User.ID || claims.Role != role {
					t.Fatal("wrong registration token")
				}
			}
			before, err := repo.FindByEmail(ctx, email)
			if err != nil {
				t.Fatal(err)
			}
			u := before.User
			if u.ID <= 0 || u.Email != email || u.CreatedAt.IsZero() || u.DisplayName != name || u.Role != role {
				t.Fatal("incorrect user profile")
			}
			if err := s.EnsureSeedAdmin(ctx, email, rand.Text()); err != nil {
				t.Fatal(err)
			}
			if after, err := repo.FindByEmail(ctx, email); err != nil || after != before {
				t.Fatal("seed overwrote existing credentials", err)
			}
			login, err := s.Login(ctx, input, password)
			if err != nil || login.User != u {
				t.Fatal("failed login", err)
			}
			claims, err := tokens.ParseToken(login.Token)
			if err != nil || claims.UserID != u.ID || claims.Role != role {
				t.Fatal("incorrect login token")
			}
			if _, err := repo.Create(ctx, email, before.PasswordHash, name); !errors.Is(err, domainaccount.ErrEmailTaken) {
				t.Fatal("expected duplicate email", err)
			}
		})
	}
}

func TestAdminUsers(t *testing.T) {
	ctx := t.Context()
	repo, tx := testRepository(t)
	email := strings.ToLower(rand.Text()) + "@example.invalid"
	if _, err := repo.UpdatePasswordByEmail(ctx, email, rand.Text()); !errors.Is(err, domainaccount.ErrNotFound) {
		t.Fatal(err)
	}
	user, err := repo.CreateWithRole(ctx, email, rand.Text(), "Test", domainaccount.RoleAdmin)
	if err != nil || user.ID <= 0 || user.Role != domainaccount.RoleAdmin || user.DisplayName != "Test" {
		t.Fatal(err)
	}
	hash := rand.Text()
	updated, err := repo.UpdatePasswordByEmail(ctx, email, hash)
	if err != nil || updated != user {
		t.Fatal("profile changed", err)
	}
	creds, err := repo.FindByEmail(ctx, email)
	if err != nil || creds.PasswordHash != hash {
		t.Fatal("password reset failed", err)
	}
	other, err := repo.CreateWithRole(ctx, strings.ToLower(rand.Text())+"@example.invalid", rand.Text(), "", domainaccount.RoleUser)
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec(ctx, `INSERT INTO user_progress (user_id,word_id,status)
 SELECT $1,id,CASE lemma WHEN 'eten' THEN 'learned' WHEN 'leven' THEN 'mastered' ELSE 'new' END
 FROM words WHERE lemma IN ('eten','leven','fiets')`, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	users, err := repo.ListSummaries(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found, foundOther := false, false
	for i, u := range users {
		if i > 0 && users[i-1].ID >= u.ID {
			t.Fatal("incorrect order")
		}
		if u.ID == other.ID {
			foundOther = u.StudiedWords == 0
		}
		if u.ID == user.ID {
			found = u.Email == email && u.StudiedWords == 2 && u.Role == user.Role
		}
	}
	if !found || !foundOther {
		t.Fatal("missing summary")
	}
	if _, err := repo.CreateWithRole(ctx, email, hash, "", domainaccount.RoleUser); !errors.Is(err, domainaccount.ErrEmailTaken) {
		t.Fatal(err)
	}
}
