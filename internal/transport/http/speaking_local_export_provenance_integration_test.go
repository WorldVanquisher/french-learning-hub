package http_test

// R6-EXT-018: where the local transcriber's provenance reaches an export.
//
// - GET /speaking/export (speaking_attempt_export_v1) carries it per machine
//   transcription: "local:<deployment_id>:speaking_transcription_v1".
// - learning_history_export_v1 (Workbooks-owned) carries a transcript version's
//   origin ("corrected" from a machine transcript, "transcription", "typed") and,
//   since R6-WB-055 (recommendation A of R6-EXT-018), the transcriber of the
//   machine transcription it came from, per version (null for typed).

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/storage/sqlite"
)

func TestSpeakingLocal_ProvenanceInExports(t *testing.T) {
	f, _ := newLocalSpeakingFixture(t, 5*time.Second)
	ex := f.start(t)
	audio := synthAudio("local-export-provenance", 4_000)
	take, _ := f.recordTake(t, ex, audio)
	status, res, _ := f.transcribe(t, take, skeyA, audio, "audio/wav", false)
	if status != http.StatusCreated {
		t.Fatalf("transcribe: %d %v", status, res)
	}
	machineID := path(res, "transcription", "id")
	if _, view := f.confirm(t, take, transcriptV1(t), machineID); view == nil {
		t.Fatal("confirm failed")
	}
	want := "local:" + localDeployment + ":speaking_transcription_v1"

	// 1. Speaking's own export names the local deployment.
	resp, err := http.Get(f.srv.URL + "/speaking/export")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	sc := bufio.NewScanner(strings.NewReader(string(raw)))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	var line map[string]any
	for sc.Scan() {
		if err := json.Unmarshal(sc.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
	}
	trs, _ := line["transcriptions"].([]any)
	if len(trs) != 1 || path(trs[0], "transcriber") != want || path(trs[0], "id") != machineID {
		t.Fatalf("speaking export transcriptions = %v, want transcriber %s", trs, want)
	}
	scripts, _ := line["transcripts"].([]any)
	if len(scripts) != 1 || path(scripts[0], "transcription_id") != machineID {
		t.Fatalf("speaking export transcripts = %v", scripts)
	}
	if strings.Contains(string(raw), "audio_base64") {
		t.Fatal("audio must never be exported")
	}

	// 2. The learning history export keeps the version, its origin and its transcriber.
	hist := application.NewHistoryExportService(sqlite.NewSpeakingRepository(f.db), nil, nil, nil, nil)
	out, err := hist.Export(context.Background(), application.HistoryExportOptions{Transcripts: true})
	if err != nil {
		t.Fatal(err)
	}
	var takeRec application.HistoryRecord
	for _, r := range out.Records {
		if r["kind"] == "speaking_take" {
			takeRec = r
		}
	}
	if takeRec == nil {
		t.Fatalf("no speaking_take record in %d records", len(out.Records))
	}
	versions, _ := takeRec["transcripts"].([]map[string]any)
	if len(versions) != 1 || versions[0]["origin"] != "corrected" || versions[0]["version"] != 1 {
		t.Fatalf("history transcripts = %#v", takeRec["transcripts"])
	}
	if versions[0]["transcriber"] != want {
		t.Fatalf("history transcriber = %v, want %s (R6-WB-055)", versions[0]["transcriber"], want)
	}
}
