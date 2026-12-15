package infradatabase

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := Open(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func TestOpenRedactsCredentials(t *testing.T) {
	_, err := Open(context.Background(), "postgres://user:private@example.invalid:badport/db")
	if err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal("expected sanitized connection error")
	}
}

func TestOpenSession(t *testing.T) {
	pool := testPool(t)
	var statement, idle int
	var now time.Time
	err := pool.QueryRow(t.Context(), `SELECT
		(SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout'),
		(SELECT setting::int FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout'),
		now()`).Scan(&statement, &idle, &now)
	if err != nil || statement != 15000 || idle != 15000 || now.Location() != time.UTC {
		t.Fatal("expected 15 second timeouts and UTC timestamps")
	}
}

func TestFreshSchema(t *testing.T) {
	ctx := context.Background()
	admin := testPool(t)
	schema := fmt.Sprintf("thoth_test_%d", time.Now().UnixNano())
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal("cannot create test schema")
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(ctx, "DROP SCHEMA IF EXISTS "+quoted+" CASCADE"); err != nil {
			t.Error("cannot remove test schema")
		}
	})
	cfg := admin.Config()
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal("cannot open test schema pool")
	}
	t.Cleanup(pool.Close)
	var first time.Time
	for i := 0; i < 2; i++ {
		if err := Migrate(ctx, pool); err != nil {
			t.Fatal(err)
		}
		var applied time.Time
		if err := pool.QueryRow(ctx, `SELECT applied_at FROM schema_migrations WHERE version='001_init.sql'`).Scan(&applied); err != nil {
			t.Fatal("missing initial migration")
		}
		if i > 0 && !first.Equal(applied) {
			t.Fatal("migration timestamp changed")
		}
		first = applied
	}
	tables := strings.Fields("users decks user_deck_settings words deck_words user_progress review_logs daily_checkins dict_entries dict_forms study_operations schema_migrations")
	var count int
	err = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables
 WHERE table_schema=$1 AND table_name=ANY($2::text[]) AND table_type='BASE TABLE'`, schema, tables).Scan(&count)
	if err != nil || count != len(tables) {
		t.Fatalf("found %d of %d required tables", count, len(tables))
	}
}

func TestPhase1Preserved(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	snapshot := func() map[string]string {
		t.Helper()
		sums := make(map[string]string)
		for table, want := range map[string]int{"words": 20, "decks": 6, "dict_entries": 138944} {
			var count int
			var sum string
			err := pool.QueryRow(ctx, `SELECT count(*), sum(hashtextextended(r::text,0))::text FROM `+pgx.Identifier{table}.Sanitize()+` AS r`).Scan(&count, &sum)
			if err != nil {
				t.Fatalf("cannot read Phase 1 table %s", table)
			}
			if count != want {
				t.Fatalf("%s has %d rows, want %d", table, count, want)
			}
			sums[table] = sum
		}
		return sums
	}
	before := snapshot()
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	for table, sum := range snapshot() {
		if sum != before[table] {
			t.Errorf("%s contents changed", table)
		}
	}
}
