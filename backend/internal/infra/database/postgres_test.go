package infradatabase

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/db/migrations"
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

func isolatedSchema(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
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
	return pool, schema
}

func TestFreshSchema(t *testing.T) {
	ctx := t.Context()
	pool, schema := isolatedSchema(t)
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
	tables := strings.Fields("users decks user_deck_settings words deck_words user_progress review_logs daily_checkins dict_entries dict_forms study_operations user_preferences user_word_notes user_favorite_examples sprint_sessions corpus_sentences capture_daily_usage studio_media_items user_studio_progress schema_migrations")
	var count int
	err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables
 WHERE table_schema=$1 AND table_name=ANY($2::text[]) AND table_type='BASE TABLE'`, schema, tables).Scan(&count)
	if err != nil || count != len(tables) {
		t.Fatalf("found %d of %d required tables", count, len(tables))
	}
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM pg_constraint WHERE connamespace=$1::regnamespace AND contype='f' AND convalidated", schema).Scan(&count); err != nil || count != 22 {
		t.Fatalf("validated foreign keys: %d, %v", count, err)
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
			query := `SELECT count(*), sum(hashtextextended(r::text,0))::text FROM ` + pgx.Identifier{table}.Sanitize() + ` AS r`
			// Private decks may be created concurrently by integration tests.
			if table == "decks" {
				query += " WHERE is_public"
			}
			err := pool.QueryRow(ctx, query).Scan(&count, &sum)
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

func TestMultiDeckMigration(t *testing.T) {
	ctx := t.Context()
	pool, _ := isolatedSchema(t)
	exec := func(query string) {
		t.Helper()
		if _, err := pool.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	apply := func(name string) {
		t.Helper()
		ddl, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(ddl))
	}
	apply("001_init.sql")
	exec(`INSERT INTO users(email,password_hash) VALUES ('test@example.invalid','!');
 INSERT INTO decks(slug,name) VALUES ('test','Test');
 INSERT INTO words(lemma,senses,examples) VALUES ('een','[]','[]'),('twee','[]','[]');
 INSERT INTO deck_words(deck_id,word_id) VALUES (1,1);
 INSERT INTO user_progress(user_id,word_id) VALUES(1,1),(1,2)`)
	apply("003_multi_deck_packs.sql")
	exec(`INSERT INTO decks(slug,name,is_public,owner_user_id,source_type,level,content_version)
 VALUES ('custom','Custom',false,1,'user','mixed',7)`)
	snapshot := func() string {
		t.Helper()
		var rows string
		err := pool.QueryRow(ctx, `SELECT jsonb_build_array(
    (SELECT jsonb_agg(d ORDER BY id) FROM decks d),
    (SELECT jsonb_agg(dw) FROM deck_words dw),
    (SELECT jsonb_agg(p ORDER BY word_id) FROM user_progress p WHERE user_id=1),
    (SELECT last_value FROM user_progress_sync_seq))::text`).Scan(&rows)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	before := snapshot()
	apply("003_multi_deck_packs.sql")
	if snapshot() != before {
		t.Fatal("migration changed existing rows or advanced the sequence")
	}
	var valid bool
	err := pool.QueryRow(ctx, `SELECT
  (SELECT count(DISTINCT sync_seq)=2 FROM user_progress WHERE user_id=1 AND sync_seq>0 AND consecutive_lapses=0)
  AND (SELECT series='frequency-dutch' AND level='b1-b2' AND source_type='anki' AND content_version=1 FROM decks WHERE id=1)
  AND (SELECT section='' FROM deck_words WHERE deck_id=1 AND word_id=1)
  AND (SELECT count(*)=3 FROM pg_index WHERE indpred IS NOT NULL AND indexrelid IN
   ('idx_decks_owner'::regclass,'idx_decks_public_series_level'::regclass,'idx_progress_user_sync_seq'::regclass))`).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("defaults, indexes or backfill", err)
	}
	for name, query := range map[string]string{
		"decks_level_check":                      "UPDATE decks SET level='z'",
		"decks_source_type_check":                "UPDATE decks SET source_type='invalid'",
		"decks_visibility_owner_check":           "UPDATE decks SET is_public=false WHERE id=1",
		"decks_content_version_check":            "UPDATE decks SET content_version=0",
		"user_progress_consecutive_lapses_check": "UPDATE user_progress SET consecutive_lapses=-1 WHERE user_id=1",
	} {
		_, err := pool.Exec(ctx, query)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" || pgErr.ConstraintName != name {
			t.Fatal(name, err)
		}
	}
}

func TestStudyBoostersMigration(t *testing.T) {
	ctx := t.Context()
	pool, _ := isolatedSchema(t)
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	apply := func(name string) {
		t.Helper()
		ddl, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(ddl))
	}
	apply("001_init.sql")
	apply("002_study_operations.sql")
	apply("003_multi_deck_packs.sql")
	exec(`INSERT INTO users(email,password_hash) VALUES ('a@example.invalid','!'),('b@example.invalid','!');
		INSERT INTO words(lemma,senses,examples) VALUES ('een','[]','[]');
		INSERT INTO review_logs(user_id,word_id,mode,rating) VALUES (1,1,'learn','good');
		INSERT INTO daily_checkins(user_id,checkin_date,learned_count) VALUES (1,CURRENT_DATE,1)`)
	apply("004_study_boosters.sql")
	exec(`INSERT INTO user_preferences(user_id) VALUES (1);
		INSERT INTO user_word_notes(user_id,word_id,note) VALUES (1,1,repeat('é',1000));
		INSERT INTO user_favorite_examples(user_id,word_id,nl) VALUES (1,1,'Hallo'),(2,1,'Hallo');
		INSERT INTO sprint_sessions(user_id,operation_key,total,correct,duration_ms) VALUES (1,'a',500,500,600000)`)
	apply("004_study_boosters.sql")
	var ok bool
	err := pool.QueryRow(ctx, `SELECT
		(SELECT duration_ms IS NULL AND client_reviewed_at IS NULL FROM review_logs WHERE user_id=1)
		AND (SELECT learned_count=1 AND study_seconds=0 FROM daily_checkins WHERE user_id=1)
		AND (SELECT auto_play='all' AND article_colors AND syllable_breaks AND review_batch_size=0 AND updated_at IS NOT NULL FROM user_preferences WHERE user_id=1)
		AND (SELECT char_length(note)=1000 FROM user_word_notes WHERE user_id=1)
		AND (SELECT source_type='word_example' AND en='' AND audio_url IS NULL AND created_at IS NOT NULL FROM user_favorite_examples WHERE user_id=1)
		AND (SELECT duration_ms=600000 AND created_at IS NOT NULL FROM sprint_sessions WHERE user_id=1 AND operation_key='a')
		AND (SELECT count(*)=2 FROM pg_index WHERE indpred IS NOT NULL AND indexrelid IN
			('idx_progress_user_weak'::regclass,'idx_user_fav_examples_word'::regclass))
		AND (SELECT count(*)=3 FROM pg_index WHERE indexrelid IN ('idx_user_word_notes_word'::regclass,
			'idx_user_word_notes_user_updated'::regclass,'idx_user_fav_examples_user_created'::regclass))
		AND NOT EXISTS (SELECT 1 FROM pg_constraint c
			WHERE c.contype='f' AND c.conrelid IN ('user_preferences'::regclass, 'user_word_notes'::regclass,
				'user_favorite_examples'::regclass, 'sprint_sessions'::regclass)
			AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND i.indkey[0]=c.conkey[1]))`).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("migration defaults, preserved data or indexes", err)
	}
	for name, query := range map[string]string{
		"negative log":       "UPDATE review_logs SET duration_ms=-1 WHERE user_id=1",
		"long log":           "UPDATE review_logs SET duration_ms=600001 WHERE user_id=1",
		"negative checkin":   "UPDATE daily_checkins SET study_seconds=-1 WHERE user_id=1",
		"auto play":          "UPDATE user_preferences SET auto_play='sometimes' WHERE user_id=1",
		"batch size":         "UPDATE user_preferences SET review_batch_size=30 WHERE user_id=1",
		"empty note":         "UPDATE user_word_notes SET note='' WHERE user_id=1",
		"long note":          "UPDATE user_word_notes SET note=repeat('a',1001) WHERE user_id=1",
		"empty nl":           "UPDATE user_favorite_examples SET nl='' WHERE user_id=1",
		"long nl":            "UPDATE user_favorite_examples SET nl=repeat('a',501) WHERE user_id=1",
		"long en":            "UPDATE user_favorite_examples SET en=repeat('a',501) WHERE user_id=1",
		"source":             "UPDATE user_favorite_examples SET source_type='other' WHERE user_id=1",
		"negative total":     "UPDATE sprint_sessions SET total=-1,correct=0 WHERE user_id=1",
		"large total":        "UPDATE sprint_sessions SET total=501 WHERE user_id=1",
		"negative correct":   "UPDATE sprint_sessions SET correct=-1 WHERE user_id=1",
		"large correct":      "UPDATE sprint_sessions SET correct=501 WHERE user_id=1",
		"short sprint":       "UPDATE sprint_sessions SET duration_ms=-1 WHERE user_id=1",
		"long sprint":        "UPDATE sprint_sessions SET duration_ms=600001 WHERE user_id=1",
		"duplicate sentence": "INSERT INTO user_favorite_examples(user_id,nl) VALUES(1,'Hallo')",
	} {
		t.Run(name, func(t *testing.T) {
			want := "23514"
			if name == "duplicate sentence" {
				want = "23505"
			}
			_, err := pool.Exec(ctx, query)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != want {
				t.Fatal(err)
			}
		})
	}
	exec("DELETE FROM words WHERE id=1")
	err = pool.QueryRow(ctx, `SELECT NOT EXISTS(SELECT 1 FROM user_word_notes WHERE user_id=1)
		AND (SELECT word_id IS NULL FROM user_favorite_examples WHERE user_id=1)`).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("word deletion", err)
	}
}

func TestCorpusMigration(t *testing.T) {
	ctx := t.Context()
	pool, _ := isolatedSchema(t)
	ddl, err := migrations.FS.ReadFile("005_corpus_sentences.sql")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := pool.Exec(ctx, string(ddl)); err != nil {
			t.Fatal(err)
		}
	}
	const insert = `INSERT INTO corpus_sentences(nl,en,source,register,word_count)
		VALUES ('Wij wachten.', 'We wait.', 'curated', 'neutral', 2)`
	var ok bool
	err = pool.QueryRow(ctx, insert+` RETURNING quality_score=50 AND nl_tsv @@ to_tsquery('dutch','wacht')
		AND (SELECT count(*)=2 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
			JOIN pg_am a ON a.oid=c.relam WHERE i.indrelid='corpus_sentences'::regclass
			AND c.relname IN ('idx_corpus_nl_tsv','idx_corpus_nl_trgm') AND a.amname='gin' AND i.indisvalid)`).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("default, Dutch vector or GIN indexes", err)
	}
	for _, update := range []string{"source='invalid'", "register='invalid'", "word_count=0", "word_count=41", "quality_score=-1", "quality_score=101"} {
		_, err := pool.Exec(ctx, "UPDATE corpus_sentences SET "+update)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
			t.Fatal(update, err)
		}
	}
	_, err = pool.Exec(ctx, insert)
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		t.Fatal("duplicate nl", err)
	}
	err = pool.QueryRow(ctx, `UPDATE corpus_sentences SET nl='Wij fietsen.'
		RETURNING nl_tsv=to_tsvector('dutch',nl) AND NOT nl_tsv @@ to_tsquery('dutch','wacht')`).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("generated vector did not track nl", err)
	}
}

func TestDictionarySearchIndexes(t *testing.T) {
	pool, _ := isolatedSchema(t)
	ctx := t.Context()
	for _, name := range []string{"001_init.sql", "006_dictionary_search_index.sql", "006_dictionary_search_index.sql"} {
		ddl, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(ddl)); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ table, index string }{
		{"words", "idx_words_lemma_lower_prefix"},
		{"dict_entries", "idx_dict_entries_lemma_lower_prefix"},
		{"dict_forms", "idx_dict_forms_form_lower"},
	} {
		var valid bool
		err := pool.QueryRow(ctx, `SELECT indisvalid FROM pg_index WHERE indrelid=$1::regclass AND indexrelid=$2::regclass`, tc.table, tc.index).Scan(&valid)
		if err != nil || !valid {
			t.Fatal(tc.table, tc.index, valid, err)
		}
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, stmt := range []string{"SET LOCAL enable_seqscan = off", "SET LOCAL enable_bitmapscan = off"} {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ index, query string }{
		{"idx_words_lemma_lower_prefix", `SELECT lemma FROM words WHERE lower(lemma) LIKE 'a%' ESCAPE '\'`},
		{"idx_dict_entries_lemma_lower_prefix", `SELECT lemma FROM dict_entries WHERE lower(lemma) LIKE 'a%' ESCAPE '\'`},
		{"idx_dict_forms_form_lower", `SELECT lemma FROM dict_forms WHERE lower(form) = 'liepen'`},
	} {
		rows, err := tx.Query(ctx, "EXPLAIN (COSTS OFF) "+tc.query)
		if err != nil {
			t.Fatal(err)
		}
		var lines []string
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			lines = append(lines, line)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
		if plan := strings.Join(lines, "\n"); !strings.Contains(plan, tc.index) {
			t.Fatalf("expected plan to use %s, got:\n%s", tc.index, plan)
		}
	}
}

func TestCapturesMigration(t *testing.T) {
	pool, schema := isolatedSchema(t)
	ctx := t.Context()
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	sql, err := migrations.FS.ReadFile("007_captures.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(sql)); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM pg_indexes WHERE schemaname=$1 AND indexname IN
		('idx_captures_recent','idx_captures_category','idx_capture_words_user_word','idx_capture_words_deck','idx_capture_words_word')`, schema).Scan(&count); err != nil || count != 5 {
		t.Fatal(count, err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO users(email,password_hash) VALUES ('capture@example.invalid',''); INSERT INTO user_captures(user_id,image_path) VALUES (1,'a.jpg')`); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		"UPDATE user_captures SET category='unknown' WHERE user_id=1",
		"UPDATE user_captures SET image_path='' WHERE user_id=1",
		"UPDATE user_captures SET extracted_text=repeat('a',4001) WHERE user_id=1",
		"UPDATE user_captures SET context=repeat('a',1001) WHERE user_id=1",
		"INSERT INTO capture_words(capture_id,user_id,lemma) VALUES (1,1,'')",
		"INSERT INTO capture_words(capture_id,user_id,lemma,surface_form) VALUES (1,1,'a',repeat('x',101))",
		"INSERT INTO capture_words(capture_id,user_id,lemma,context_sentence) VALUES (1,1,'a',repeat('x',501))",
		"INSERT INTO capture_daily_usage VALUES(1,current_date,-1)",
	} {
		_, err := pool.Exec(ctx, sql)
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != "23514" {
			t.Fatal(sql, err)
		}
	}
	if _, err = pool.Exec(ctx, `INSERT INTO users(email,password_hash) VALUES ('other@example.invalid','')`); err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `INSERT INTO capture_words(capture_id,user_id,lemma) VALUES (1,2,'fiets')`)
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "23503" {
		t.Fatal("composite user/capture ownership", err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO decks(slug,name,is_public,owner_user_id) VALUES ('user-1-test','Owned',false,1);
		INSERT INTO words(lemma,senses,examples) VALUES ('fiets','[]','[]');
		INSERT INTO capture_words(capture_id,user_id,lemma,word_id,in_words,added_deck_id)
		VALUES (1,1,'fiets',1,true,(SELECT id FROM decks WHERE slug='user-1-test'));
		DELETE FROM words WHERE lemma='fiets';
		DELETE FROM decks WHERE slug='user-1-test';`); err != nil {
		t.Fatal(err)
	}
	var state bool
	if err = pool.QueryRow(ctx, `SELECT word_id IS NULL AND added_deck_id IS NULL FROM capture_words WHERE capture_id=1 AND user_id=1`).Scan(&state); err != nil || !state {
		t.Fatal("capture word references did not clear", err)
	}
	if _, err = pool.Exec(ctx, `DELETE FROM user_captures WHERE id=1;
		INSERT INTO capture_daily_usage(user_id,usage_date,enhance_count) VALUES (1,current_date,1);
		DELETE FROM users WHERE id=1;`); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(ctx, `SELECT NOT EXISTS(SELECT 1 FROM user_captures WHERE user_id=1)
		AND NOT EXISTS(SELECT 1 FROM capture_words WHERE user_id=1)
		AND NOT EXISTS(SELECT 1 FROM capture_daily_usage WHERE user_id=1)`).Scan(&state); err != nil || !state {
		t.Fatal("capture cascade cleanup", err)
	}
}

func TestMigrationSQLState(t *testing.T) {
	pool, _ := isolatedSchema(t)
	if _, err := pool.Exec(t.Context(), "CREATE TABLE schema_migrations(private_info text)"); err != nil {
		t.Fatal(err)
	}
	err := Migrate(t.Context(), pool)
	if err == nil || err.Error() != "database migration 001_init.sql failed (SQLSTATE 42703)" {
		t.Fatal(err)
	}
}

func TestV01HardeningMigration(t *testing.T) {
	pool, _ := isolatedSchema(t)
	ctx := t.Context()
	for _, name := range []string{
		"001_init.sql", "002_study_operations.sql", "003_multi_deck_packs.sql",
		"004_study_boosters.sql", "005_corpus_sentences.sql", "006_dictionary_search_index.sql",
		"007_captures.sql", "008_v01_hardening.sql", "008_v01_hardening.sql",
	} {
		ddl, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(ddl)); err != nil {
			t.Fatal(name, err)
		}
	}
	for _, tc := range []struct{ table, index string }{
		{"dict_forms", "idx_dict_forms_lower_lemma_form"},
		{"capture_commit_operations", "idx_capture_commit_ops_capture"},
		{"user_favorite_examples", "idx_user_fav_examples_user_id"},
	} {
		var valid bool
		err := pool.QueryRow(ctx, `SELECT indisvalid FROM pg_index WHERE indrelid=$1::regclass AND indexrelid=$2::regclass`, tc.table, tc.index).Scan(&valid)
		if err != nil || !valid {
			t.Fatal(tc.table, tc.index, valid, err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users(email,password_hash) VALUES ('h@example.invalid','');
		INSERT INTO user_captures(user_id,image_path) VALUES (1,'a.jpg');
		INSERT INTO capture_commit_operations(user_id,operation_key,capture_id,request_hash,response) VALUES (1,'k',1,'h','{}');
		DELETE FROM user_captures WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM capture_commit_operations WHERE user_id=1`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatal("expected cascade deletion of capture_commit_operations:", remaining, err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, stmt := range []string{"SET LOCAL enable_seqscan = off", "SET LOCAL enable_bitmapscan = off"} {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ index, query string }{
		{"idx_user_fav_examples_user_id", `SELECT id FROM user_favorite_examples WHERE user_id = 1 AND id > 0 ORDER BY id ASC LIMIT 20`},
		{"idx_capture_commit_ops_capture", `DELETE FROM capture_commit_operations WHERE user_id = 1 AND capture_id = 1`},
	} {
		rows, err := tx.Query(ctx, "EXPLAIN (COSTS OFF) "+tc.query)
		if err != nil {
			t.Fatal(err)
		}
		var lines []string
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			lines = append(lines, line)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
		if plan := strings.Join(lines, "\n"); !strings.Contains(plan, tc.index) {
			t.Fatalf("expected plan to use %s, got:\n%s", tc.index, plan)
		}
	}
}

func TestMigrationStatus(t *testing.T) {
	pool, _ := isolatedSchema(t)
	before, err := MigrationStatus(t.Context(), pool)
	if err != nil || before.Applied == nil || len(before.Applied) != 0 || len(before.Pending) != 15 {
		t.Fatal(before, err)
	}
	t.Run("empty schema_migrations table", func(t *testing.T) {
		emptyPool, _ := isolatedSchema(t)
		if _, err := emptyPool.Exec(t.Context(), `CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`); err != nil {
			t.Fatal(err)
		}
		empty, err := MigrationStatus(t.Context(), emptyPool)
		if err != nil || empty.Applied == nil || len(empty.Applied) != 0 || !slices.Equal(empty.Pending, before.Pending) {
			t.Fatal(empty, err)
		}
	})
	if err := Migrate(t.Context(), pool); err != nil {
		t.Fatal(err)
	}
	after, err := MigrationStatus(t.Context(), pool)
	if err != nil || after.Pending == nil || len(after.Pending) != 0 || !slices.Equal(before.Pending, after.Applied) {
		t.Fatal(after, err)
	}
}

func TestPracticeMistakesMigration(t *testing.T) {
	pool, _ := isolatedSchema(t)
	ctx := t.Context()
	exec := func(query string) {
		t.Helper()
		if _, err := pool.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	apply := func(name string) {
		t.Helper()
		ddl, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(ddl))
	}
	for _, name := range []string{"001_init.sql", "002_study_operations.sql", "003_multi_deck_packs.sql", "004_study_boosters.sql"} {
		apply(name)
	}
	exec(`INSERT INTO users(email,password_hash) VALUES ('practice@example.invalid','!');
 INSERT INTO words(lemma,senses,examples) VALUES ('fiets','[]','[]');
 INSERT INTO user_favorite_examples(user_id,nl) VALUES (1,'De fiets.')`)
	const migration = "009_practice_targets_and_mistakes.sql"
	apply(migration)
	exec(`INSERT INTO user_favorite_examples(user_id,nl) VALUES (1,'Een fiets.');
 INSERT INTO learning_targets(kind,word_id,target_key) VALUES ('word',1,'word:fiets');
 INSERT INTO practice_attempts(user_id,operation_key,target_id,skill,exercise_type,prompt_hash,correct)
 VALUES (1,'test',1,'article','choice','p',false);
 INSERT INTO user_mistakes(user_id,target_id,skill,state) VALUES (1,1,'article','open')`)
	apply(migration)
	var valid bool
	err := pool.QueryRow(ctx, `SELECT
 (SELECT count(*)=2 AND bool_and(target_forms='[]'::jsonb) FROM user_favorite_examples WHERE user_id=1)
 AND (SELECT lapse_count=1 AND sample_prompt='{}' FROM user_mistakes WHERE user_id=1 AND target_id=1)
 AND (SELECT response='{}' AND NOT hint_used FROM practice_attempts WHERE user_id=1 AND operation_key='test')
 AND (SELECT count(*)=5 AND count(indpred)=2 FROM pg_index WHERE indisvalid AND indexrelid IN
 ('idx_learning_targets_word'::regclass,'idx_practice_attempts_user_target'::regclass,'idx_practice_attempts_target'::regclass,
 'idx_user_mistakes_active'::regclass,'idx_user_mistakes_target'::regclass))`).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("defaults, persisted rows or indexes", err)
	}
	for name, query := range map[string]string{
		"unknown kind":  "UPDATE learning_targets SET kind='unknown' WHERE id=1",
		"grammar word":  "UPDATE learning_targets SET kind='grammar' WHERE id=1",
		"missing word":  "UPDATE learning_targets SET word_id=NULL WHERE id=1",
		"missing form":  "UPDATE learning_targets SET kind='form',word_id=NULL WHERE id=1",
		"attempt skill": "UPDATE practice_attempts SET skill='other' WHERE user_id=1",
		"exercise":      "UPDATE practice_attempts SET exercise_type='other' WHERE user_id=1",
		"duration":      "UPDATE practice_attempts SET duration_ms=600001 WHERE user_id=1",
		"response":      "UPDATE practice_attempts SET response='[]' WHERE user_id=1",
		"mistake skill": "UPDATE user_mistakes SET skill='other' WHERE user_id=1",
		"state":         "UPDATE user_mistakes SET state='other' WHERE user_id=1",
		"sample":        "UPDATE user_mistakes SET sample_prompt='null' WHERE user_id=1",
		"lapses":        "UPDATE user_mistakes SET lapse_count=0 WHERE user_id=1",
		"target forms":  "UPDATE user_favorite_examples SET target_forms='{}' WHERE user_id=1",
	} {
		t.Run(name, func(t *testing.T) {
			_, err := pool.Exec(ctx, query)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
				t.Fatal(query, err)
			}
		})
	}

	exec(`INSERT INTO user_progress(user_id,word_id,lapses,consecutive_lapses) VALUES (1,1,5,2);
		INSERT INTO sprint_sessions(user_id,operation_key,total,correct,duration_ms) VALUES (1,'sprint',5,4,3000)`)
	for range 2 {
		apply("010_retire_mistakes_and_weak_words.sql")
	}
	err = pool.QueryRow(ctx, `SELECT
		to_regclass('user_mistakes') IS NULL AND to_regclass('practice_attempts') IS NULL
		AND to_regclass('learning_targets') IS NULL AND to_regclass('idx_progress_user_weak') IS NULL
		AND NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema()
			AND (table_name,column_name) IN (('user_progress','consecutive_lapses'),('user_deck_settings','daily_review_limit')))
		AND (SELECT lapses=5 FROM user_progress WHERE user_id=1 AND word_id=1)
		AND (SELECT duration_ms=3000 FROM sprint_sessions WHERE user_id=1 AND operation_key='sprint')
		AND (SELECT count(*)=2 FROM user_favorite_examples WHERE user_id=1 AND target_forms='[]')`).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("retirement or preserved study data", err)
	}
	for range 2 {
		apply("011_harden_study_writes.sql")
	}
	err = pool.QueryRow(ctx, `SELECT
		(SELECT learn_session_version=1 FROM users WHERE id=1)
		AND (SELECT schedule_version=0 AND lapses=5 FROM user_progress WHERE user_id=1 AND word_id=1)
		AND (SELECT count(*)=2 FROM pg_index WHERE indisvalid AND indexrelid IN
			('idx_study_operations_created_at'::regclass,'idx_sprint_sessions_created_at'::regclass))`).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("study version defaults or expiry indexes", err)
	}
}

func TestStandaloneDemoMigration(t *testing.T) {
	pool, _ := isolatedSchema(t)
	ctx := t.Context()
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	ddl, err := migrations.FS.ReadFile("013_standalone_demo_mode.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(ddl)); err != nil {
		t.Fatal(err)
	}
	var demo bool
	var version int
	if err = pool.QueryRow(ctx, `INSERT INTO users(email,password_hash,display_name,role) VALUES ('ordinary@example.invalid','!', 'User','user') RETURNING is_demo,demo_session_version`).Scan(&demo, &version); err != nil || demo || version != 1 {
		t.Fatal(demo, version, err)
	}
	if _, err = pool.Exec(ctx, `UPDATE users SET is_demo=true`); err != nil {
		t.Fatal(err)
	}
	for name, stmt := range map[string]string{
		"users_demo_role_check":            `UPDATE users SET role='admin'`,
		"users_demo_session_version_check": `UPDATE users SET demo_session_version=0`,
		"idx_users_single_demo":            `INSERT INTO users(email,password_hash,display_name,role,is_demo) VALUES ('second@example.invalid','!','Demo','user',true)`,
	} {
		var pgErr *pgconn.PgError
		if _, err = pool.Exec(ctx, stmt); !errors.As(err, &pgErr) || pgErr.ConstraintName != name {
			t.Fatal(name, err)
		}
	}
}

func TestBilingualMigration(t *testing.T) {
	pool, _ := isolatedSchema(t)
	ctx := t.Context()
	if err := Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	ddl, err := migrations.FS.ReadFile("014_bilingual_zh_en.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(ddl)); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO users(email,password_hash,display_name) VALUES ('lang@example.invalid','!', 'User');
 INSERT INTO user_preferences(user_id) SELECT id FROM users;
 INSERT INTO user_favorite_examples(user_id,nl,source_type) SELECT id,'Hallo','word_example' FROM users`); err != nil {
		t.Fatal(err)
	}
	var language, zh string
	if err = pool.QueryRow(ctx, `SELECT language, zh FROM user_preferences JOIN user_favorite_examples USING(user_id)`).Scan(&language, &zh); err != nil || language != "en" || zh != "" {
		t.Fatal(language, zh, err)
	}
	for name, stmt := range map[string]string{
		"user_preferences_language_check": `UPDATE user_preferences SET language='fr'`,
		"user_favorite_examples_zh_check": `UPDATE user_favorite_examples SET zh=repeat('字',501)`,
	} {
		var pgErr *pgconn.PgError
		if _, err = pool.Exec(ctx, stmt); !errors.As(err, &pgErr) || pgErr.ConstraintName != name {
			t.Fatal(name, err)
		}
	}
}
