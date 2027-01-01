// The deferred sections' stylesheets stay in the entry stylesheet, in the order
// they always had (first in it), so a section's file arriving later never
// reorders the cascade (WorkbenchBuild.test.ts).
import "./components/AccentBar.css";
import "./pages/Dictation.css";
import "./components/WordLookup.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { HOME_SECTIONS, LearningHome, type HomeSection, type HomeTarget } from "./pages/LearningHome";
import { deferredSection, prefetchWhenIdle } from "./deferredSection";
import type { NotebookMode } from "./pages/MistakeNotebook";
import type { ReviewResume } from "./pages/ReviewQueue";
// Small, and shown in the same render as the click that opens them (the AI
// suggestions tab, the inspector): kept in the entry script.
import { ConceptSuggestions } from "./pages/ConceptSuggestions";
import { AnnotationInspector } from "./pages/AnnotationInspector";
import type { SourceOpen } from "./types/notebook";
import { recordHeadingId, unitFocusId, type UnitTarget } from "./navigation";
import { LanguageSelect, LocaleProvider, useI18n } from "./i18n";
import { ExplanationLanguageProvider, ExplanationLanguageSelect } from "./explanationLanguage";
import { ThemeSelect } from "./theme";
import { SectionShownContext } from "./speech/frenchVoice";
import { groupOf, isKeptView, ORIGIN_TRAIL, trailVars, VIEW_COPY, type KeptView, type Origin, type View } from "./workbenchViews";
import { SettingsToggle, useFocusRescue, useSettingsDisclosure, useWorkspaceShell, WorkspaceBrand, WorkspaceNav, WorkspaceSettings } from "./workspace";
import { isPortalPreview, PortalPreview } from "./portal";
import { addressFor, announceSectionAddress, DEFAULT_VIEW, NO_LIBRARY_SEARCH, parseAddress, sameLibrarySearch, sectionHash, type Address, type LibraryAddress } from "./sectionAddress";
import { useNewerVersion } from "./freshness";
import { PageNotice } from "./pageNotice";
import { useAccess } from "./signedOut";
import { ContinueLearning, type ContinueItem } from "./pages/ContinueLearning";
import { StarterCourse } from "./pages/StarterCourse";

// Optional sections load on first use (their own files), so the first visit
// downloads and runs less: the Mock Exam and the Experiment Dashboard. (The
// Annotation Inspector stays in the main file: a unit inspection opened from a
// record uses part of it.)
const MockExam = deferredSection(() => import("./pages/MockExam").then((m) => m.MockExam));
const ExperimentDashboard = deferredSection(() => import("./pages/ExperimentDashboard").then((m) => m.ExperimentDashboard));

// The larger sections a first open does not show (the learning home is the
// default) are their own files too, so a phone on mobile data downloads, parses
// and runs less before the first screen. Unlike the two above, they are
// prefetched once the page has loaded and the browser is idle (see the effect
// in App), so opening one later is as immediate as before; only a section
// opened before its file has arrived shows LazySection's loading line. Their
// styles stay in the one entry stylesheet (WorkbenchBuild.test.ts).
const RecordsBrowser = deferredSection(() => import("./pages/RecordsBrowser").then((m) => m.RecordsBrowser));
const KnowledgeLibrary = deferredSection(() => import("./pages/KnowledgeLibrary").then((m) => m.KnowledgeLibrary));
const Listening = deferredSection(() => import("./pages/Listening").then((m) => m.Listening));
const Reading = deferredSection(() => import("./pages/Reading").then((m) => m.Reading));
const Writing = deferredSection(() => import("./pages/Writing").then((m) => m.Writing));
const Speaking = deferredSection(() => import("./pages/Speaking").then((m) => m.Speaking));
const MistakeNotebook = deferredSection(() => import("./pages/MistakeNotebook").then((m) => m.MistakeNotebook));
const ReviewQueue = deferredSection(() => import("./pages/ReviewQueue").then((m) => m.ReviewQueue));
const UnitInspection = deferredSection(() => import("./pages/UnitInspection").then((m) => m.UnitInspection));
const ReviewToday = deferredSection(() => import("./pages/ReviewToday").then((m) => m.ReviewToday));
const PREFETCHED_SECTIONS = [
  RecordsBrowser, KnowledgeLibrary, Listening, Reading, Writing, Speaking, MistakeNotebook,
  ReviewQueue, UnitInspection, ReviewToday,
].map((section) => section.preload);

// The learning home lists the seven sections, then the Mock Exam.
const HOME_WITH_EXAM: { target: HomeTarget | "exam"; title: HomeSection["title"]; body: HomeSection["body"]; action: HomeSection["action"] }[] = [
  ...HOME_SECTIONS,
  { target: "exam", title: "home.exam.title", body: "home.exam.body", action: "home.exam.action" },
];

// App keeps the internal workbench views behind a local tab switch. Learning
// Records writes only through explicit capture import, analysis, feedback, and
// extraction requests; the Knowledge Library, Inspector and Experiment Dashboard
// are read-only, except that a unit inspection opened from a record can send
// explicit corrections of an already reviewed current unit;
// Concept Review records annotation decisions. Its "AI suggestions" mode
// (FLH-097) lists stored advisory suggestions; generating them is an explicit
// request and only an explicit per-item confirmation records a human SAME.
//
// The general Concept Review queue is re-read from the backend whenever it is
// shown, but resumes at the unit (and catalog search) where the reviewer left it.
//
// A record's extracted unit can be opened in Concept Review or a focused
// inspection. Learning Records stays mounted (hidden) meanwhile, so returning
// restores the record, its viewed extraction, filters, drafts, and position.
//
// The daily journey also crosses views (Daily workflow v1.0 RC): a decided unit
// opens its Concept in the Knowledge Library; a Concept's source opens its
// record; an AI suggestion opens its unit's record or the Concept the unit is
// filed under. Every such link only opens a read view. The view that was left
// stays mounted, and a "Back to …" banner returns to it.
export default function App() {
  // The local entry preview (`/?portal`, portal.tsx) replaces the workbench on
  // that address only; opening the workspace from it loads `/#/home`.
  if (isPortalPreview()) {
    return (
      <LocaleProvider>
        <PortalPreview />
      </LocaleProvider>
    );
  }
  // The provider sits above every view, so switching the language re-renders text in
  // place and never remounts a view or discards its state.
  return (
    <LocaleProvider>
      <ExplanationLanguageProvider>
        <Workbench />
      </ExplanationLanguageProvider>
    </LocaleProvider>
  );
}

function Workbench() {
  const { t } = useI18n();
  useWorkspaceShell();
  useFocusRescue();
  const newer = useNewerVersion();
  const access = useAccess();
  const settings = useSettingsDisclosure();
  // The section comes from the address (sectionAddress.ts), so a reload
  // reopens it; an empty or unknown fragment opens the default section.
  const [initialAddress] = useState<Address>(() => {
    const a = parseAddress(window.location.hash);
    return a === "unknown" ? { view: DEFAULT_VIEW } : a;
  });
  const initialView = initialAddress.view;
  const [view, setView] = useState<View>(initialView);
  // The library's keyword search as the address shows it, and a search the
  // address asked the library to show (at start, or after Back/Forward or an
  // edited address); the nonce makes a repeated request apply again.
  const [librarySearch, setLibrarySearch] = useState<LibraryAddress>(() => initialAddress.library ?? NO_LIBRARY_SEARCH);
  const [librarySearchRequest, setLibrarySearchRequest] = useState<(LibraryAddress & { nonce: number }) | null>(() =>
    initialAddress.library && !sameLibrarySearch(initialAddress.library, NO_LIBRARY_SEARCH) ? { ...initialAddress.library, nonce: 0 } : null,
  );
  const keepLibrarySearch = useCallback((next: LibraryAddress) => setLibrarySearch((prev) => (sameLibrarySearch(prev, next) ? prev : next)), []);
  // Views kept mounted once opened (KEPT_VIEWS): Learning Records keeps its
  // record, filters and drafts; the library its query and open Concept;
  // Listening and Reading a lesson's typed answers and reveal (Reading's typed
  // answers are also kept on this device, keptText.ts; an open lesson or task
  // is a history entry, sectionAddress.ts);
  // Writing an unsaved revision and an open mistake form; Speaking its takes'
  // audio (memory only); the Mistake Notebook its filter and retry session;
  // Mock Exam a running exam's choices and countdown.
  const [mounted, setMounted] = useState<ReadonlySet<KeptView>>(() => new Set(isKeptView(initialView) ? [initialView] : []));
  const keep = (v: View) => {
    if (isKeptView(v)) setMounted((prev) => (prev.has(v) ? prev : new Set(prev).add(v)));
  };
  // Requests to open the exact source item of a notebook record in its skill view.
  const [listeningOpen, setListeningOpen] = useState<{ materialId: number; nonce: number; target?: { exerciseId: number; item: number; version: number } } | null>(null);
  const [readingOpen, setReadingOpen] = useState<{ lessonId: number; nonce: number; target?: { exerciseId: number; item: number; version: number } } | null>(null);
  // The learning home opens the notebook directly at Grammar or Vocabulary.
  // Every other way in (the navigation, the home card "Open the Mistake
  // Notebook", Review Today's links) opens it at Mistakes (fromNav), except
  // during a retry session or a practice, which it keeps.
  const [notebookMode, setNotebookMode] = useState<{ mode: NotebookMode; nonce: number; fromNav?: boolean } | null>(null);
  const [writingOpen, setWritingOpen] = useState<{ taskId: number; draftVersion?: number; nonce: number } | null>(null);
  const [speakingOpen, setSpeakingOpen] = useState<{ exerciseId: number; takeId?: number; transcriptVersion?: number; nonce: number } | null>(null);
  // The unit opened from a record, or null for the ordinary tab views.
  const [focus, setFocus] = useState<UnitTarget | null>(null);
  // Bumped on return so the record re-reads what may have changed elsewhere.
  const [returnEpoch, setReturnEpoch] = useState(0);
  const [returnFocus, setReturnFocus] = useState<UnitTarget | null>(null);
  // Where the general Concept Review queue was left (unit, position, search text).
  // The queue unmounts when another view is shown; this restores its place.
  const [reviewResume, setReviewResume] = useState<ReviewResume | null>(null);
  const keepReviewResume = useCallback((next: ReviewResume) => setReviewResume(next), []);
  // The general Concept Review shows either the unit queue or AI suggestions.
  const [reviewMode, setReviewMode] = useState<"queue" | "suggestions">("queue");
  // AI suggestions stay mounted once opened, so an open run survives a visit to
  // a record or a Concept; returning re-reads it (refreshEpoch).
  const [suggestionsMounted, setSuggestionsMounted] = useState(false);
  const [suggestionsEpoch, setSuggestionsEpoch] = useState(0);
  // Cross-view open requests; the nonce makes a repeated request open again.
  const nonce = useRef(0);
  const [libraryOpen, setLibraryOpen] = useState<{ conceptId: number; nonce: number } | null>(null);
  const [recordOpen, setRecordOpen] = useState<{ entryId: number; nonce: number } | null>(null);
  // The view a cross-view link left, shown as a "Back to …" banner on view `on`.
  const [origin, setOrigin] = useState<{ from: Origin; on: View } | null>(null);
  // A unit opened from a record may be historical, so the inspector's general
  // description ("current-extraction units") would not fit it.
  const copy =
    view === "inspector" && focus
      ? { title: t("app.unitInspection.title"), subtitle: t("app.unitInspection.subtitle") }
      : { title: t(VIEW_COPY[view].title), subtitle: t(VIEW_COPY[view].subtitle) };

  // The page title names the section, so history entries and bookmarks are
  // readable.
  useEffect(() => {
    document.title = t("app.documentTitleSection", { section: t(VIEW_COPY[view].tab) });
  }, [t, view]);

  // The deferred sections' files, fetched after the first screen (see above).
  useEffect(() => prefetchWhenIdle(PREFETCHED_SECTIONS), []);

  const show = (next: View) => {
    setFocus(null);
    setOrigin(null);
    setView(next);
    keep(next);
  };

  const suggestionsVisible = view === "review" && !focus && reviewMode === "suggestions";
  useEffect(() => {
    if (suggestionsVisible) setSuggestionsMounted(true);
  }, [suggestionsVisible]);
  // Each time the suggestions become visible again, they re-read current state.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (suggestionsVisible && !wasVisible.current && suggestionsMounted) setSuggestionsEpoch((n) => n + 1);
    wasVisible.current = suggestionsVisible;
  }, [suggestionsVisible, suggestionsMounted]);

  // openConcept shows one Concept in the Knowledge Library.
  // The control a cross-view link was followed from (it has an id), so a return
  // by the "Back to …" banner or the browser's Back gives it focus again. A
  // record's unit has its own return focus (returnFocus).
  const leftFrom = useRef<{ view: View; id: string } | null>(null);
  const [returnedTo, setReturnedTo] = useState(0);
  const rememberLeaving = (from: Origin) => {
    const el = document.activeElement;
    leftFrom.current = from.kind !== "record" && el instanceof HTMLElement && el.id ? { view: ORIGIN_TRAIL[from.kind].view, id: el.id } : null;
  };
  const openConcept = (conceptId: number, from: Origin) => {
    rememberLeaving(from);
    setFocus(null);
    keep("library");
    setLibraryOpen({ conceptId, nonce: ++nonce.current });
    setOrigin({ from, on: "library" });
    setView("library");
  };
  // openRecord shows one record in Learning Records; its list keeps its filters.
  const openRecord = (entryId: number, from: Origin) => {
    setFocus(null);
    keep("records");
    setRecordOpen({ entryId, nonce: ++nonce.current });
    rememberLeaving(from);
    setOrigin({ from, on: "records" });
    setView("records");
    setReturnEpoch((n) => n + 1);
  };
  // openSource shows the exact item a notebook record was saved from.
  const openSource = (open: SourceOpen, from: Origin) => {
    setFocus(null);
    const n = ++nonce.current;
    if (open.skill === "listening") {
      setListeningOpen({ materialId: open.materialId, nonce: n, target: { exerciseId: open.exerciseId, item: open.item, version: open.version } });
    } else if (open.skill === "reading") {
      setReadingOpen({ lessonId: open.lessonId, nonce: n, target: { exerciseId: open.exerciseId, item: open.item, version: open.version } });
    } else if (open.skill === "writing") {
      setWritingOpen({ taskId: open.taskId, draftVersion: open.draftVersion, nonce: n });
    } else {
      setSpeakingOpen({ exerciseId: open.exerciseId, takeId: open.takeId, transcriptVersion: open.transcriptVersion, nonce: n });
    }
    keep(open.skill);
    rememberLeaving(from);
    setOrigin({ from, on: open.skill });
    setView(open.skill);
  };
  const showFromNav = (next: View) => {
    if (next === "notebook") setNotebookMode({ mode: "mistakes", nonce: ++nonce.current, fromNav: true });
    show(next);
  };
  const openHome = (target: HomeTarget | "exam") => {
    if (target === "grammar" || target === "vocabulary") {
      setNotebookMode({ mode: target, nonce: ++nonce.current });
      show("notebook");
    } else {
      showFromNav(target);
    }
  };
  // continueWith opens the item "Continue where you left off" names, in its
  // section, as that section's own list would.
  const continueWith = (item: ContinueItem) => {
    const n = ++nonce.current;
    if (item.skill === "listening") setListeningOpen({ materialId: item.id, nonce: n });
    else if (item.skill === "reading") setReadingOpen({ lessonId: item.id, nonce: n });
    else if (item.skill === "writing") setWritingOpen({ taskId: item.id, nonce: n });
    else setSpeakingOpen({ exerciseId: item.id, nonce: n });
    show(item.skill);
  };
  // goBack returns to the view a cross-view link left (ORIGIN_TRAIL), which
  // stayed mounted; a record also re-reads and gets keyboard focus back.
  const goBack = (from: Origin) => {
    setOrigin(null);
    setFocus(null);
    if (from.kind === "record") {
      setReturnFocus(from.target);
      setReturnEpoch((n) => n + 1);
    }
    if (from.kind === "suggestions") setReviewMode("suggestions");
    setView(ORIGIN_TRAIL[from.kind].view);
    setReturnedTo((n) => n + 1);
  };
  const openUnit = (target: UnitTarget) => {
    setFocus(target);
    setView(target.kind === "review" ? "review" : "inspector");
  };
  const backToRecord = () => {
    setOrigin(null);
    setReturnFocus(focus);
    setFocus(null);
    setView("records");
    setReturnEpoch((n) => n + 1);
  };

  // The address follows the section (sectionAddress.ts). Another section adds a
  // history entry; a new library search replaces the current one; an unknown
  // fragment at start is corrected in place; an empty fragment already names the
  // default section and stays empty.
  const address = addressFor(view, librarySearch);
  const addressedView = useRef<View | null>(null);
  useEffect(() => {
    const previous = addressedView.current;
    addressedView.current = view;
    const shown = parseAddress(window.location.hash);
    if (shown !== "unknown" && shown.view === view && (view !== "library" || sameLibrarySearch(shown.library, librarySearch))) return;
    if (previous === null || previous === view) window.history.replaceState(window.history.state, "", address);
    else {
      window.history.pushState(null, "", address);
      announceSectionAddress();
    }
  }, [address, view, librarySearch]);
  // Back and Forward reopen the section in the address. Returning to the view a
  // cross-view link or a unit opened from a record left behaves like that
  // view's own "Back" control (the record re-reads and gets focus back).
  useEffect(() => {
    const onPop = () => {
      const parsed = parseAddress(window.location.hash);
      const next = parsed === "unknown" ? DEFAULT_VIEW : parsed.view;
      if (parsed === "unknown") window.history.replaceState(window.history.state, "", sectionHash(next));
      if (parsed !== "unknown" && parsed.library && !sameLibrarySearch(parsed.library, librarySearch)) {
        setLibrarySearch(parsed.library);
        setLibrarySearchRequest({ ...parsed.library, nonce: ++nonce.current });
      }
      if (next === view) return;
      if (origin && origin.on === view && ORIGIN_TRAIL[origin.from.kind].view === next) goBack(origin.from);
      else if (focus && next === "records") backToRecord();
      else {
        show(next);
        setTitleFocus((n) => n + 1);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  });

  // After Back or Forward to another section, keyboard focus goes to the
  // section's title, so the next Tab starts from the top of what is shown.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [titleFocus, setTitleFocus] = useState(0);
  useEffect(() => {
    if (titleFocus > 0) titleRef.current?.focus();
  }, [titleFocus]);

  // Each kept section keeps its own scroll position: leaving one and coming back
  // shows the same rows (the window scroll is shared by every section). A section
  // that is not kept re-reads its state and starts at the top. Restored before any
  // view moves focus, so a focused control still scrolls itself into view.
  const scrollByView = useRef<Partial<Record<View, number>>>({});
  const scrolledView = useRef<View>(view);
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        scrollByView.current[scrolledView.current] = window.scrollY;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  useLayoutEffect(() => {
    if (scrolledView.current === view) return;
    scrolledView.current = view;
    (document.scrollingElement ?? document.documentElement).scrollTop = isKeptView(view) ? (scrollByView.current[view] ?? 0) : 0;
  }, [view]);

  // Escape closes the innermost open disclosure around keyboard focus (an
  // expanded toggle such as "Show the original question", or an open <details>)
  // and leaves focus on its toggle. Text fields keep Escape for themselves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || active.closest("input, textarea, select, [contenteditable]")) return;
      const toggle = active.matches('[aria-expanded="true"]')
        ? active
        : active.closest(".source-disclosure")?.querySelector<HTMLElement>('[aria-expanded="true"]');
      if (toggle) {
        e.preventDefault();
        toggle.click();
        toggle.focus();
        return;
      }
      const details = active.closest("details[open]");
      if (details instanceof HTMLDetailsElement) {
        e.preventDefault();
        details.open = false;
        details.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // After a return to the view a cross-view link was followed from: focus goes
  // back to that control when it is still shown, otherwise to the section title.
  useEffect(() => {
    const left = leftFrom.current;
    if (returnedTo === 0 || !left || left.view !== view) return;
    leftFrom.current = null;
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(left.id);
      if (el && el.checkVisibility?.() !== false && !el.closest("[hidden]")) el.focus();
      else titleRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [returnedTo, view]);

  // Put keyboard focus back on the unit the reader left from, or the record.
  useEffect(() => {
    if (view !== "records" || !returnFocus) return;
    const target =
      document.getElementById(unitFocusId(returnFocus.unitId)) ??
      document.getElementById(recordHeadingId(returnFocus.entryId));
    target?.focus();
    setReturnFocus(null);
  }, [view, returnFocus]);

  return (
    <div className="app ws-app">
      {/* First stop for the keyboard: past the sections and settings to the section's
          title. A button, not a #link: the address fragment names the section. */}
      <button type="button" className="ws-skip" onClick={() => titleRef.current?.focus()}>
        {t("ws.skip")}
      </button>
      <div className="ws-sidebar">
        {/* The interface language stays in view at the top; the other display
            settings follow the sections. On a phone they open from one button
            in the top row (OBA-003, workspace.css). */}
        <div className="ws-top">
          <WorkspaceBrand />
          <LanguageSelect />
          <SettingsToggle disclosure={settings} />
        </div>
        <WorkspaceNav view={view} onShow={showFromNav} />
        <WorkspaceSettings disclosure={settings}>
          <ExplanationLanguageSelect />
          <ThemeSelect />
        </WorkspaceSettings>
      </div>
      {/* A page that never signed in: every view's read failure is the same 401,
          so the one PageNotice stands in for them (workspace.css). */}
      <div className="ws-main" data-never-signed-in={access === "never-signed-in" ? "" : undefined}>
        <header className="app-header">
          <div>
            <p className="ws-kicker">{t(groupOf(view).label)}</p>
            <h1 ref={titleRef} tabIndex={-1}>
              {copy.title}
            </h1>
            <p className="subtitle">{copy.subtitle}</p>
          </div>
        </header>
        {/* One notice at a time, kept in view at the top (OBA-001, OBA-004). */}
        <div className="page-notice">
          <PageNotice newer={newer} view={view} />
        </div>
        {origin && origin.on === view && !focus ? <BackBanner origin={origin.from} onBack={() => goBack(origin.from)} /> : null}
        <Kept view="records" shown={view} mounted={mounted}>
          <RecordsBrowser
            returnEpoch={returnEpoch}
            onNavigateToUnit={openUnit}
            onOpenConcept={(conceptId, from) => openConcept(conceptId, { kind: "record", target: from })}
            onOpenSource={(open) => openSource(open, { kind: "records" })}
            openRequest={recordOpen}
          />
        </Kept>
        <Kept view="library" shown={view} mounted={mounted}>
          <KnowledgeLibrary
            openRequest={libraryOpen}
            onOpenRecord={(entryId) => openRecord(entryId, { kind: "library" })}
            searchRequest={librarySearchRequest}
            onSearchChange={keepLibrarySearch}
            onOpenSavedWords={() => openHome("vocabulary")}
          />
        </Kept>
        <Kept view="listening" shown={view} mounted={mounted}>
          <Listening shown={view === "listening"} onOpenRecord={(entryId) => openRecord(entryId, { kind: "listening" })} openRequest={listeningOpen} />
        </Kept>
        <Kept view="reading" shown={view} mounted={mounted}>
          <Reading onOpenRecord={(entryId) => openRecord(entryId, { kind: "reading" })} openRequest={readingOpen} onOpenStarter={continueWith} />
        </Kept>
        <Kept view="writing" shown={view} mounted={mounted}>
          <Writing onOpenRecord={(entryId) => openRecord(entryId, { kind: "writing" })} openRequest={writingOpen} />
        </Kept>
        <Kept view="speaking" shown={view} mounted={mounted}>
          <Speaking onOpenRecord={(entryId) => openRecord(entryId, { kind: "speaking" })} openRequest={speakingOpen} />
        </Kept>
        {view === "today" ? (
          <ReviewToday
            onOpenSpeaking={(exerciseId, takeId) => {
              setFocus(null);
              setSpeakingOpen({ exerciseId, takeId, nonce: ++nonce.current });
              keep("speaking");
              setOrigin({ from: { kind: "today" }, on: "speaking" });
              setView("speaking");
            }}
            onOpenSource={(open) => openSource(open, { kind: "today" })}
            onShow={showFromNav}
            onOpenVocabulary={() => openHome("vocabulary")}
          />
        ) : null}
        {view === "home" ? <LearningHome<HomeTarget | "exam"> sections={HOME_WITH_EXAM} onOpen={openHome} lead={
              <>
                <StarterCourse onOpen={continueWith} />
                <ContinueLearning onContinue={continueWith} />
              </>
            } /> : null}
        <Kept view="exam" shown={view} mounted={mounted}>
          <MockExam onOpenRecord={(entryId) => openRecord(entryId, { kind: "exam" })} />
        </Kept>
        <Kept view="notebook" shown={view} mounted={mounted}>
          <MistakeNotebook
            onOpenSource={(open) => openSource(open, { kind: "notebook" })}
            onOpenRecord={(entryId) => openRecord(entryId, { kind: "notebook" })}
            onOpenConcept={(conceptId) => openConcept(conceptId, { kind: "notebook" })}
            onOpenToday={() => show("today")}
            modeRequest={notebookMode}
          />
        </Kept>
        {/* Concept Review's one main landmark: the mode switch, the queue and the kept-mounted AI suggestions
            (hidden with the rest of the view when another view is shown). */}
        {view === "review" || suggestionsMounted ? (
          <main className="concept-review" hidden={view !== "review"}>
            {view === "review" ? (
              focus ? (
                <ReviewQueue
                  key={`review-${focus.entryId}-${focus.unitId}`}
                  focus={focus}
                  onBack={backToRecord}
                  onInspect={(unitId) => openUnit({ ...focus, kind: "inspect", unitId })}
                />
              ) : (
                <>
                  <div className="view-tabs review-modes" role="group" aria-label={t("review.mode.label")}>
                    <button type="button" aria-pressed={reviewMode === "queue"} onClick={() => setReviewMode("queue")}>
                      {t("review.mode.queue")}
                    </button>
                    <button type="button" aria-pressed={reviewMode === "suggestions"} onClick={() => setReviewMode("suggestions")}>
                      {t("review.mode.suggestions")}
                    </button>
                  </div>
                  {reviewMode === "queue" ? <ReviewQueue resume={reviewResume} onResumeChange={keepReviewResume} /> : null}
                </>
              )
            ) : null}
            {/* After the review-mode tabs; kept mounted once opened (see suggestionsMounted). */}
            {suggestionsMounted ? (
              <div hidden={!suggestionsVisible}>
                <ConceptSuggestions
                  refreshEpoch={suggestionsEpoch}
                  onOpenRecord={(entryId) => openRecord(entryId, { kind: "suggestions" })}
                  onOpenConcept={(conceptId) => openConcept(conceptId, { kind: "suggestions" })}
                />
              </div>
            ) : null}
          </main>
        ) : null}
        {view === "inspector" ? (
          focus ? (
            <UnitInspection
              key={`inspect-${focus.entryId}-${focus.unitId}`}
              focus={focus}
              onBack={backToRecord}
              onReview={() => openUnit({ ...focus, kind: "review" })}
              onOpenConcept={(conceptId) => openConcept(conceptId, { kind: "record", target: focus })}
            />
          ) : (
            <AnnotationInspector />
          )
        ) : view === "experiments" ? (
          <ExperimentDashboard />
        ) : null}
      </div>
    </div>
  );
}

// Kept renders a KEPT_VIEWS view once it has been opened and hides it while
// another view is shown, so its state survives the visit.
function Kept({ view, shown, mounted, children }: { view: KeptView; shown: View; mounted: ReadonlySet<KeptView>; children: ReactNode }) {
  // A kept section that is hidden says so, so that what only the shown page
  // should hold (the once-per-page no-voice explanation, playback) is not held by it.
  return mounted.has(view) ? (
    <div hidden={shown !== view}>
      <SectionShownContext.Provider value={shown === view}>{children}</SectionShownContext.Provider>
    </div>
  ) : null;
}

// BackBanner returns to the view a cross-view link was followed from. That view
// stayed mounted, so it shows its state as it was left.
function BackBanner({ origin, onBack }: { origin: Origin; onBack: () => void }) {
  const { t } = useI18n();
  const trail = ORIGIN_TRAIL[origin.kind];
  const vars = trailVars(origin);
  return (
    <div className="banner info trail" role="navigation" aria-label={t("trail.label")}>
      {t(trail.from, vars)}{" "}
      <button type="button" className="ghost" onClick={onBack}>
        {t(trail.back, vars)}
      </button>
    </div>
  );
}
