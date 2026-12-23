package domainstudy

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	TargetWord    = "word"
	TargetForm    = "form"
	TargetPhrase  = "phrase"
	TargetGrammar = "grammar"

	SkillArticle     = "article"
	SkillSpelling    = "spelling"
	SkillConjugation = "conjugation"
	SkillCloze       = "cloze"
	SkillWordOrder   = "word_order"
	SkillListening   = "listening"

	ExerciseChoice     = "choice"
	ExerciseTyping     = "typing"
	ExerciseCloze      = "cloze"
	ExerciseTokenOrder = "token_order"

	MistakeOpen      = "open"
	MistakeClearing  = "clearing"
	MistakeResolved  = "resolved"
	MistakeDismissed = "dismissed"
)

func ValidPracticeSkill(skill string) bool {
	switch skill {
	case SkillArticle, SkillSpelling, SkillConjugation, SkillCloze, SkillWordOrder, SkillListening:
		return true
	}
	return false
}

func ValidExerciseType(kind string) bool {
	switch kind {
	case ExerciseChoice, ExerciseTyping, ExerciseCloze, ExerciseTokenOrder:
		return true
	}
	return false
}

func ValidTargetKind(kind string, wordID *int64) bool {
	if wordID != nil && *wordID <= 0 {
		return false
	}
	switch kind {
	case TargetWord, TargetForm:
		return wordID != nil
	case TargetGrammar:
		return wordID == nil
	case TargetPhrase:
		return true
	}
	return false
}

func ValidMistakeState(state string) bool {
	return ActiveMistakeState(state) || state == MistakeResolved || state == MistakeDismissed
}

func ActiveMistakeState(state string) bool {
	return state == MistakeOpen || state == MistakeClearing
}

type PracticeAttemptInput struct {
	TargetKind, TargetKey           string
	WordID                          *int64
	Skill, ExerciseType, PromptHash string
	Correct, HintUsed               bool
	ErrorCode                       string
	DurationMS                      *int
	SamplePrompt                    json.RawMessage
	OperationKey                    string
}

type PracticeAttemptResult struct {
	Recorded, AlreadyRecorded bool
	TargetID                  int64
	Skill, MistakeState       string
}

type AttemptOutcome struct {
	Correct, HintUsed     bool
	ErrorCode, PromptHash string
	SamplePrompt          json.RawMessage
}

type MistakeRecord struct {
	State, LastErrorCode, LastPromptHash string
	SamplePrompt                         json.RawMessage
	LapseCount                           int
	UpdatedAt                            time.Time
}

type MistakeItem struct {
	MistakeRecord
	TargetID                     int64
	TargetKind, TargetKey, Skill string
	WordID                       *int64
	Lemma                        string
	Article                      *string
	EN                           string
	AudioWordURL                 *string
	AlternateExamples            []AlternateExample
}

type AlternateExample struct {
	NL, EN      string
	TargetForms []string
	AudioURL    *string
	PromptHash  string
}

type MistakeListResult struct {
	Items []MistakeItem
	Total int
}

type DismissMistakeResult struct {
	TargetID     int64
	Skill, State string
}

func validPracticeText(s string, maxRunes int) bool {
	return validText(s, maxRunes) && strings.IndexFunc(s, unicode.IsControl) < 0
}

func NormalizePracticeAttemptInput(in PracticeAttemptInput) (PracticeAttemptInput, error) {
	in.TargetKey = strings.TrimSpace(in.TargetKey)
	in.PromptHash = strings.TrimSpace(in.PromptHash)
	in.OperationKey = strings.TrimSpace(in.OperationKey)
	in.ErrorCode = strings.TrimSpace(in.ErrorCode)
	if !ValidTargetKind(in.TargetKind, in.WordID) || !ValidPracticeSkill(in.Skill) || !ValidExerciseType(in.ExerciseType) ||
		in.TargetKey == "" || !validPracticeText(in.TargetKey, 160) || in.PromptHash == "" || !validPracticeText(in.PromptHash, 128) ||
		in.OperationKey == "" || !validPracticeText(in.OperationKey, 128) || !validPracticeText(in.ErrorCode, 64) {
		return PracticeAttemptInput{}, ErrInvalidInput
	}
	if _, _, err := ValidateDurationMS(in.DurationMS); err != nil {
		return PracticeAttemptInput{}, err
	}
	if in.Correct {
		in.ErrorCode = ""
	}
	if len(in.SamplePrompt) == 0 {
		in.SamplePrompt = json.RawMessage("{}")
	}
	var compact bytes.Buffer
	if len(in.SamplePrompt) > 4096 || !utf8.Valid(in.SamplePrompt) || json.Compact(&compact, in.SamplePrompt) != nil || compact.Bytes()[0] != '{' {
		return PracticeAttemptInput{}, ErrInvalidInput
	}
	in.SamplePrompt = compact.Bytes()
	return in, nil
}

// TransitionMistake compares a correct attempt with the most recent prompt, including hinted attempts.
func TransitionMistake(current *MistakeRecord, attempt AttemptOutcome, occurredAt time.Time) (*MistakeRecord, bool) {
	if attempt.Correct && (current == nil || !ActiveMistakeState(current.State)) {
		return current, false
	}
	next := MistakeRecord{SamplePrompt: json.RawMessage("{}")}
	if current != nil {
		next = *current
	}
	next.UpdatedAt = occurredAt
	next.LastPromptHash = attempt.PromptHash
	switch {
	case !attempt.Correct:
		next.State = MistakeOpen
		next.LapseCount++
		next.LastErrorCode = attempt.ErrorCode
		var fields map[string]json.RawMessage
		if json.Unmarshal(attempt.SamplePrompt, &fields) == nil && len(fields) > 0 {
			next.SamplePrompt = attempt.SamplePrompt
		}
	case !attempt.HintUsed && attempt.PromptHash != current.LastPromptHash:
		next.State = MistakeResolved
	default:
		next.State = MistakeClearing
	}
	return &next, true
}
