package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var suggT0 = time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)

type suggRig struct {
	db        *sql.DB
	entries   *EntryRepository
	knowledge *KnowledgeRepository
	concepts  *ConceptRepository
	repo      *ConceptSuggestionRepository
}

type suggUnit struct{ unitID, entryID, extractionID, analysisID int64 }

func newSuggRig(t *testing.T) *suggRig {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "sugg.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	repo := NewConceptSuggestionRepository(db)
	n := 0
	repo.now = func() time.Time { n++; return suggT0.Add(time.Duration(n) * time.Minute) }
	return &suggRig{db: db, entries: NewEntryRepository(db), knowledge: NewKnowledgeRepository(db),
		concepts: NewConceptRepository(db), repo: repo}
}

// unit seeds a fresh entry with one extraction holding one grammar unit.
func (r *suggRig) unit(t *testing.T, canonical string) suggUnit {
	t.Helper()
	entryID, analysisID := seedEntryWithAnalysis(t, r.entries, r.knowledge)
	return r.extract(t, entryID, analysisID, canonical)
}

// extract adds a (newer) extraction with one unit to an existing entry.
func (r *suggRig) extract(t *testing.T, entryID, analysisID int64, canonical string) suggUnit {
	t.Helper()
	units := []domain.ExtractedUnit{grammarUnit(canonical)}
	v, err := r.knowledge.Create(context.Background(), domain.NewExtractionInput{EntryID: entryID, SourceAnalysisID: analysisID,
		Extractor: "x", Units: units, Recommendations: domain.ApplyAdmissionV1(units)})
	if err != nil {
		t.Fatalf("create extraction: %v", err)
	}
	return suggUnit{unitID: v.Units[0].Unit.ID, entryID: entryID, extractionID: v.Extraction.ID, analysisID: analysisID}
}

func (r *suggRig) concept(t *testing.T, target string) *domain.KnowledgeConcept {
	t.Helper()
	return mustConcept(t, r.concepts, domain.ConceptIdentity{Target: target, PedagogicalIntent: "grammar"})
}

// suggested commits a one-item completed run suggesting conceptID for u and
// returns the stored item.
func (r *suggRig) suggested(t *testing.T, op string, u suggUnit, c *domain.KnowledgeConcept) *domain.ConceptSuggestionItem {
	t.Helper()
	cid := c.ID
	run, replay, err := r.repo.CommitSuggestionRun(context.Background(), domain.NewSuggestionRun{
		OperationID: op, RequestUnitIDs: []int64{u.unitID}, Status: domain.SuggestionRunCompleted, Generator: "fake:gen", ProviderCalled: true,
		Items: []domain.NewSuggestionItem{{UnitID: u.unitID, EntryID: u.entryID, SourceExtractionID: u.extractionID,
			Candidates: []domain.SuggestionCandidate{{ConceptID: c.ID, Rank: 1, Source: "exact_signature", Signature: c.Signature, Target: c.Identity().Target}},
			Outcome:    domain.SuggestionSuggested, SuggestedConceptID: &cid, Reason: "same wording"}},
	})
	if err != nil || replay || len(run.Items) != 1 {
		t.Fatalf("commit %s: %+v replay=%v err=%v", op, run, replay, err)
	}
	return &run.Items[0]
}

func (r *suggRig) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := r.db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// ---- SuggestionSourceUnits ----

func TestSuggestionSourceUnitsReturnsUnitsInRequestOrderWithTheirDistinctConcepts(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	a, b := r.unit(t, "a"), r.unit(t, "b")
	c1, c2 := r.concept(t, "c1"), r.concept(t, "c2")
	for _, c := range []*domain.KnowledgeConcept{c1, c2} {
		if _, err := r.concepts.RecordDistinction(ctx, b.unitID, c.ID, domain.SourceHuman, ""); err != nil {
			t.Fatal(err)
		}
	}
	got, err := r.repo.SuggestionSourceUnits(ctx, []int64{b.unitID, a.unitID})
	if err != nil || len(got) != 2 {
		t.Fatalf("got %+v err %v", got, err)
	}
	if got[0].Unit.ID != b.unitID || got[1].Unit.ID != a.unitID || got[0].EntryID != b.entryID {
		t.Errorf("order or entry wrong: %+v", got)
	}
	if !got[0].DistinctConceptIDs[c1.ID] || !got[0].DistinctConceptIDs[c2.ID] || len(got[1].DistinctConceptIDs) != 0 {
		t.Errorf("distinct sets = %v / %v", got[0].DistinctConceptIDs, got[1].DistinctConceptIDs)
	}
	if empty, err := r.repo.SuggestionSourceUnits(ctx, nil); err != nil || empty == nil || len(empty) != 0 {
		t.Errorf("no ids = %#v, %v; want a non-nil empty slice", empty, err)
	}
}

func TestSuggestionSourceUnitsNamesTheUnitThatIsMissingOrNotReviewable(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	ok := r.unit(t, "ok")
	hasSame := r.unit(t, "same")
	invalid := r.unit(t, "invalid")
	old := r.unit(t, "old")
	c := r.concept(t, "c")
	if _, err := r.concepts.LinkSame(ctx, hasSame.unitID, c.ID, domain.SourceHuman, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := r.concepts.MarkUnitInvalid(ctx, invalid.unitID, domain.SourceHuman, "", ""); err != nil {
		t.Fatal(err)
	}
	r.extract(t, old.entryID, old.analysisID, "newer") // makes old.unitID leave the current extraction

	cases := []struct {
		name   string
		id     int64
		reason string
	}{
		{"missing", ok.unitID + 9999, "does not exist"},
		{"current SAME", hasSame.unitID, string(domain.StaleUnitHasCurrentSame)},
		{"INVALID", invalid.unitID, string(domain.StaleUnitInvalid)},
		{"not current extraction", old.unitID, string(domain.StaleUnitNotCurrentExtraction)},
	}
	for _, tc := range cases {
		_, err := r.repo.SuggestionSourceUnits(ctx, []int64{ok.unitID, tc.id})
		if !errors.Is(err, domain.ErrValidation) || !strings.Contains(err.Error(), tc.reason) || !strings.Contains(err.Error(), "unit ") {
			t.Errorf("%s: err = %v, want a validation error containing %q", tc.name, err, tc.reason)
		}
	}
}

// ---- SuggestionCatalog and ConceptMemberExamples ----

func TestSuggestionCatalogListsNonRetiredConceptsOldestFirst(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	if got, err := r.repo.SuggestionCatalog(ctx); err != nil || len(got) != 0 {
		t.Fatalf("empty catalog = %+v, %v", got, err)
	}
	a, b, c := r.concept(t, "a"), r.concept(t, "b"), r.concept(t, "c")
	if _, err := r.db.Exec(`UPDATE knowledge_concepts SET lifecycle_state = 'retired' WHERE id = ?`, b.ID); err != nil {
		t.Fatal(err)
	}
	got, err := r.repo.SuggestionCatalog(ctx)
	if err != nil || len(got) != 2 || got[0].ID != a.ID || got[1].ID != c.ID {
		t.Fatalf("catalog = %+v err %v, want [a c] (retired b excluded, oldest first)", got, err)
	}
}

func TestConceptMemberExamplesPutsThePreferredUnitFirstThenLowestIDAndHonoursTheLimit(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	c := r.concept(t, "c")
	empty := r.concept(t, "empty")
	u1, u2, u3 := r.unit(t, "first"), r.unit(t, "second"), r.unit(t, "third")
	for _, u := range []suggUnit{u1, u2, u3} {
		if _, err := r.concepts.LinkSame(ctx, u.unitID, c.ID, domain.SourceHuman, nil, ""); err != nil {
			t.Fatal(err)
		}
	}
	got, err := r.repo.ConceptMemberExamples(ctx, []int64{c.ID, empty.ID}, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(got[c.ID]) != 2 || got[c.ID][0].Canonical != "first" || got[c.ID][1].Canonical != "second" {
		t.Fatalf("no preferred unit: %+v, want first, second by unit id", got[c.ID])
	}
	if got[empty.ID] == nil || len(got[empty.ID]) != 0 {
		t.Errorf("a Concept without members = %#v, want a non-nil empty list", got[empty.ID])
	}
	if _, err := r.concepts.SetPreferredUnit(ctx, c.ID, u3.unitID); err != nil {
		t.Fatal(err)
	}
	got, _ = r.repo.ConceptMemberExamples(ctx, []int64{c.ID}, 2)
	if len(got[c.ID]) != 2 || got[c.ID][0].Canonical != "third" || got[c.ID][1].Canonical != "first" {
		t.Errorf("preferred unit: %+v, want third (preferred) then first", got[c.ID])
	}
	if got[c.ID][0].Statement == "" {
		t.Error("the statement must be returned with the canonical wording")
	}
}

// ---- CommitSuggestionRun, Get, List ----

func TestCommitSuggestionRunRoundTripsRunItemsAndDerivedCounts(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u1, u2 := r.unit(t, "u1"), r.unit(t, "u2")
	c := r.concept(t, "c")
	cid := c.ID
	in := domain.NewSuggestionRun{OperationID: "op-1", RequestUnitIDs: []int64{u2.unitID, u1.unitID}, Status: domain.SuggestionRunCompleted,
		Generator: "fake:gen", ProviderCalled: true, Items: []domain.NewSuggestionItem{
			{UnitID: u2.unitID, EntryID: u2.entryID, SourceExtractionID: u2.extractionID, Outcome: domain.SuggestionNoCandidates, Reason: "nothing to compare",
				Candidates: []domain.SuggestionCandidate{}},
			{UnitID: u1.unitID, EntryID: u1.entryID, SourceExtractionID: u1.extractionID, Outcome: domain.SuggestionSuggested, SuggestedConceptID: &cid, Reason: "same",
				Candidates: []domain.SuggestionCandidate{{ConceptID: c.ID, Rank: 1, Source: "bm25", Signature: c.Signature, Target: "c"}}},
		}}
	run, replay, err := r.repo.CommitSuggestionRun(ctx, in)
	if err != nil || replay {
		t.Fatalf("commit: replay=%v err=%v", replay, err)
	}
	if run.OperationID != "op-1" || run.Status != domain.SuggestionRunCompleted || run.FailureCode != nil || !run.ProviderCalled ||
		run.Generator != "fake:gen" || run.CandidatePolicy != domain.ConceptSuggestionCandidatePolicy || run.CandidateLimit != domain.SuggestionCandidatesPerUnit ||
		run.CreatedAt.IsZero() {
		t.Errorf("run fields: %+v", run)
	}
	if len(run.RequestUnitIDs) != 2 || run.RequestUnitIDs[0] != u2.unitID || run.RequestUnitIDs[1] != u1.unitID {
		t.Errorf("request order lost: %v", run.RequestUnitIDs)
	}
	if run.ItemCount != 2 || run.SuggestedCount != 1 || len(run.Items) != 2 {
		t.Fatalf("counts: items %d suggested %d len %d", run.ItemCount, run.SuggestedCount, len(run.Items))
	}
	first, second := run.Items[0], run.Items[1]
	if first.Ordinal != 1 || first.UnitID != u2.unitID || first.Outcome != domain.SuggestionNoCandidates || first.SuggestedConceptID != nil ||
		first.State != domain.SuggestionItemNoSuggestion || first.Unit == nil || first.Unit.Canonical != "u2" {
		t.Errorf("first item: %+v", first)
	}
	if second.Ordinal != 2 || second.SuggestedConceptID == nil || *second.SuggestedConceptID != c.ID || second.State != domain.SuggestionItemOpen ||
		len(second.Candidates) != 1 || second.Candidates[0].Source != "bm25" || second.Candidates[0].Signature != c.Signature || second.Reason != "same" {
		t.Errorf("second item: %+v", second)
	}
}

func TestCommitSuggestionRunReplaysTheSameRequestAndRefusesADifferentOne(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u1, u2 := r.unit(t, "u1"), r.unit(t, "u2")
	c := r.concept(t, "c")
	first := r.suggested(t, "op", u1, c)
	runs := func() int { return r.count(t, `SELECT COUNT(*) FROM concept_suggestion_runs`) }
	items := func() int { return r.count(t, `SELECT COUNT(*) FROM concept_suggestion_items`) }
	if runs() != 1 || items() != 1 {
		t.Fatal("setup")
	}
	// The replay carries the original rows, whatever else the repeat request says.
	run, replay, err := r.repo.CommitSuggestionRun(ctx, domain.NewSuggestionRun{OperationID: "op", RequestUnitIDs: []int64{u1.unitID},
		Status: domain.SuggestionRunFailed, Generator: "other", Items: nil})
	if err != nil || !replay || run.ID != first.RunID || len(run.Items) != 1 || run.Generator != "fake:gen" {
		t.Fatalf("replay = %+v replay=%v err=%v", run, replay, err)
	}
	if runs() != 1 || items() != 1 {
		t.Errorf("a replay wrote rows: runs=%d items=%d", runs(), items())
	}
	// Same key, different units (or the same units in another order) is a conflict.
	for _, ids := range [][]int64{{u2.unitID}, {u1.unitID, u2.unitID}} {
		_, _, err = r.repo.CommitSuggestionRun(ctx, domain.NewSuggestionRun{OperationID: "op", RequestUnitIDs: ids, Status: domain.SuggestionRunCompleted})
		if !errors.Is(err, domain.ErrSuggestionKeyConflict) {
			t.Errorf("units %v under a used key = %v, want ErrSuggestionKeyConflict", ids, err)
		}
	}
	if runs() != 1 {
		t.Errorf("a conflict wrote a run: %d", runs())
	}
}

func TestCommitSuggestionRunStoresAFailedRunWithItsFailureCodeAndNoItems(t *testing.T) {
	r := newSuggRig(t)
	u := r.unit(t, "u")
	code := domain.SuggestionFailureTimeout
	run, replay, err := r.repo.CommitSuggestionRun(context.Background(), domain.NewSuggestionRun{OperationID: "bad", RequestUnitIDs: []int64{u.unitID},
		Status: domain.SuggestionRunFailed, FailureCode: &code, Generator: "fake:gen", ProviderCalled: true})
	if err != nil || replay {
		t.Fatal(replay, err)
	}
	if run.Status != domain.SuggestionRunFailed || run.FailureCode == nil || *run.FailureCode != domain.SuggestionFailureTimeout || len(run.Items) != 0 || run.ItemCount != 0 {
		t.Errorf("failed run = %+v", run)
	}
	got, err := r.repo.GetSuggestionRunByOperation(context.Background(), "bad")
	if err != nil || got.FailureCode == nil || *got.FailureCode != code || !got.ProviderCalled {
		t.Errorf("read back = %+v err %v", got, err)
	}
}

func TestCommitSuggestionRunRollsBackTheRunWhenAnItemCannotBeStored(t *testing.T) {
	r := newSuggRig(t)
	u := r.unit(t, "u")
	c := r.concept(t, "c")
	cid := c.ID
	_, _, err := r.repo.CommitSuggestionRun(context.Background(), domain.NewSuggestionRun{OperationID: "op", RequestUnitIDs: []int64{u.unitID},
		Status: domain.SuggestionRunCompleted, Generator: "g", Items: []domain.NewSuggestionItem{
			{UnitID: u.unitID, EntryID: u.entryID, SourceExtractionID: u.extractionID, Outcome: domain.SuggestionSuggested, SuggestedConceptID: &cid, Candidates: nil},
			{UnitID: u.unitID + 999, EntryID: u.entryID, SourceExtractionID: u.extractionID, Outcome: domain.SuggestionUncertain}, // no such unit
		}})
	if err == nil {
		t.Fatal("an item for a missing unit must fail the commit")
	}
	if n := r.count(t, `SELECT COUNT(*) FROM concept_suggestion_runs`) + r.count(t, `SELECT COUNT(*) FROM concept_suggestion_items`); n != 0 {
		t.Errorf("%d rows left after a failed commit; run and items are one transaction", n)
	}
	if _, err := r.repo.GetSuggestionRunByOperation(context.Background(), "op"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("the key must stay free after a failed commit, got %v", err)
	}
}

func TestGetSuggestionRunNotFoundAndLookupByIDOrOperationAgree(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	if _, err := r.repo.GetSuggestionRun(ctx, 1); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("by id = %v, want ErrNotFound", err)
	}
	if _, err := r.repo.GetSuggestionRunByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("by operation = %v, want ErrNotFound", err)
	}
	item := r.suggested(t, "op", r.unit(t, "u"), r.concept(t, "c"))
	byID, err1 := r.repo.GetSuggestionRun(ctx, item.RunID)
	byOp, err2 := r.repo.GetSuggestionRunByOperation(ctx, "op")
	if err1 != nil || err2 != nil || byID.ID != byOp.ID || len(byID.Items) != 1 || byID.Items[0].ID != item.ID {
		t.Errorf("lookups disagree: %+v %v / %+v %v", byID, err1, byOp, err2)
	}
}

func TestListSuggestionRunsIsNewestFirstLimitedAndCarriesCountsWithoutItems(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	if got, err := r.repo.ListSuggestionRuns(ctx, 10); err != nil || len(got) != 0 {
		t.Fatalf("empty list = %+v, %v", got, err)
	}
	c := r.concept(t, "c")
	r.suggested(t, "op-1", r.unit(t, "u1"), c)
	u2 := r.unit(t, "u2")
	r.suggested(t, "op-2", u2, c)
	u3 := r.unit(t, "u3")
	if _, _, err := r.repo.CommitSuggestionRun(ctx, domain.NewSuggestionRun{OperationID: "op-3", RequestUnitIDs: []int64{u3.unitID}, Status: domain.SuggestionRunCompleted, Generator: "g",
		Items: []domain.NewSuggestionItem{{UnitID: u3.unitID, EntryID: u3.entryID, SourceExtractionID: u3.extractionID, Outcome: domain.SuggestionUncertain, Reason: "?"}}}); err != nil {
		t.Fatal(err)
	}
	got, err := r.repo.ListSuggestionRuns(ctx, 2)
	if err != nil || len(got) != 2 {
		t.Fatalf("limit 2 = %d runs, err %v", len(got), err)
	}
	if got[0].OperationID != "op-3" || got[1].OperationID != "op-2" {
		t.Errorf("order = %s, %s; want newest first", got[0].OperationID, got[1].OperationID)
	}
	if got[0].ItemCount != 1 || got[0].SuggestedCount != 0 || got[1].ItemCount != 1 || got[1].SuggestedCount != 1 {
		t.Errorf("counts = %d/%d and %d/%d", got[0].ItemCount, got[0].SuggestedCount, got[1].ItemCount, got[1].SuggestedCount)
	}
	if got[0].Items != nil {
		t.Error("a list read carries counts, not items")
	}
}

// ---- ConfirmSuggestion ----

func TestConfirmSuggestionRecordsAHumanSameAndReceiptThenReplaysWithoutANewEvent(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u, c := r.unit(t, "u"), r.concept(t, "c")
	item := r.suggested(t, "op", u, c)
	got, link, replay, err := r.repo.ConfirmSuggestion(ctx, item.ID, c.ID)
	if err != nil || replay {
		t.Fatalf("confirm: replay=%v err=%v", replay, err)
	}
	if link.UnitID != u.unitID || link.ConceptID != c.ID || link.Relation != domain.RelationSame || link.Status != domain.LinkAccepted || link.DecisionSource != domain.SourceHuman {
		t.Errorf("link = %+v, want an accepted human SAME", link)
	}
	if !strings.Contains(link.Evidence, domain.ConceptSuggestionEvidenceReason) || !strings.Contains(link.Evidence, `"generator":"fake:gen"`) {
		t.Errorf("evidence = %s, want the suggestion reason and generator", link.Evidence)
	}
	if got.State != domain.SuggestionItemConfirmed || got.Confirmation == nil || got.Confirmation.LinkID != link.ID || !got.Confirmation.StillCurrent ||
		len(got.StaleReasons) != 0 || got.CurrentConceptID == nil || *got.CurrentConceptID != c.ID {
		t.Errorf("confirmed item = %+v / %+v", got, got.Confirmation)
	}
	m, err := r.concepts.GetCurrentMembership(ctx, u.unitID)
	if err != nil || m == nil || m.ConceptID != c.ID {
		t.Errorf("membership = %+v err %v, want the Concept", m, err)
	}

	again, link2, replay, err := r.repo.ConfirmSuggestion(ctx, item.ID, c.ID)
	if err != nil || !replay || link2.ID != link.ID || again.State != domain.SuggestionItemConfirmed {
		t.Fatalf("replay = %+v link %+v replay=%v err=%v", again, link2, replay, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM unit_concept_links WHERE unit_id = ?`, u.unitID); n != 1 {
		t.Errorf("links = %d after a replay, want 1", n)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM concept_suggestion_confirmations`); n != 1 {
		t.Errorf("confirmations = %d, want 1", n)
	}
}

func TestConfirmSuggestionRefusesWhatIsNotAConfirmableItem(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u, c, other := r.unit(t, "u"), r.concept(t, "c"), r.concept(t, "other")
	item := r.suggested(t, "op", u, c)
	if _, _, _, err := r.repo.ConfirmSuggestion(ctx, item.ID+99, c.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing item = %v, want ErrNotFound", err)
	}
	if _, _, _, err := r.repo.ConfirmSuggestion(ctx, item.ID, other.ID); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("another Concept = %v, want ErrValidation", err)
	}
	u2 := r.unit(t, "u2")
	run, _, err := r.repo.CommitSuggestionRun(ctx, domain.NewSuggestionRun{OperationID: "none", RequestUnitIDs: []int64{u2.unitID}, Status: domain.SuggestionRunCompleted, Generator: "g",
		Items: []domain.NewSuggestionItem{{UnitID: u2.unitID, EntryID: u2.entryID, SourceExtractionID: u2.extractionID, Outcome: domain.SuggestionNoSuitableCandidate, Reason: "none fits"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.repo.ConfirmSuggestion(ctx, run.Items[0].ID, c.ID); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("item without a suggestion = %v, want ErrValidation", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM unit_concept_links`) + r.count(t, `SELECT COUNT(*) FROM concept_suggestion_confirmations`); n != 0 {
		t.Errorf("%d rows written by refused confirmations", n)
	}
}

func TestConfirmSuggestionRefusesAnUncertainItemEvenIfItNamesAConcept(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u, c := r.unit(t, "u"), r.concept(t, "c")
	cid := c.ID
	uncertain := domain.NewSuggestionRun{OperationID: "bad", RequestUnitIDs: []int64{u.unitID}, Status: domain.SuggestionRunCompleted, Generator: "g",
		Items: []domain.NewSuggestionItem{{UnitID: u.unitID, EntryID: u.entryID, SourceExtractionID: u.extractionID,
			Candidates: []domain.SuggestionCandidate{{ConceptID: c.ID, Rank: 1, Source: "exact_signature", Signature: c.Signature, Target: c.Identity().Target}},
			Outcome:    domain.SuggestionUncertain, SuggestedConceptID: &cid, Reason: "?"}}}
	// The schema refuses to store it, and the run rolls back with the item.
	if _, _, err := r.repo.CommitSuggestionRun(ctx, uncertain); err == nil {
		t.Fatal("an uncertain item naming a concept was stored")
	}
	if n := r.count(t, `SELECT COUNT(*) FROM concept_suggestion_runs`) + r.count(t, `SELECT COUNT(*) FROM concept_suggestion_items`); n != 0 {
		t.Fatalf("%d rows kept by the refused run", n)
	}
	// A row that got past the schema (written with CHECK constraints off, as a
	// damaged or hand-edited database could hold) is still not confirmable.
	item := r.suggested(t, "op", u, c)
	func() {
		conn, err := r.db.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		// Even when a statement below fails, the connection goes back to the
		// pool (the only one: MaxOpenConns is 1) with its checks on again.
		defer func() {
			if _, err := conn.ExecContext(ctx, `PRAGMA ignore_check_constraints = OFF`); err != nil {
				t.Errorf("turning checks back on: %v", err)
			}
			conn.Close()
		}()
		for _, q := range []string{`PRAGMA ignore_check_constraints = ON`,
			`UPDATE concept_suggestion_items SET outcome = 'uncertain' WHERE id = ` + strconv.FormatInt(item.ID, 10)} {
			if _, err := conn.ExecContext(ctx, q); err != nil {
				t.Fatalf("%s: %v", q, err)
			}
		}
	}()
	var ignoring bool
	if err := r.db.QueryRow(`PRAGMA ignore_check_constraints`).Scan(&ignoring); err != nil || ignoring {
		t.Fatalf("pool connection ignores CHECK constraints = %v err %v, want false", ignoring, err)
	}
	var outcome string
	var stored sql.NullInt64
	if err := r.db.QueryRow(`SELECT outcome, suggested_concept_id FROM concept_suggestion_items WHERE id = ?`, item.ID).Scan(&outcome, &stored); err != nil ||
		outcome != "uncertain" || !stored.Valid || stored.Int64 != c.ID {
		t.Fatalf("planted row = %q %+v err %v", outcome, stored, err)
	}
	if _, _, _, err := r.repo.ConfirmSuggestion(ctx, item.ID, c.ID); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("uncertain item naming a concept = %v, want ErrValidation", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM unit_concept_links`) + r.count(t, `SELECT COUNT(*) FROM concept_suggestion_confirmations`); n != 0 {
		t.Errorf("%d rows written by the refused confirmation", n)
	}
	if m, err := r.concepts.GetCurrentMembership(ctx, u.unitID); err != nil || m != nil {
		t.Errorf("membership = %+v err %v, want none", m, err)
	}
}

func TestConfirmSuggestionIsRefusedAsStaleForEachChangeSinceGeneration(t *testing.T) {
	cases := []struct {
		name   string
		reason domain.SuggestionStaleReason
		break_ func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept)
	}{
		{"unit left the current extraction", domain.StaleUnitNotCurrentExtraction, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			r.extract(t, u.entryID, u.analysisID, "newer")
		}},
		{"unit got a SAME elsewhere", domain.StaleUnitHasCurrentSame, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			if _, err := r.concepts.LinkSame(context.Background(), u.unitID, r.concept(t, "elsewhere").ID, domain.SourceHuman, nil, ""); err != nil {
				t.Fatal(err)
			}
		}},
		{"unit judged INVALID", domain.StaleUnitInvalid, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			if _, err := r.concepts.MarkUnitInvalid(context.Background(), u.unitID, domain.SourceHuman, "", ""); err != nil {
				t.Fatal(err)
			}
		}},
		{"target retired", domain.StaleTargetRetired, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			if _, err := r.db.Exec(`UPDATE knowledge_concepts SET lifecycle_state = 'retired' WHERE id = ?`, c.ID); err != nil {
				t.Fatal(err)
			}
		}},
		{"target identity changed", domain.StaleTargetIdentityChanged, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			if _, err := r.db.Exec(`UPDATE knowledge_concepts SET signature = signature || '-changed' WHERE id = ?`, c.ID); err != nil {
				t.Fatal(err)
			}
		}},
		{"DISTINCT recorded for the pair", domain.StaleTargetDistinctRecorded, func(t *testing.T, r *suggRig, u suggUnit, c *domain.KnowledgeConcept) {
			if _, err := r.concepts.RecordDistinction(context.Background(), u.unitID, c.ID, domain.SourceHuman, ""); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := newSuggRig(t)
			ctx := context.Background()
			u, c := r.unit(t, "u"), r.concept(t, "c")
			item := r.suggested(t, "op", u, c)
			tc.break_(t, r, u, c)

			read, err := r.repo.GetSuggestionRun(ctx, item.RunID)
			if err != nil || read.Items[0].State != domain.SuggestionItemStale || !hasReason(read.Items[0].StaleReasons, tc.reason) {
				t.Fatalf("read state = %+v err %v, want stale with %s", read.Items[0], err, tc.reason)
			}
			linksBefore := r.count(t, `SELECT COUNT(*) FROM unit_concept_links`)
			_, _, _, err = r.repo.ConfirmSuggestion(ctx, item.ID, c.ID)
			var stale *domain.SuggestionStaleError
			if !errors.As(err, &stale) || !hasReason(stale.Reasons, tc.reason) || !errors.Is(err, domain.ErrConceptConflict) {
				t.Fatalf("confirm = %v, want a stale conflict naming %s", err, tc.reason)
			}
			if r.count(t, `SELECT COUNT(*) FROM unit_concept_links`) != linksBefore || r.count(t, `SELECT COUNT(*) FROM concept_suggestion_confirmations`) != 0 {
				t.Error("a refused confirmation must write nothing")
			}
		})
	}
}

func hasReason(rs []domain.SuggestionStaleReason, want domain.SuggestionStaleReason) bool {
	for _, r := range rs {
		if r == want {
			return true
		}
	}
	return false
}

func TestAConfirmedItemReportsALaterCorrectionAsNoLongerCurrent(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u, c, other := r.unit(t, "u"), r.concept(t, "c"), r.concept(t, "other")
	item := r.suggested(t, "op", u, c)
	if _, _, _, err := r.repo.ConfirmSuggestion(ctx, item.ID, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.concepts.ReassignSame(ctx, u.unitID, other.ID, domain.SourceHuman, ""); err != nil {
		t.Fatal(err)
	}
	run, err := r.repo.GetSuggestionRun(ctx, item.RunID)
	if err != nil {
		t.Fatal(err)
	}
	got := run.Items[0]
	if got.State != domain.SuggestionItemConfirmed || got.Confirmation == nil || got.Confirmation.StillCurrent {
		t.Errorf("after a correction: state %s confirmation %+v, want confirmed but not still current", got.State, got.Confirmation)
	}
	if got.CurrentConceptID == nil || *got.CurrentConceptID != other.ID || !hasReason(got.StaleReasons, domain.StaleUnitHasCurrentSame) {
		t.Errorf("current concept = %v reasons %v, want the correcting Concept and unit_has_current_same", got.CurrentConceptID, got.StaleReasons)
	}
}

func TestAnItemWithoutASuggestionIsNeverStale(t *testing.T) {
	r := newSuggRig(t)
	ctx := context.Background()
	u := r.unit(t, "u")
	run, _, err := r.repo.CommitSuggestionRun(ctx, domain.NewSuggestionRun{OperationID: "u", RequestUnitIDs: []int64{u.unitID}, Status: domain.SuggestionRunCompleted, Generator: "g",
		Items: []domain.NewSuggestionItem{{UnitID: u.unitID, EntryID: u.entryID, SourceExtractionID: u.extractionID, Outcome: domain.SuggestionUncertain, Reason: "?"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.concepts.MarkUnitInvalid(ctx, u.unitID, domain.SourceHuman, "", ""); err != nil {
		t.Fatal(err)
	}
	got, err := r.repo.GetSuggestionRun(ctx, run.ID)
	if err != nil || got.Items[0].State != domain.SuggestionItemNoSuggestion {
		t.Errorf("state = %+v err %v, want no_suggestion regardless of later unit changes", got.Items[0].State, err)
	}
}
