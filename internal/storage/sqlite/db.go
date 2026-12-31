// Package sqlite provides a SQLite-backed implementation of the domain
// repository, plus helpers to open the database and apply migrations.
package sqlite

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"sort"
	"strings"

	"french-learning-app/migrations"

	_ "modernc.org/sqlite" // pure-Go SQLite driver (no CGO)
)

// Open opens (creating if needed) the SQLite database at path and applies all
// pending migrations under the migration gate (FLH_MIGRATE, migrate_gate.go):
// a database holding learner data is migrated only with FLH_MIGRATE=apply or
// a matching backup marker; otherwise Open returns *MigrationRefusedError and
// migrates nothing. A ledger naming migrations this program does not ship is
// logged once and not refused. Foreign keys and WAL are enabled for sane
// defaults.
func Open(path string) (*sql.DB, error) {
	policy, err := MigratePolicyFromEnv(os.Getenv)
	if err != nil {
		return nil, err
	}
	return OpenWithOptions(path, OpenOptions{Migrate: policy, Logf: log.Printf})
}

func pathChangesDSNTarget(path string) bool {
	if strings.ContainsAny(path, "?#") {
		return true
	}
	for i := 0; i+2 < len(path); i++ {
		if path[i] == '%' && isHex(path[i+1]) && isHex(path[i+2]) {
			return true
		}
	}
	return false
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

// OpenWithOptions is Open with an explicit migration policy instead of the
// environment.
func OpenWithOptions(path string, opts OpenOptions) (*sql.DB, error) {
	// The backup marker is compared with the files before SQLite touches them.
	marker := MarkerCheck{Reason: "no backup marker"}
	if _, err := os.Stat(MarkerPath(path)); err == nil {
		marker = CheckBackupMarker(path)
	}
	// The path goes into a "file:...?..." DSN, where '?', '#' and a %XX escape
	// would change which file is opened (a#b.db opens "a"). Refuse rather than
	// write learner records somewhere other than the file the path names. A '%'
	// that is not followed by two hex digits is read literally and stays valid.
	if pathChangesDSNTarget(path) {
		return nil, fmt.Errorf("open sqlite: the database path must not contain '?', '#' or a '%%XX' escape: %q", path)
	}
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// A single writer avoids "database is locked" under concurrent writes.
	db.SetMaxOpenConns(1)

	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("ping sqlite: %w", err)
	}
	warnUnknownMigrations(db, opts.Logf)
	if err := gateMigrations(db, path, opts, marker); err != nil {
		db.Close()
		var refused *MigrationRefusedError
		if errors.As(err, &refused) {
			return nil, err
		}
		return nil, fmt.Errorf("check pending migrations: %w", err)
	}
	if err := migrate(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("apply migrations: %w", err)
	}
	return db, nil
}

// warnUnknownMigrations logs one line when the ledger records migrations this
// program does not ship: a newer version migrated the database. It reports
// only and never refuses. A ledger it cannot read is left to the gate and
// migrate, which return the error.
func warnUnknownMigrations(db *sql.DB, logf func(format string, args ...any)) {
	if logf == nil {
		return
	}
	shipped, err := shippedMigrations()
	if err != nil {
		return
	}
	ledger, err := readLedger(db)
	if err != nil {
		return
	}
	if unknown := unknownMigrations(shipped, ledger); len(unknown) > 0 {
		logf("migrations: warning: the database records %d migration(s) unknown to this program (%s); a newer version migrated it, and running an older one on it is not supported (see the rollback notes in the release guide)",
			len(unknown), PrintableMigrationNames(unknown, ", "))
	}
}

// migrate applies each embedded *.sql file in lexical order EXACTLY ONCE,
// tracked in a schema_migrations ledger. Early migrations (001-006) are written
// with idempotent statements (IF NOT EXISTS) and were historically re-run on
// every Open; that remains harmless. Later migrations may use non-idempotent
// statements (e.g. ALTER TABLE ... DROP COLUMN in 007), which must not re-run —
// and, once 007 drops a column an earlier migration references, that earlier
// migration must not re-run either. The ledger guarantees both: on an existing
// database with no ledger yet, all files run once more (idempotently) and are
// recorded; from then on each file is skipped once recorded. Each migration and
// its ledger insert are committed together, so a migration is recorded only if
// it fully applied.
func migrate(db *sql.DB) error { return migrateFS(db, migrations.Files) }

// migrateFS is migrate over the given migration files (tests give it a set with a file
// numbered below the ledger's last one, the way a number reserved earlier can arrive late).
// Files are applied in file-name order, each only if the ledger lacks its name.
func migrateFS(db *sql.DB, files fs.FS) error {
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		name       TEXT PRIMARY KEY,
		applied_at TEXT NOT NULL DEFAULT (datetime('now'))
	)`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	applied, err := appliedMigrations(db)
	if err != nil {
		return err
	}

	entries, err := fs.ReadDir(files, ".")
	if err != nil {
		return err
	}

	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)

	for _, name := range names {
		if applied[name] {
			continue
		}
		b, err := fs.ReadFile(files, name)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}
		tx, err := db.Begin()
		if err != nil {
			return fmt.Errorf("begin migration %s: %w", name, err)
		}
		if _, err := tx.Exec(string(b)); err != nil {
			tx.Rollback()
			return fmt.Errorf("exec migration %s: %w", name, err)
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations (name) VALUES (?)`, name); err != nil {
			tx.Rollback()
			return fmt.Errorf("record migration %s: %w", name, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %s: %w", name, err)
		}
	}
	return nil
}

// appliedMigrations returns the set of migration filenames already recorded in
// the ledger.
func appliedMigrations(db *sql.DB) (map[string]bool, error) {
	rows, err := db.Query(`SELECT name FROM schema_migrations`)
	if err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	defer rows.Close()
	applied := make(map[string]bool)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("scan schema_migrations: %w", err)
		}
		applied[name] = true
	}
	return applied, rows.Err()
}
