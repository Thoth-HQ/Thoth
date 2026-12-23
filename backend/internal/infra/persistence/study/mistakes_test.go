package infrastudy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

func practiceInput(wordID int64) domainstudy.PracticeAttemptInput {
	return domainstudy.PracticeAttemptInput{TargetKind: "word", TargetKey: "word:opbellen", WordID: &wordID,
		Skill: "cloze", ExerciseType: "cloze", PromptHash: "p1", ErrorCode: "missing_particle",
		DurationMS: new(1500), SamplePrompt: []byte(`{"nl":"Ik bel je op."}`)}
}

func studySnapshot(t *testing.T, s *fixture, uid int64) string {
	t.Helper()
	var snapshot string
	check(t, s.pool.QueryRow(t.Context(), `SELECT jsonb_build_array(
 (SELECT jsonb_agg(p ORDER BY word_id) FROM user_progress p WHERE p.user_id=$1),
 (SELECT jsonb_agg(l ORDER BY id) FROM review_logs l WHERE l.user_id=$1),
 (SELECT jsonb_agg(c ORDER BY checkin_date) FROM daily_checkins c WHERE c.user_id=$1),
 (SELECT jsonb_agg(d ORDER BY deck_id) FROM user_deck_settings d WHERE d.user_id=$1))::text`, uid).Scan(&snapshot))
	return snapshot
}

func TestPracticeTransfersAndPreservesStudy(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	id := idFor(t, s, "opbellen")
	_, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: id})
	check(t, err)
	_, err = s.pool.Exec(ctx, `UPDATE user_progress SET due_at=$3 WHERE user_id=$1 AND word_id=$2`, a, id, s.now())
	check(t, err)
	_, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: id, Rating: domainsrs.RatingAgain})
	check(t, err)
	_, _, err = s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Ik bel je op.", WordID: &id, TargetForms: []string{"bel", "op"}})
	check(t, err)
	beforeA, beforeB := studySnapshot(t, s, a), studySnapshot(t, s, b)
	unchanged := func() {
		t.Helper()
		if studySnapshot(t, s, a) != beforeA || studySnapshot(t, s, b) != beforeB {
			t.Fatal("practice changed scheduled study data")
		}
	}
	in := practiceInput(id)
	var target int64
	for i, tc := range []struct {
		correct, hint bool
		hash, state   string
		active        int
	}{
		{true, false, "p0", "", 0}, {false, false, "p1", "open", 1}, {true, false, "p1", "clearing", 1},
		{true, true, "p2", "clearing", 1}, {true, false, "p2", "clearing", 1}, {true, false, "p3", "resolved", 0},
		{true, false, "p4", "resolved", 0}, {false, false, "p5", "open", 1},
	} {
		in.Correct, in.HintUsed, in.PromptHash = tc.correct, tc.hint, tc.hash
		got, err := s.RecordPracticeAttempt(ctx, a, in, fmt.Sprint(i))
		check(t, err)
		if got.MistakeState != tc.state || !got.Recorded || got.AlreadyRecorded || got.TargetID <= 0 || (target != 0 && got.TargetID != target) {
			t.Fatal(i, got)
		}
		target = got.TargetID
		unchanged()
		list, err := s.ListActiveMistakes(ctx, a, 0)
		check(t, err)
		if list.Total != tc.active || len(list.Items) != tc.active || (tc.active > 0 && (list.Items[0].State != tc.state || list.Items[0].LastPromptHash != tc.hash || list.Items[0].LastErrorCode != "missing_particle")) {
			t.Fatal(i, list)
		}
		unchanged()
	}
	other, err := s.ListActiveMistakes(ctx, b, 10)
	check(t, err)
	assertEmptyArray(t, other.Items)
	if other.Total != 0 {
		t.Fatal(other)
	}
	if _, err = s.DismissMistake(ctx, b, target, in.Skill); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	dismissed, err := s.DismissMistake(ctx, a, target, in.Skill)
	check(t, err)
	if dismissed.State != "dismissed" || dismissed.Skill != in.Skill || dismissed.TargetID != target {
		t.Fatal(dismissed)
	}
	unchanged()
	in.Correct = true
	got, err := s.RecordPracticeAttempt(ctx, a, in, "right")
	check(t, err)
	if got.MistakeState != "dismissed" {
		t.Fatal(got)
	}
	list, err := s.ListActiveMistakes(ctx, a, 0)
	check(t, err)
	if list.Total != 0 {
		t.Fatal(list)
	}
	in.Correct, in.SamplePrompt = false, nil
	got, err = s.RecordPracticeAttempt(ctx, a, in, "reopen")
	check(t, err)
	list, err = s.ListActiveMistakes(ctx, a, 0)
	check(t, err)
	if got.MistakeState != "open" || len(list.Items) != 1 || list.Items[0].LapseCount != 3 || !strings.Contains(string(list.Items[0].SamplePrompt), "Ik bel je op.") {
		t.Fatal(got, list)
	}
	unchanged()
	for uid, want := range map[int64]int{a: 1, b: 0} {
		items, err := s.ListClozePractice(ctx, uid, domainstudy.ClozeQuery{})
		check(t, err)
		if len(items) != want {
			t.Fatal(uid, items)
		}
		unchanged()
	}
}

func TestPracticeConcurrentAttempts(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	in := practiceInput(idFor(t, s, "opbellen"))
	var results [8]domainstudy.PracticeAttemptResult
	concurrent(t, func(i int) error {
		var err error
		results[i], err = s.RecordPracticeAttempt(ctx, a, in, "same")
		return err
	})
	fresh := 0
	for _, result := range results {
		if !result.AlreadyRecorded {
			fresh++
		}
		if !result.Recorded || result.MistakeState != "open" || result.TargetID != results[0].TargetID {
			t.Fatal(result)
		}
	}
	if fresh != 1 {
		t.Fatal(fresh)
	}
	checkCount := func(n int) {
		t.Helper()
		list, err := s.ListActiveMistakes(ctx, a, 10)
		check(t, err)
		var count int
		check(t, s.pool.QueryRow(ctx, `SELECT count(*) FROM practice_attempts WHERE user_id=$1`, a).Scan(&count))
		if count != n || len(list.Items) != 1 || list.Items[0].LapseCount != n {
			t.Fatal(n, count, list)
		}
	}
	checkCount(1)
	for _, alter := range []func(*domainstudy.PracticeAttemptInput){
		func(i *domainstudy.PracticeAttemptInput) { i.Correct = true },
		func(i *domainstudy.PracticeAttemptInput) { i.SamplePrompt = []byte(`{"other":true}`) },
		func(i *domainstudy.PracticeAttemptInput) { i.DurationMS = new(0) },
		func(i *domainstudy.PracticeAttemptInput) { i.HintUsed = true },
	} {
		changed := in
		alter(&changed)
		if _, err := s.RecordPracticeAttempt(ctx, a, changed, "same"); !errors.Is(err, domainstudy.ErrConflict) {
			t.Fatal(err)
		}
	}
	other, err := s.RecordPracticeAttempt(ctx, b, in, "same")
	check(t, err)
	if other.AlreadyRecorded || other.TargetID != results[0].TargetID {
		t.Fatal(other)
	}
	concurrent(t, func(i int) error {
		_, err := s.RecordPracticeAttempt(ctx, a, in, fmt.Sprintf("miss-%d", i))
		return err
	})
	checkCount(9)
	list, err := s.ListActiveMistakes(ctx, b, 10)
	check(t, err)
	if len(list.Items) != 1 || list.Items[0].LapseCount != 1 {
		t.Fatal(list)
	}
	_, err = s.DismissMistake(ctx, a, other.TargetID, in.Skill)
	check(t, err)
	again, err := s.RecordPracticeAttempt(ctx, a, in, "same")
	check(t, err)
	if !again.AlreadyRecorded || again.MistakeState != "open" {
		t.Fatal(again)
	}
	list, err = s.ListActiveMistakes(ctx, a, 10)
	check(t, err)
	if list.Total != 0 {
		t.Fatal(list)
	}
	bad := in
	bad.WordID = new(idFor(t, s, "fiets"))
	if _, err := s.RecordPracticeAttempt(ctx, a, bad, "different-word"); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
	bad.WordID = nil
	bad.TargetKind = "grammar"
	if _, err := s.RecordPracticeAttempt(ctx, a, bad, "different-kind"); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
}

func TestClozeSourcesAndOwnership(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	id := idFor(t, s, "opbellen")
	sentence, _, err := s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Ik bel je op.", WordID: &id,
		TargetForms: []string{" bel ", "op", "bel"}, AudioURL: new("/audio/example.mp3"), EN: "I call you."})
	check(t, err)
	_, _, err = s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Geen doel."})
	check(t, err)
	_, _, err = s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Geen match.", WordID: &id})
	check(t, err)
	for _, cursor := range []bool{false, true} {
		var items []domainstudy.FavoriteExample
		if cursor {
			items, _, err = s.ListFavoriteExamplesAfter(ctx, a, 0, 10)
		} else {
			items, _, err = s.ListFavoriteExamples(ctx, a, 1, 10)
		}
		check(t, err)
		if !slices.ContainsFunc(items, func(e domainstudy.FavoriteExample) bool {
			return e.ID == sentence.ID && slices.Equal(e.TargetForms, []string{"bel", "op"})
		}) {
			t.Fatal(items)
		}
	}
	var captures []int64
	for _, nl := range []string{"Ik bel je morgen op.", "Ik bel je op maandag op."} {
		var capture int64
		check(t, s.pool.QueryRow(ctx, `INSERT INTO user_captures(user_id,image_path) VALUES($1,'example.jpg') RETURNING id`, a).Scan(&capture))
		_, err = s.pool.Exec(ctx, `INSERT INTO capture_words(user_id,capture_id,lemma,word_id,surface_form,context_sentence)
 VALUES ($1,$2,'opbellen',$3,'bel',$4)`, a, capture, id, nl)
		check(t, err)
		captures = append(captures, capture)
	}
	for _, tc := range []struct {
		query    domainstudy.ClozeQuery
		source   string
		id       int64
		degraded bool
	}{
		{domainstudy.ClozeQuery{Source: "sentences", Limit: 1}, "sentence", sentence.ID, false},
		{domainstudy.ClozeQuery{SentenceID: &sentence.ID}, "sentence", sentence.ID, false},
		{domainstudy.ClozeQuery{CaptureID: &captures[0]}, "capture", captures[0], false},
		{domainstudy.ClozeQuery{Source: "captures", CaptureID: &captures[1], WordID: &id}, "capture", captures[1], true},
	} {
		items, err := s.ListClozePractice(ctx, a, tc.query)
		check(t, err)
		if len(items) != 1 {
			t.Fatal(tc, items)
		}
		item := items[0]
		if item.SourceType != tc.source || item.SourceID != tc.id || item.TargetKey != "word:opbellen" || item.TargetKind != "word" ||
			item.DegradedSingleBlank != tc.degraded || item.PromptHash == "" || len(item.Blanks) == 0 || item.Blanks[0].Answer != "bel" ||
			(tc.degraded && len(item.Blanks) != 1) || (!tc.degraded && (len(item.Blanks) != 2 || item.Blanks[1].Kind != "particle")) {
			t.Fatal(tc, item)
		}
		if item.SourceType == "sentence" && (item.EN != sentence.EN || item.AudioURL == nil || *item.AudioURL != *sentence.AudioURL) {
			t.Fatal(item)
		}
		other, err := s.ListClozePractice(ctx, b, tc.query)
		check(t, err)
		assertEmptyArray(t, other)
	}
	items, err := s.ListClozePractice(ctx, a, domainstudy.ClozeQuery{WordID: &id})
	check(t, err)
	if len(items) != 3 {
		t.Fatal(items)
	}
}

func TestAlternateExamples(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	in := practiceInput(idFor(t, s, "opbellen"))
	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW words AS SELECT id,lemma,article,senses,audio_word_url,
 '[{"nl":"Ik bel je op.","target_forms":["bel","op"]},{"nl":"Hij belt op.","en":"He calls."},{"nl":"Bel op!"},{"nl":"Wij bellen op."}]'::jsonb AS examples FROM words`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	defer pool.Close()
	repo := NewProgress(pool)
	_, err = s.RecordPracticeAttempt(ctx, uid, in, "first")
	check(t, err)
	list, err := repo.ListActiveMistakes(ctx, uid, 1)
	check(t, err)
	if len(list.Items) != 1 || len(list.Items[0].AlternateExamples) != 3 {
		t.Fatal(list)
	}
	first := list.Items[0].AlternateExamples[0]
	if first.NL != "Ik bel je op." || len(first.TargetForms) != 2 || first.PromptHash == "" {
		t.Fatal(first)
	}
	in.Skill, in.PromptHash = "listening", first.PromptHash
	_, err = s.RecordPracticeAttempt(ctx, uid, in, "second")
	check(t, err)
	list, err = repo.ListActiveMistakes(ctx, uid, 10)
	check(t, err)
	if list.Total != 2 || len(list.Items) != 2 {
		t.Fatal(list)
	}
	for _, item := range list.Items {
		if item.Skill == "listening" && (len(item.AlternateExamples) != 3 || item.AlternateExamples[0].NL != "Hij belt op." || item.AlternateExamples[0].EN != "He calls." || item.AlternateExamples[2].NL != "Wij bellen op.") {
			t.Fatal(item)
		}
	}
}

func TestPracticeIndexes(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	tx, err := s.pool.Begin(ctx)
	check(t, err)
	defer func() { _ = tx.Rollback(ctx) }()
	var missing int
	check(t, tx.QueryRow(ctx, `SELECT count(*) FROM pg_constraint c
 JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
 WHERE c.contype='f' AND c.conrelid IN ('learning_targets'::regclass,'practice_attempts'::regclass,'user_mistakes'::regclass)
 AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND i.indisvalid AND i.indkey[0]=a.attnum)`).Scan(&missing))
	if missing != 0 {
		t.Fatal("unindexed foreign keys", missing)
	}
	t.Log("unindexed foreign key columns", missing)
	_, err = tx.Exec(ctx, `WITH targets AS (
 INSERT INTO learning_targets(kind,target_key) SELECT 'grammar', 'index-test:' || $1::bigint || ':' || n FROM generate_series(1,3000) n
 RETURNING id)
 INSERT INTO user_mistakes(user_id,target_id,skill,state)
 SELECT $1,id,'word_order',CASE WHEN row_number() OVER ()<=5 THEN 'open' WHEN id%2=0 THEN 'resolved' ELSE 'dismissed' END FROM targets`, uid)
	check(t, err)
	_, err = tx.Exec(ctx, "ANALYZE user_mistakes")
	check(t, err)
	var plan json.RawMessage
	check(t, tx.QueryRow(ctx, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
 SELECT m.*,t.target_key,w.lemma FROM user_mistakes m JOIN learning_targets t ON t.id=m.target_id LEFT JOIN words w ON w.id=t.word_id
 WHERE m.user_id=$1 AND m.state IN ('open','clearing') ORDER BY m.updated_at DESC,m.target_id,m.skill LIMIT 10`, uid).Scan(&plan))
	if !strings.Contains(string(plan), "idx_user_mistakes_active") {
		t.Fatal(string(plan))
	}
	t.Log("EXPLAIN (ANALYZE, BUFFERS) used idx_user_mistakes_active")
}

func TestPracticeUnlinkedTargets(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	_, _, err := s.SaveFavoriteExample(ctx, uid, domainstudy.FavoriteExampleInput{NL: "Één café.", TargetForms: []string{"café"}})
	check(t, err)
	var capture int64
	check(t, s.pool.QueryRow(ctx, `INSERT INTO user_captures(user_id,image_path) VALUES($1,'example.jpg') RETURNING id`, uid).Scan(&capture))
	_, err = s.pool.Exec(ctx, `INSERT INTO capture_words(user_id,capture_id,lemma,surface_form,context_sentence) VALUES($1,$2,'bestellen','bestel','Ik bestel koffie.')`, uid, capture)
	check(t, err)
	items, err := s.ListClozePractice(ctx, uid, domainstudy.ClozeQuery{})
	check(t, err)
	if len(items) != 2 {
		t.Fatal(items)
	}
	for i, item := range items {
		if item.WordID != nil || item.TargetKind != "phrase" || item.Lemma == "" || strings.Contains(item.TargetKey, item.Lemma) || len(item.Blanks) != 1 {
			t.Fatal(item)
		}
		in := domainstudy.PracticeAttemptInput{TargetKey: item.TargetKey, TargetKind: item.TargetKind, WordID: item.WordID, Skill: "cloze", ExerciseType: "cloze", PromptHash: item.PromptHash}
		result, err := s.RecordPracticeAttempt(ctx, uid, in, fmt.Sprint(i))
		check(t, err)
		if result.MistakeState != "open" {
			t.Fatal(result)
		}
	}
	list, err := s.ListActiveMistakes(ctx, uid, 1)
	check(t, err)
	if list.Total != 2 || len(list.Items) != 1 || list.Items[0].WordID != nil || string(list.Items[0].SamplePrompt) != "{}" {
		t.Fatal(list)
	}
}

func TestPracticeFailureRollsBack(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	in := domainstudy.PracticeAttemptInput{TargetKey: fmt.Sprintf("grammar:rollback:%d", uid), TargetKind: "grammar",
		Skill: "word_order", ExerciseType: "token_order", PromptHash: "p", SamplePrompt: []byte(`{"nl":"\u0000"}`)}
	if _, err := s.RecordPracticeAttempt(ctx, uid, in, "first"); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
	var empty bool
	check(t, s.pool.QueryRow(ctx, `SELECT NOT EXISTS(SELECT 1 FROM learning_targets WHERE target_key=$1)
 AND NOT EXISTS(SELECT 1 FROM user_mistakes WHERE user_id=$2)
 AND NOT EXISTS(SELECT 1 FROM practice_attempts WHERE user_id=$2)`, in.TargetKey, uid).Scan(&empty))
	if !empty {
		t.Fatal("partial practice write")
	}
	in.SamplePrompt = nil
	result, err := s.RecordPracticeAttempt(ctx, uid, in, "first")
	check(t, err)
	if result.AlreadyRecorded || result.MistakeState != "open" {
		t.Fatal(result)
	}
}
