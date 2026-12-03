// Command flh-migrate inspects the migration gate of a database and records
// a verified backup for it (R6-WB-003; docs/plans/R6-WB-MIGRATION-GATE.md).
//
//	flh-migrate status      -db DB_PATH [-json]
//	flh-migrate mark-backup -db DB_PATH -backup BACKUP_DIR
//
// status reads a scratch copy and never writes to the database: ledger,
// pending migrations, ledger names this binary does not ship, whether the
// database holds learner data, the backup marker and what the server would do
// under the current FLH_MIGRATE.
// mark-backup verifies a flh-daily.sh backup (SHA256SUMS, integrity on a
// scratch copy, byte-equal to the live database: stop the server first) and
// writes DB_PATH.migrate-backup.json (0600). It prints names and counts only.
//
// Exit 0 success, 1 refused or not verified, 2 usage.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"french-learning-app/internal/storage/sqlite"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, os.Getenv, time.Now))
}

func usage(w io.Writer) int {
	fmt.Fprintln(w, "usage: flh-migrate status -db DB_PATH [-json] | mark-backup -db DB_PATH -backup BACKUP_DIR")
	return 2
}

func run(args []string, stdout, stderr io.Writer, getenv func(string) string, now func() time.Time) int {
	if len(args) == 0 {
		return usage(stderr)
	}
	fs := flag.NewFlagSet("flh-migrate "+args[0], flag.ContinueOnError)
	fs.SetOutput(stderr)
	dbPath := fs.String("db", "", "database path (DB_PATH)")
	backup := fs.String("backup", "", "backup directory (mark-backup)")
	asJSON := fs.Bool("json", false, "status as JSON")
	if err := fs.Parse(args[1:]); err != nil || *dbPath == "" || fs.NArg() != 0 {
		return usage(stderr)
	}
	scratch, err := os.MkdirTemp("", "flh-migrate-")
	if err != nil {
		fmt.Fprintf(stderr, "flh-migrate: scratch directory: %v\n", err)
		return 1
	}
	defer os.RemoveAll(scratch)

	switch args[0] {
	case "status":
		if *backup != "" {
			return usage(stderr)
		}
		policy, err := sqlite.MigratePolicyFromEnv(getenv)
		if err != nil {
			fmt.Fprintf(stderr, "flh-migrate: %v\n", err)
			return 2
		}
		st, err := sqlite.InspectGate(*dbPath, scratch, policy)
		if err != nil {
			fmt.Fprintf(stderr, "flh-migrate: cannot inspect %s: %v\n", *dbPath, err)
			return 1
		}
		if *asJSON {
			enc := json.NewEncoder(stdout)
			enc.SetIndent("", " ")
			enc.Encode(st)
		} else {
			fmt.Fprintf(stdout, "ledger: %d applied, last %s\n", st.LedgerCount, ledgerName(st.LedgerLast))
			fmt.Fprintf(stdout, "pending: %d %s\n", len(st.Pending), strings.Join(st.Pending, " "))
			unknown := sqlite.PrintableMigrationNames(st.Unknown, " ")
			fmt.Fprintf(stdout, "unknown to this binary: %s\n", orNone(unknown))
			fmt.Fprintf(stdout, "learner data: %t\n", st.LearnerData)
			fmt.Fprintf(stdout, "backup marker: %s\n", orNone(st.Marker))
			fmt.Fprintf(stdout, "server would: %s\n", st.Decision)
		}
		if strings.HasPrefix(st.Decision, "refused") {
			return 1
		}
		return 0
	case "mark-backup":
		if *backup == "" || *asJSON {
			return usage(stderr)
		}
		m, err := sqlite.WriteBackupMarker(*dbPath, *backup, scratch, now())
		if err != nil {
			fmt.Fprintf(stderr, "flh-migrate: backup not recorded: %v\n", err)
			return 1
		}
		fmt.Fprintf(stdout, "flh-migrate: verified backup %s (ledger %d, last %s); marker written to %s\n",
			m.Backup, m.LedgerCount, ledgerName(m.LedgerLast), sqlite.MarkerPath(*dbPath))
		return 0
	default:
		return usage(stderr)
	}
}

// ledgerName is the ledger's last name for a line of text.
func ledgerName(name string) string {
	if name == "" {
		return "none"
	}
	return sqlite.PrintableMigrationNames([]string{name}, " ")
}

func orNone(s string) string {
	if s == "" {
		return "none"
	}
	return s
}
