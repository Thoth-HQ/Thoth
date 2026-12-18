package infradatabase

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/db/migrations"
)

func Open(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, errors.New("invalid DATABASE_URL")
	}
	const statementTimeoutMS = 15000
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = strconv.Itoa(statementTimeoutMS)
	cfg.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = "15000"
	cfg.AfterConnect = func(_ context.Context, conn *pgx.Conn) error {
		conn.TypeMap().RegisterType(&pgtype.Type{
			Name: "timestamptz", OID: pgtype.TimestamptzOID,
			Codec: &pgtype.TimestamptzCodec{ScanLocation: time.UTC},
		})
		return nil
	}
	cfg.MaxConns = 15
	cfg.MinConns = 2
	cfg.MaxConnLifetime = 30 * time.Minute
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.HealthCheckPeriod = time.Minute
	start := time.Now()
	slog.DebugContext(ctx, "database pool opening", "max_conns", cfg.MaxConns, "min_conns", cfg.MinConns, "statement_timeout_ms", statementTimeoutMS)
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, errors.New("cannot create database pool")
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, errors.New("database ping failed")
	}
	slog.DebugContext(ctx, "database pool ready", "duration_ms", time.Since(start).Milliseconds())
	return pool, nil
}

var sqlState = regexp.MustCompile("^[0-9A-Z]{5}$")

func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	files, err := fs.Glob(migrations.FS, "*.sql")
	if err != nil {
		return err
	}
	for _, version := range files {
		start := time.Now()
		var applied bool
		sql, err := migrations.FS.ReadFile(version)
		if err != nil {
			return err
		}
		err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, "SET LOCAL statement_timeout = '120000'; SET LOCAL lock_timeout = '15000'"); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('thoth.schema_migrations'))`); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
				version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
			)`); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version=$1)`, version).Scan(&applied); err != nil || applied {
				return err
			}
			if _, err := tx.Exec(ctx, string(sql)); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO schema_migrations(version) VALUES ($1)`, version)
			return err
		})
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && sqlState.MatchString(pgErr.Code) {
				return fmt.Errorf("database migration %s failed (SQLSTATE %s)", version, pgErr.Code)
			}
			return fmt.Errorf("database migration %s failed", version)
		}
		if applied {
			slog.DebugContext(ctx, "migration already applied", "version", version)
		} else {
			slog.InfoContext(ctx, "migration applied", "version", version, "duration_ms", time.Since(start).Milliseconds())
		}
	}
	return nil
}

type MigrationInfo struct {
	Applied []string
	Pending []string
}

func MigrationStatus(ctx context.Context, pool *pgxpool.Pool) (MigrationInfo, error) {
	files, err := fs.Glob(migrations.FS, "*.sql")
	if err != nil {
		return MigrationInfo{}, err
	}
	slices.Sort(files)
	var exists bool
	err = pool.QueryRow(ctx, `SELECT EXISTS (SELECT FROM information_schema.tables
 WHERE table_schema=current_schema() AND table_name='schema_migrations')`).Scan(&exists)
	if err != nil {
		return MigrationInfo{}, err
	}
	if !exists {
		return MigrationInfo{Applied: []string{}, Pending: files}, nil
	}
	rows, err := pool.Query(ctx, "SELECT version FROM schema_migrations ORDER BY version")
	if err != nil {
		return MigrationInfo{}, err
	}
	applied, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return MigrationInfo{}, err
	}
	if applied == nil {
		applied = []string{}
	}
	pending := slices.DeleteFunc(files, func(v string) bool { return slices.Contains(applied, v) })
	if pending == nil {
		pending = []string{}
	}
	return MigrationInfo{Applied: applied, Pending: pending}, nil
}
