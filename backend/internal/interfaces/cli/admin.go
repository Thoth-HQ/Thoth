package interfacescli

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"
	"time"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/domain/account"
)

const usage = `Usage: thoth-server admin <command> [--json]
  user create --email EMAIL [--name NAME] [--role user|admin] [--password-stdin | --generate-password]
  user reset-password --email EMAIL [--password-stdin | --generate-password]
  user list
  packs verify [--packs-dir DIR]
  demo reset
  db status
  db seed-starter`

type options struct {
	command, email, name, role, dir string
	stdin, generate, json           bool
}

func parse(args []string) (options, error) {
	var o options
	if len(args) == 0 {
		return o, domainaccount.ErrInvalidInput
	}
	switch args[0] {
	case "--help", "-h":
		return o, flag.ErrHelp
	case "user", "packs", "db", "demo":
	default:
		return o, domainaccount.ErrInvalidInput
	}
	if len(args) < 2 {
		return o, domainaccount.ErrInvalidInput
	}
	if args[1] == "--help" || args[1] == "-h" {
		return o, flag.ErrHelp
	}
	o.command = args[0] + " " + args[1]
	fs := flag.NewFlagSet(o.command, flag.ContinueOnError)
	// Flag errors can include the supplied value.
	fs.SetOutput(io.Discard)
	fs.BoolVar(&o.json, "json", false, "")
	switch o.command {
	case "user create", "user reset-password":
		fs.StringVar(&o.email, "email", "", "")
		fs.BoolVar(&o.stdin, "password-stdin", false, "")
		fs.BoolVar(&o.generate, "generate-password", false, "")
		if o.command == "user create" {
			fs.StringVar(&o.name, "name", "", "")
			fs.StringVar(&o.role, "role", domainaccount.RoleUser, "")
		}
	case "packs verify":
		fs.StringVar(&o.dir, "packs-dir", "", "")
	case "user list", "db status", "db seed-starter", "demo reset":
	default:
		return o, domainaccount.ErrInvalidInput
	}
	if err := fs.Parse(args[2:]); err != nil {
		return o, err
	}
	if fs.NArg() != 0 || o.stdin && o.generate {
		return o, domainaccount.ErrInvalidInput
	}
	if o.command == "user create" || o.command == "user reset-password" {
		if err := domainaccount.ValidateEmail(domainaccount.NormalizeEmail(o.email)); err != nil {
			return o, err
		}
		if o.command == "user create" {
			return o, domainaccount.ValidateRole(o.role)
		}
	}
	return o, nil
}

// AdminNeedsDatabase keeps help and usage errors independent of server configuration.
func AdminNeedsDatabase(args []string) bool {
	_, err := parse(args)
	return err == nil
}

func RunAdmin(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer, svc *applicationadmin.Service, defaultPacksDir string) int {
	o, err := parse(args)
	if errors.Is(err, flag.ErrHelp) {
		if _, err := fmt.Fprintln(stdout, usage); err != nil {
			return 1
		}
		return 0
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, usage)
		return 2
	}
	if o.dir == "" {
		o.dir = defaultPacksDir
	}
	err = o.run(ctx, stdin, stdout, svc)
	switch {
	case err == nil:
		return 0
	case errors.Is(err, domainaccount.ErrInvalidInput):
		_, _ = fmt.Fprintln(stderr, "Invalid input. Passwords require at least 8 characters and at most 72 bytes.")
		return 2
	case errors.Is(err, domainaccount.ErrDemoDisabled):
		_, _ = fmt.Fprintln(stderr, "Demo mode is disabled")
	case errors.Is(err, domainaccount.ErrDemoForbidden):
		_, _ = fmt.Fprintln(stderr, "Unavailable in demo mode")
	case errors.Is(err, domainaccount.ErrDemoIsolation):
		_, _ = fmt.Fprintln(stderr, "Demo reset refused: non-demo users exist")
	case o.command == "demo reset" && errors.Is(err, domainaccount.ErrNotFound):
		_, _ = fmt.Fprintln(stderr, "Demo user not found")
	case errors.Is(err, domainaccount.ErrNotFound):
		_, _ = fmt.Fprintln(stderr, "User not found")
	case errors.Is(err, domainaccount.ErrEmailTaken):
		_, _ = fmt.Fprintln(stderr, "Email already taken")
	case errors.Is(err, errVerification):
		_, _ = fmt.Fprintln(stderr, "Pack verification failed")
	default:
		_, _ = fmt.Fprintln(stderr, "Admin command failed")
	}
	return 1
}

var errVerification = errors.New("pack verification failed")

func (o options) run(ctx context.Context, in io.Reader, out io.Writer, svc *applicationadmin.Service) error {
	switch o.command {
	case "demo reset":
		id, version, err := svc.DemoReset(ctx)
		if err != nil {
			return err
		}
		if o.json {
			return json.NewEncoder(out).Encode(map[string]any{"reset": true, "user_id": id, "session_version": version})
		}
		_, err = fmt.Fprintf(out, "Demo user %d reset (session version %d)\n", id, version)
		return err
	case "user list":
		users, err := svc.ListUsers(ctx)
		if err != nil {
			return err
		}
		return writeUsers(out, users, o.json)
	case "db seed-starter":
		result, err := svc.SeedStarter(ctx)
		if err != nil {
			return err
		}
		if o.json {
			return json.NewEncoder(out).Encode(result)
		}
		_, err = fmt.Fprintf(out, "%s (deck %d) — %d words inserted, %d links updated, %d dictionary entries, %d forms, %d sentences added\n", result.Slug, result.DeckID, result.WordsInserted, result.DeckWordsLinked, result.DictEntries, result.DictForms, result.CorpusSentences)
		return err
	case "db status":
		status, err := svc.DBStatus(ctx)
		if err != nil {
			return err
		}
		return writeStatus(out, status, o.json)
	case "packs verify":
		report, err := svc.VerifyPacks(ctx, o.dir)
		if err != nil {
			return err
		}
		if o.json {
			err = json.NewEncoder(out).Encode(map[string]any{"ok": report.OK, "total_decks": report.TotalDecks, "issues": report.Issues})
		} else {
			_, err = fmt.Fprintf(out, "OK: %t\nPublic decks: %d\n", report.OK, report.TotalDecks)
			for _, issue := range report.Issues {
				if err == nil {
					_, err = fmt.Fprintln(out, issue)
				}
			}
		}
		if err == nil && !report.OK {
			return errVerification
		}
		return err
	default:
		return o.changeUser(ctx, in, out, svc)
	}
}

func password(in io.Reader, fromStdin bool) (string, error) {
	if !fromStdin {
		var b [15]byte
		rand.Read(b[:])
		return base64.RawURLEncoding.EncodeToString(b[:]), nil
	}
	data, err := io.ReadAll(io.LimitReader(in, domainaccount.MaxPasswordBytes+3))
	if err != nil {
		return "", err
	}
	if len(data) > domainaccount.MaxPasswordBytes+2 {
		return "", domainaccount.ErrInvalidInput
	}
	value := strings.TrimRight(string(data), "\r\n")
	return value, domainaccount.ValidatePassword(value)
}

type userOutput struct {
	ID          int64     `json:"id"`
	Email       string    `json:"email"`
	DisplayName string    `json:"display_name"`
	Role        string    `json:"role"`
	CreatedAt   time.Time `json:"created_at"`
}

func (o options) changeUser(ctx context.Context, in io.Reader, out io.Writer, svc *applicationadmin.Service) error {
	pw, err := password(in, o.stdin)
	if err != nil {
		return err
	}
	var user domainaccount.User
	if o.command == "user create" {
		user, err = svc.CreateUser(ctx, o.email, pw, o.name, o.role)
	} else {
		user, err = svc.ResetPassword(ctx, o.email, pw)
	}
	if err != nil {
		return err
	}
	if o.stdin {
		pw = ""
	}
	if o.json {
		return json.NewEncoder(out).Encode(struct {
			userOutput
			GeneratedPassword string `json:"generated_password,omitempty"`
		}{userOutput{ID: user.ID, Email: user.Email, DisplayName: user.DisplayName, Role: user.Role, CreatedAt: user.CreatedAt}, pw})
	}
	if _, err = fmt.Fprintf(out, "User %d %q (%s)\n", user.ID, user.Email, user.Role); err == nil && pw != "" {
		_, err = fmt.Fprintln(out, "Generated password:", pw)
	}
	return err
}

func writeUsers(out io.Writer, users []domainaccount.UserSummary, asJSON bool) error {
	if asJSON {
		type summary struct {
			userOutput
			StudiedWords int64 `json:"studied_words"`
		}
		rows := make([]summary, len(users))
		for i, u := range users {
			rows[i] = summary{userOutput{u.ID, u.Email, u.DisplayName, u.Role, u.CreatedAt}, u.StudiedWords}
		}
		return json.NewEncoder(out).Encode(rows)
	}
	w := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	if _, err := fmt.Fprintln(w, "ID\tEMAIL\tNAME\tROLE\tCREATED AT\tSTUDIED WORDS"); err != nil {
		return err
	}
	for _, u := range users {
		if _, err := fmt.Fprintf(w, "%d\t%q\t%q\t%s\t%s\t%d\n", u.ID, u.Email, u.DisplayName, u.Role, u.CreatedAt.Format(time.RFC3339), u.StudiedWords); err != nil {
			return err
		}
	}
	return w.Flush()
}

func writeStatus(out io.Writer, status applicationadmin.Status, asJSON bool) error {
	type counts struct {
		Users           int64 `json:"users"`
		PublicDecks     int64 `json:"public_decks"`
		PrivateDecks    int64 `json:"private_decks"`
		Words           int64 `json:"words"`
		DictEntries     int64 `json:"dict_entries"`
		CorpusSentences int64 `json:"corpus_sentences"`
	}
	c := (*counts)(status.Counts)
	if asJSON {
		return json.NewEncoder(out).Encode(map[string]any{"applied": status.Applied, "pending": status.Pending, "counts": c})
	}
	if _, err := fmt.Fprintf(out, "Applied (%d): %s\nPending (%d): %s\n", len(status.Applied), strings.Join(status.Applied, ", "), len(status.Pending), strings.Join(status.Pending, ", ")); err != nil {
		return err
	}
	if c == nil {
		_, err := fmt.Fprintln(out, "Counts unavailable")
		return err
	}
	_, err := fmt.Fprintf(out, "Users: %d\nPublic decks: %d\nPrivate decks: %d\nWords: %d\nDictionary entries: %d\nCorpus sentences: %d\n", c.Users, c.PublicDecks, c.PrivateDecks, c.Words, c.DictEntries, c.CorpusSentences)
	return err
}
