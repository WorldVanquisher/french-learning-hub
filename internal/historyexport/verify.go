package historyexport

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
)

const exportFormat = "learning_history_export_v1"

// verifyExport checks that an NDJSON body is a whole export: a
// learning_history_export_v1 header first, a footer last, the footer's count
// equal to the lines between them, and its SHA-256 matching those lines. It
// reads lines as the import preview does (internal/application): surrounding
// white space and empty lines are not part of the checksum, which covers the
// record lines joined by "\n".
func verifyExport(body []byte) error {
	type line struct {
		raw    []byte
		fields map[string]any
	}
	var lines []line
	for i, raw := range bytes.Split(body, []byte("\n")) {
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 {
			continue
		}
		var fields map[string]any
		if err := json.Unmarshal(raw, &fields); err != nil {
			return fmt.Errorf("line %d is not complete JSON", i+1)
		}
		lines = append(lines, line{raw, fields})
	}
	if len(lines) == 0 || lines[0].fields["kind"] != "header" || lines[0].fields["format"] != exportFormat {
		return errors.New("the first line is not a " + exportFormat + " header")
	}
	footer := lines[len(lines)-1].fields
	if footer["kind"] != "footer" {
		return errors.New("the last line is not a footer: the export ends early or has lines after its footer")
	}
	records := lines[1 : len(lines)-1]
	if n, ok := footer["records"].(float64); !ok || n != float64(len(records)) {
		return fmt.Errorf("the footer's record count does not match the %d record line(s)", len(records))
	}
	h := sha256.New()
	for i, l := range records {
		if i > 0 {
			h.Write([]byte("\n"))
		}
		h.Write(l.raw)
	}
	if footer["sha256"] != hex.EncodeToString(h.Sum(nil)) {
		return errors.New("the record lines do not match the footer's SHA-256")
	}
	return nil
}
