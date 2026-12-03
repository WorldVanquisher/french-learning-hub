package sqlite

// Migration gate (R6-WB-003; decision page docs/plans/R6-WB-MIGRATION-GATE.md).
//
// A database that holds learner data is never migrated silently: pending
// migrations are applied only when FLH_MIGRATE=apply is set, or when a backup
// marker beside the database proves that a verified backup is a byte copy of
// exactly the files about to be migrated. New and empty databases migrate as
// before. A refusal is a *MigrationRefusedError whose message names the
// pending migrations and the commands to run.

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"french-learning-app/migrations"
)

// MigratePolicy decides what Open does with pending migrations on a database
// that holds learner data.
type MigratePolicy int

const (
	// MigrateGate (FLH_MIGRATE unset or empty) applies pending migrations to
	// a database with learner data only behind a matching backup marker.
	MigrateGate MigratePolicy = iota
	// MigrateApply (FLH_MIGRATE=apply) applies them without a backup check.
	MigrateApply
)

// MigrateEnv is the environment variable read by MigratePolicyFromEnv.
const MigrateEnv = "FLH_MIGRATE"

// MigratePolicyFromEnv reads FLH_MIGRATE. Unknown values are an error, never
// a silent fallback.
func MigratePolicyFromEnv(getenv func(string) string) (MigratePolicy, error) {
	switch v := strings.TrimSpace(getenv(MigrateEnv)); v {
	case "":
		return MigrateGate, nil
	case "apply":
		return MigrateApply, nil
	default:
		return MigrateGate, fmt.Errorf("%s must be empty or \"apply\" (got %q)", MigrateEnv, v)
	}
}

// OpenOptions configures OpenWithOptions.
type OpenOptions struct {
	Migrate MigratePolicy
	// Logf receives one line when pending migrations are applied to a
	// database with learner data, and one when the ledger records migrations
	// this program does not ship. Nil discards them.
	Logf func(format string, args ...any)
}

// MigrationBackupRequiredReason is the fixed /readyz reason of a refusal.
const MigrationBackupRequiredReason = "migration_backup_required"

// MigrationRefusedError means Open found pending migrations on a database
// with learner data and neither FLH_MIGRATE=apply nor a matching backup
// marker. Nothing was migrated.
type MigrationRefusedError struct {
	DBPath  string
	Pending []string
	// Marker says why no backup marker allowed the upgrade.
	Marker string
}

func (e *MigrationRefusedError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "database %s holds learner data and has %d pending migration(s) (%s); refusing to apply them without a verified backup (%s).\n",
		e.DBPath, len(e.Pending), strings.Join(e.Pending, ", "), e.Marker)
	b.WriteString("Back up first, record the backup, then start again:\n")
	b.WriteString("  bash scripts/daily/flh-daily.sh backup   # daily Compose instance; otherwise stop the server and copy app.db* with a SHA256SUMS file\n")
	fmt.Fprintf(&b, "  go run ./cmd/flh-migrate mark-backup -db %s -backup <BACKUP_DIR>\n", e.DBPath)
	fmt.Fprintf(&b, "Or, to migrate without the backup check, start once with %s=apply.", MigrateEnv)
	return b.String()
}

// ReadinessReason makes the refusal a /readyz reason code.
func (e *MigrationRefusedError) ReadinessReason() string { return MigrationBackupRequiredReason }

// BackupMarkerFormat is the marker's format string.
const BackupMarkerFormat = "flh-migrate-backup-marker/v1"

// BackupMarker is the JSON file MarkerPath(db) written by WriteBackupMarker.
type BackupMarker struct {
	Format      string            `json:"format"`
	DB          string            `json:"db"`
	Backup      string            `json:"backup"`
	CreatedAt   string            `json:"created_at"`
	LedgerCount int               `json:"ledger_count"`
	LedgerLast  string            `json:"ledger_last"`
	Integrity   string            `json:"integrity"`
	Files       map[string]string `json:"files"`
}

// MarkerPath is where the backup marker of the database at dbPath lives.
func MarkerPath(dbPath string) string { return dbPath + ".migrate-backup.json" }

// MarkerCheck is the result of CheckBackupMarker.
type MarkerCheck struct {
	Present bool
	Matches bool
	Backup  string
	// Reason explains a missing or non-matching marker (no path, no content).
	Reason string
}

// dbFingerprint hashes the database file and a non-empty WAL, keyed by base
// name. The -shm index is never part of it.
func dbFingerprint(dbPath string) (map[string]string, error) {
	out := map[string]string{}
	sum, err := fileSHA256(dbPath)
	if err != nil {
		return nil, err
	}
	out[filepath.Base(dbPath)] = sum
	wal := dbPath + "-wal"
	if st, err := os.Stat(wal); err == nil && st.Size() > 0 {
		s, err := fileSHA256(wal)
		if err != nil {
			return nil, err
		}
		out[filepath.Base(wal)] = s
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	return out, nil
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// CheckBackupMarker compares the marker beside dbPath with the database files
// as they are now. Call it before SQLite opens the database.
func CheckBackupMarker(dbPath string) MarkerCheck {
	raw, err := os.ReadFile(MarkerPath(dbPath))
	if errors.Is(err, fs.ErrNotExist) {
		return MarkerCheck{Reason: "no backup marker"}
	}
	if err != nil {
		return MarkerCheck{Present: true, Reason: "backup marker unreadable"}
	}
	var m BackupMarker
	if err := json.Unmarshal(raw, &m); err != nil || m.Format != BackupMarkerFormat {
		return MarkerCheck{Present: true, Reason: "backup marker is not " + BackupMarkerFormat}
	}
	if m.Integrity != "ok" || m.DB != filepath.Base(dbPath) || len(m.Files) == 0 {
		return MarkerCheck{Present: true, Backup: m.Backup, Reason: "backup marker is incomplete or names another database"}
	}
	now, err := dbFingerprint(dbPath)
	if err != nil {
		return MarkerCheck{Present: true, Backup: m.Backup, Reason: "database files unreadable"}
	}
	if !sameFiles(now, m.Files) {
		return MarkerCheck{Present: true, Backup: m.Backup, Reason: "backup marker does not match the database (it changed after the backup)"}
	}
	return MarkerCheck{Present: true, Matches: true, Backup: m.Backup}
}

func sameFiles(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

// pendingMigrations lists embedded migrations missing from the ledger, in
// order, without creating the ledger.
func pendingMigrations(db *sql.DB) (all, pending []string, err error) {
	if all, err = shippedMigrations(); err != nil {
		return nil, nil, err
	}
	applied, err := readLedger(db)
	if err != nil {
		return nil, nil, err
	}
	for _, n := range all {
		if !applied[n] {
			pending = append(pending, n)
		}
	}
	return all, pending, nil
}

// shippedMigrations lists the embedded migrations in order.
func shippedMigrations() ([]string, error) {
	entries, err := fs.ReadDir(migrations.Files, ".")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

// readLedger is appliedMigrations without creating the ledger: a database
// that has none yet has an empty one.
func readLedger(db *sql.DB) (map[string]bool, error) {
	var exists int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='schema_migrations'`).Scan(&exists); err != nil {
		return nil, fmt.Errorf("read schema: %w", err)
	}
	if exists == 0 {
		return map[string]bool{}, nil
	}
	return appliedMigrations(db)
}

// unknownMigrations lists, sorted and never nil, the ledger names that are
// not among shipped: a newer program recorded them.
func unknownMigrations(shipped []string, ledger map[string]bool) []string {
	known := make(map[string]bool, len(shipped))
	for _, n := range shipped {
		known[n] = true
	}
	unknown := []string{}
	for n := range ledger {
		if !known[n] {
			unknown = append(unknown, n)
		}
	}
	sort.Strings(unknown)
	return unknown
}

// ledgerSummary is the ledger's row count and its last name.
func ledgerSummary(ledger map[string]bool) (count int, last string) {
	for n := range ledger {
		last = max(last, n)
	}
	return len(ledger), last
}

// PrintableMigrationNames joins ledger names for one line of text. A name is
// database content, so one with anything but printable non-space characters
// is quoted: it cannot add a line or pass for several names.
func PrintableMigrationNames(names []string, sep string) string {
	out := make([]string, len(names))
	for i, n := range names {
		out[i] = n
		if n == "" || strings.IndexFunc(n, func(r rune) bool { return r == ' ' || !strconv.IsPrint(r) }) >= 0 {
			out[i] = strconv.Quote(n)
		}
	}
	return strings.Join(out, sep)
}

// holdsLearnerData reports whether any table other than the migration ledger
// and SQLite's own tables has at least one row.
func holdsLearnerData(db *sql.DB) (bool, error) {
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\' AND name <> 'schema_migrations' ORDER BY name`)
	if err != nil {
		return false, fmt.Errorf("list tables: %w", err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			rows.Close()
			return false, err
		}
		tables = append(tables, n)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, err
	}
	for _, t := range tables {
		var one int
		err := db.QueryRow(`SELECT 1 FROM "` + strings.ReplaceAll(t, `"`, `""`) + `" LIMIT 1`).Scan(&one)
		if err == nil {
			return true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return false, fmt.Errorf("read table %s: %w", t, err)
		}
	}
	return false, nil
}

// gateMigrations decides whether migrate may run. marker was taken before
// the database was opened.
func gateMigrations(db *sql.DB, dbPath string, opts OpenOptions, marker MarkerCheck) error {
	_, pending, err := pendingMigrations(db)
	if err != nil || len(pending) == 0 {
		return err
	}
	data, err := holdsLearnerData(db)
	if err != nil || !data {
		return err
	}
	logf := opts.Logf
	if logf == nil {
		logf = func(string, ...any) {}
	}
	switch {
	case opts.Migrate == MigrateApply:
		logf("migrations: %s=apply: applying %d pending migration(s) (%s) to a database with learner data without a backup check",
			MigrateEnv, len(pending), strings.Join(pending, ", "))
		return nil
	case marker.Matches:
		logf("migrations: verified backup marker (backup %s) matches the database; applying %d pending migration(s) (%s)",
			marker.Backup, len(pending), strings.Join(pending, ", "))
		return nil
	default:
		return &MigrationRefusedError{DBPath: dbPath, Pending: pending, Marker: marker.Reason}
	}
}

// GateStatus is what `flh-migrate status` reports. It holds names and
// counts only.
type GateStatus struct {
	LedgerCount int      `json:"ledger_count"`
	LedgerLast  string   `json:"ledger_last"`
	Pending     []string `json:"pending"`
	// Unknown names the ledger rows this binary does not ship.
	Unknown     []string `json:"unknown"`
	LearnerData bool     `json:"learner_data"`
	Marker      string   `json:"marker"`
	Decision    string   `json:"decision"`
}

// InspectGate reports, without writing to the database, what Open would do
// under policy. It reads a scratch copy in scratchDir.
func InspectGate(dbPath, scratchDir string, policy MigratePolicy) (GateStatus, error) {
	if _, err := os.Stat(dbPath); errors.Is(err, fs.ErrNotExist) {
		// Every shipped migration would apply; the ledger is empty.
		all, err := shippedMigrations()
		if err != nil {
			return GateStatus{}, err
		}
		return GateStatus{Pending: all, Unknown: []string{}, Decision: "new database: migrations apply"}, nil
	}
	marker := CheckBackupMarker(dbPath)
	db, err := openScratchCopy(dbPath, scratchDir)
	if err != nil {
		return GateStatus{}, err
	}
	defer db.Close()
	all, pending, err := pendingMigrations(db)
	if err != nil {
		return GateStatus{}, err
	}
	data, err := holdsLearnerData(db)
	if err != nil {
		return GateStatus{}, err
	}
	ledger, err := readLedger(db)
	if err != nil {
		return GateStatus{}, err
	}
	st := GateStatus{Pending: pending, Unknown: unknownMigrations(all, ledger), LearnerData: data, Marker: "matches"}
	st.LedgerCount, st.LedgerLast = ledgerSummary(ledger)
	if st.Pending == nil {
		st.Pending = []string{}
	}
	if !marker.Matches {
		st.Marker = marker.Reason
	}
	switch {
	case len(pending) == 0:
		st.Decision = "up to date"
	case !data:
		st.Decision = "no learner data: migrations apply"
	case policy == MigrateApply:
		st.Decision = MigrateEnv + "=apply: migrations apply without a backup check"
	case marker.Matches:
		st.Decision = "backup marker matches: migrations apply"
	default:
		st.Decision = "refused: " + MigrationBackupRequiredReason
	}
	return st, nil
}

// openScratchCopy copies the database (and a WAL) into dir and opens the copy.
func openScratchCopy(dbPath, dir string) (*sql.DB, error) {
	for _, suffix := range []string{"", "-wal"} {
		src := dbPath + suffix
		if _, err := os.Stat(src); errors.Is(err, fs.ErrNotExist) && suffix != "" {
			continue
		}
		if err := copyFile(src, filepath.Join(dir, "scratch.db"+suffix)); err != nil {
			return nil, err
		}
	}
	db, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "scratch.db"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// WriteBackupMarker verifies backupDir (a flh-daily.sh backup: SHA256SUMS
// listing the database file, every listed file matching, integrity ok on a
// scratch copy) and that its database bytes equal the live database's, then
// writes MarkerPath(dbPath) 0600 (replacing an older marker). scratchDir
// must be an empty private directory.
func WriteBackupMarker(dbPath, backupDir, scratchDir string, now time.Time) (BackupMarker, error) {
	base := filepath.Base(dbPath)
	sums, err := readSHA256SUMS(filepath.Join(backupDir, "SHA256SUMS"))
	if err != nil {
		return BackupMarker{}, err
	}
	if _, ok := sums[base]; !ok {
		return BackupMarker{}, fmt.Errorf("backup SHA256SUMS does not list %s", base)
	}
	for name, want := range sums {
		got, err := fileSHA256(filepath.Join(backupDir, name))
		if err != nil {
			return BackupMarker{}, fmt.Errorf("backup file %s unreadable", name)
		}
		if got != want {
			return BackupMarker{}, fmt.Errorf("backup file %s does not match SHA256SUMS", name)
		}
	}
	backupPrint, err := dbFingerprint(filepath.Join(backupDir, base))
	if err != nil {
		return BackupMarker{}, err
	}
	live, err := dbFingerprint(dbPath)
	if err != nil {
		return BackupMarker{}, fmt.Errorf("live database unreadable: %w", err)
	}
	if !sameFiles(backupPrint, live) {
		return BackupMarker{}, errors.New("the backup is not a byte copy of the live database (stop the server, take a new backup, then mark it)")
	}
	db, err := openScratchCopy(filepath.Join(backupDir, base), scratchDir)
	if err != nil {
		return BackupMarker{}, err
	}
	defer db.Close()
	var integrity string
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		return BackupMarker{}, fmt.Errorf("integrity check: %w", err)
	}
	if integrity != "ok" {
		return BackupMarker{}, errors.New("backup integrity check failed")
	}
	// The backup's own ledger, as flh-daily.sh records it: a newer program's
	// rows count too.
	ledger, err := readLedger(db)
	if err != nil {
		return BackupMarker{}, err
	}
	m := BackupMarker{
		Format: BackupMarkerFormat, DB: base, Backup: filepath.Base(filepath.Clean(backupDir)),
		CreatedAt: now.UTC().Format(time.RFC3339), Integrity: "ok", Files: live,
	}
	m.LedgerCount, m.LedgerLast = ledgerSummary(ledger)
	raw, err := json.MarshalIndent(m, "", " ")
	if err != nil {
		return BackupMarker{}, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dbPath), ".migrate-backup-*.tmp")
	if err != nil {
		return BackupMarker{}, err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return BackupMarker{}, err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		tmp.Close()
		return BackupMarker{}, err
	}
	if err := tmp.Close(); err != nil {
		return BackupMarker{}, err
	}
	if err := os.Rename(tmp.Name(), MarkerPath(dbPath)); err != nil {
		return BackupMarker{}, err
	}
	return m, nil
}

// readSHA256SUMS parses "<hex>  <name>" lines (sha256sum output). Names with
// a path separator are refused.
func readSHA256SUMS(path string) (map[string]string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("backup has no readable SHA256SUMS (not a flh-daily.sh backup)")
	}
	out := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || len(fields[0]) != 64 {
			return nil, errors.New("backup SHA256SUMS is malformed")
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name != filepath.Base(name) || name == "." || name == ".." {
			return nil, errors.New("backup SHA256SUMS names a path outside the backup")
		}
		out[name] = strings.ToLower(fields[0])
	}
	return out, nil
}
