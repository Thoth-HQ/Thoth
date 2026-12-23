package domainstudy

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestNormalizePracticeAttemptInput(t *testing.T) {
	base := PracticeAttemptInput{TargetKind: "word", TargetKey: " word:één ", WordID: new(int64(7)), Skill: "spelling", ExerciseType: "typing",
		PromptHash: " p ", OperationKey: " key ", ErrorCode: " typo ", SamplePrompt: []byte(` { "nl": "één" } `)}
	got, err := NormalizePracticeAttemptInput(base)
	if err != nil || got.TargetKey != "word:één" || got.PromptHash != "p" || got.OperationKey != "key" || got.ErrorCode != "typo" || string(got.SamplePrompt) != `{"nl":"één"}` {
		t.Fatal(got, err)
	}
	for _, tc := range []struct {
		kind            string
		id              *int64
		skill, exercise string
	}{
		{"word", base.WordID, "article", "choice"}, {"form", base.WordID, "conjugation", "typing"},
		{"phrase", base.WordID, "cloze", "cloze"}, {"phrase", nil, "listening", "typing"}, {"grammar", nil, "word_order", "token_order"},
	} {
		in := base
		in.TargetKind, in.WordID, in.Skill, in.ExerciseType = tc.kind, tc.id, tc.skill, tc.exercise
		in.TargetKey, in.PromptHash, in.OperationKey = strings.Repeat("é", 160), strings.Repeat("é", 128), strings.Repeat("é", 128)
		in.DurationMS, in.SamplePrompt, in.Correct = new(600000), nil, true
		out, err := NormalizePracticeAttemptInput(in)
		if err != nil || out.ErrorCode != "" || string(out.SamplePrompt) != "{}" {
			t.Fatal(tc, out, err)
		}
	}
	for name, change := range map[string]func(*PracticeAttemptInput){
		"kind":              func(i *PracticeAttemptInput) { i.TargetKind = "other" },
		"word required":     func(i *PracticeAttemptInput) { i.WordID = nil },
		"form required":     func(i *PracticeAttemptInput) { i.TargetKind = "form"; i.WordID = nil },
		"grammar word":      func(i *PracticeAttemptInput) { i.TargetKind = "grammar" },
		"phrase id":         func(i *PracticeAttemptInput) { i.TargetKind = "phrase"; i.WordID = new(int64(-1)) },
		"zero":              func(i *PracticeAttemptInput) { i.WordID = new(int64(0)) },
		"key empty":         func(i *PracticeAttemptInput) { i.TargetKey = " " },
		"key length":        func(i *PracticeAttemptInput) { i.TargetKey = strings.Repeat("é", 161) },
		"key control":       func(i *PracticeAttemptInput) { i.TargetKey = "a\tb" },
		"skill":             func(i *PracticeAttemptInput) { i.Skill = "test" },
		"exercise":          func(i *PracticeAttemptInput) { i.ExerciseType = "test" },
		"prompt empty":      func(i *PracticeAttemptInput) { i.PromptHash = " " },
		"prompt long":       func(i *PracticeAttemptInput) { i.PromptHash = strings.Repeat("x", 129) },
		"prompt control":    func(i *PracticeAttemptInput) { i.PromptHash = "a\nb" },
		"operation empty":   func(i *PracticeAttemptInput) { i.OperationKey = " " },
		"operation long":    func(i *PracticeAttemptInput) { i.OperationKey = strings.Repeat("x", 129) },
		"operation control": func(i *PracticeAttemptInput) { i.OperationKey = "a\u007fb" },
		"operation utf8":    func(i *PracticeAttemptInput) { i.OperationKey = "\xff" },
		"error control":     func(i *PracticeAttemptInput) { i.ErrorCode = "a\x00b" },
		"error length":      func(i *PracticeAttemptInput) { i.ErrorCode = strings.Repeat("é", 65) },
		"negative":          func(i *PracticeAttemptInput) { i.DurationMS = new(-1) },
		"long":              func(i *PracticeAttemptInput) { i.DurationMS = new(600001) },
	} {
		t.Run(name, func(t *testing.T) {
			in := base
			change(&in)
			if _, err := NormalizePracticeAttemptInput(in); !errors.Is(err, ErrInvalidInput) {
				t.Fatal(err)
			}
		})
	}
	for _, raw := range []string{"[]", "null", "1", " ", "{", "{}{}", "{\"x\":\"\xff\"}", `{"x":"` + strings.Repeat("x", 4089) + `"}`} {
		in := base
		in.SamplePrompt = []byte(raw)
		if _, err := NormalizePracticeAttemptInput(in); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(len(raw), err)
		}
	}
}

func TestTransitionMistake(t *testing.T) {
	if ValidMistakeState("") || ValidMistakeState("unknown") {
		t.Fatal("invalid mistake state")
	}
	at := time.Unix(100, 0)
	wrong := AttemptOutcome{ErrorCode: "typo", PromptHash: "p1"}
	if record, save := TransitionMistake(nil, AttemptOutcome{Correct: true}, at); record != nil || save {
		t.Fatal(record, save)
	}
	first, save := TransitionMistake(nil, wrong, at)
	if !save || first.State != "open" || first.LapseCount != 1 || first.LastErrorCode != "typo" || first.LastPromptHash != "p1" || first.UpdatedAt != at || string(first.SamplePrompt) != "{}" {
		t.Fatal(first)
	}
	for _, state := range []string{"open", "clearing", "resolved", "dismissed"} {
		t.Run(state, func(t *testing.T) {
			if !ValidMistakeState(state) {
				t.Fatal(state)
			}
			old := MistakeRecord{State: state, LapseCount: 3, LastErrorCode: "old", LastPromptHash: "p0", SamplePrompt: []byte(`{"old":1}`), UpdatedAt: at.Add(-time.Hour)}
			current := old
			for _, sample := range []string{"", "{ }", `{"new":2}`} {
				miss := wrong
				miss.SamplePrompt = []byte(sample)
				next, persist := TransitionMistake(&current, miss, at)
				want := string(old.SamplePrompt)
				if sample == `{"new":2}` {
					want = sample
				}
				if !persist || next.State != "open" || next.LapseCount != 4 || next.LastErrorCode != "typo" || next.LastPromptHash != "p1" || next.UpdatedAt != at || string(next.SamplePrompt) != want {
					t.Fatal(next, persist)
				}
			}
			for _, tc := range []struct {
				hash string
				hint bool
				want string
			}{{"p0", false, "clearing"}, {"p1", false, "resolved"}, {"p0", true, "clearing"}, {"p1", true, "clearing"}} {
				next, persist := TransitionMistake(&current, AttemptOutcome{Correct: true, HintUsed: tc.hint, PromptHash: tc.hash}, at)
				if state == "resolved" || state == "dismissed" {
					if persist || next != &current {
						t.Fatal(next, persist)
					}
					continue
				}
				want := old
				want.State, want.LastPromptHash, want.UpdatedAt = tc.want, tc.hash, at
				if !persist || !reflect.DeepEqual(*next, want) {
					t.Fatal(tc, next, persist)
				}
			}
			if !reflect.DeepEqual(current, old) {
				t.Fatal("mutated current", current)
			}
		})
	}
}

func TestFavoriteTargetForms(t *testing.T) {
	for _, forms := range [][]string{nil, {" ", " bel ", "op", "bel", "op "}} {
		out, err := NormalizeFavoriteExample(FavoriteExampleInput{NL: "Ik bel op.", TargetForms: forms})
		if err != nil || out.TargetForms == nil || (forms != nil && !slices.Equal(out.TargetForms, []string{"bel", "op"})) {
			t.Fatal(out, err)
		}
	}
	for _, forms := range [][]string{{"a\nb"}, {strings.Repeat("é", 81)}, {"a", "b", "c", "d", "e", "f", "g", "h", "i"}} {
		if _, err := NormalizeFavoriteExample(FavoriteExampleInput{NL: "x", TargetForms: forms}); !errors.Is(err, ErrInvalidInput) {
			t.Fatal(forms, err)
		}
	}
}
