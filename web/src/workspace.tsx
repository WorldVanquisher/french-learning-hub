import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useI18n } from "./i18n";
import { VIEW_COPY, VIEW_GROUPS, type View } from "./workbenchViews";
// The workspace styles travel with the workbench module, so the public demo
// build (which replaces ./App, and with it this file, by an empty module) carries
// none of them. Every rule is scoped to :root[data-shell="workspace"] anyway.
// workspace-tokens.css is the shared look (tokens, type, the shell layout, shared
// component colours); workspace.css the workbench-only rules, after it (RST-004).
import "./workspace-tokens.css";
import "./workspace.css";
// The opt-in Endfield theme (theme.tsx sets data-theme only in the workbench)
// travels with the workbench too, so the public demo build does not ship it
// (RST-003; DemoBuild.test.ts). Every rule is scoped to :root[data-theme="endfield"].
// It must still come after styles.css, as it did when main.tsx imported both:
// some of its rules tie with styles.css rules and win only by coming later. So
// styles.css is imported here first (main.tsx imports it too, for the demo; a
// stylesheet is placed where it is first imported), and the workbench keeps its
// cascade: the workspace look, styles.css, then the theme (RST-004 check).
import "./styles.css";
import "./theme-endfield.css";

// The private workspace shell (workspace.css): a sidebar of grouped sections on
// wide screens and a single scrolling row of sections on narrow ones, beside or
// above the section's own content. It is layout only: the sections, their
// order, their buttons (aria-pressed), the address and history (sectionAddress)
// and every view's behaviour are unchanged.
//
// Only the private workbench sets `data-shell="workspace"` on <html>, so every
// workspace.css rule (all scoped to it) never reaches the public demo, which
// renders PublicDemoApp and never this file.

export const WORKSPACE_SHELL = "workspace";

// Set before the first paint, and removed when the workbench unmounts (tests,
// or another app on the page).
export function useWorkspaceShell() {
  useLayoutEffect(() => {
    document.documentElement.dataset.shell = WORKSPACE_SHELL;
    return () => {
      delete document.documentElement.dataset.shell;
    };
  }, []);
}

export function WorkspaceNav({ view, onShow }: { view: View; onShow: (v: View) => void }) {
  const { t } = useI18n();
  const nav = useRef<HTMLElement>(null);
  // On a narrow screen the sections scroll sideways in one row: keep the current
  // one in that row's view. Only the row scrolls, never the page.
  useEffect(() => {
    const row = nav.current;
    const current = row?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!row || !current || row.scrollWidth <= row.clientWidth) return;
    const left = current.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + current.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = Math.max(0, left - (row.clientWidth - current.offsetWidth) / 2);
    }
  }, [view]);
  return (
    <nav ref={nav} className="view-tabs ws-nav" aria-label={t("nav.label")}>
      {VIEW_GROUPS.map((g) => (
        <div key={g.key} className="ws-nav-group" role="group" aria-labelledby={`ws-nav-group-${g.key}`}>
          <p className="ws-nav-group-label" id={`ws-nav-group-${g.key}`}>
            {t(g.label)}
          </p>
          {g.views.map((v) => (
            <button key={v} type="button" aria-pressed={view === v} data-view={v} onClick={() => onShow(v)}>
              {t(VIEW_COPY[v].tab)}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

// The brand line at the top of the sidebar: the app name (not translated) and
// what this is.
export function WorkspaceBrand() {
  const { t } = useI18n();
  return (
    <div className="ws-brand">
      <span className="ws-brand-mark" aria-hidden="true">
        FLH
      </span>
      <span className="ws-brand-text">
        <strong>French Learning Hub</strong>
        <small>{t("ws.brand.private")}</small>
      </span>
    </div>
  );
}

// The display settings (explanation language, theme) and, on a phone, the one
// button in the top row that shows them (OBA-003): a gear icon, named by its
// aria-label, so the brand, the language and it fit in one row (LF-001). The button is always in the
// page, a real button with aria-expanded; workspace.css shows it, and hides the
// closed group, only at 640 px and below, so wide screens keep the settings in
// view as before. The selectors themselves are unchanged and store each choice.
export interface SettingsDisclosure {
  id: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggleRef: RefObject<HTMLButtonElement>;
}

export function useSettingsDisclosure(): SettingsDisclosure {
  const id = `ws-settings-${useId().replace(/:/g, "")}`;
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  return { id, open, setOpen, toggleRef };
}

export function SettingsToggle({ disclosure }: { disclosure: SettingsDisclosure }) {
  const { t } = useI18n();
  const { id, open, setOpen, toggleRef } = disclosure;
  return (
    <button
      ref={toggleRef}
      type="button"
      className="ghost ws-settings-toggle"
      aria-expanded={open}
      aria-controls={id}
      aria-label={t("ws.settings")}
      title={t("ws.settings.toggle")}
      onClick={() => setOpen(!open)}
    >
      <GearIcon />
    </button>
  );
}

// The Settings button's icon (LF-001): a gear, drawn in the text colour. The
// button's name comes from its aria-label; the icon is not read.
function GearIcon() {
  return (
    <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}

export function WorkspaceSettings({ children, disclosure }: { children: ReactNode; disclosure?: SettingsDisclosure }) {
  const { t } = useI18n();
  // Escape inside the open group closes it and returns to the button.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!disclosure?.open || e.key !== "Escape") return;
    disclosure.setOpen(false);
    disclosure.toggleRef.current?.focus();
  };
  return (
    <div
      className="ws-settings"
      role="group"
      aria-label={t("ws.settings")}
      id={disclosure?.id}
      data-open={disclosure?.open ? "" : undefined}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

// Focus never falls silently to the page in the workspace:
// - a focused control that is removed (a list item deleted, a step replaced) hands
//   focus to its nearest surviving neighbour in document order, within the closest
//   container that still exists;
// - a focused control that is disabled while a request runs gets focus back when it
//   is enabled again;
// - R6-DEM-036: a focused control whose section is replaced (a link into another
//   section, such as Home's "Open Vocabulary") hands focus to the shown section's
//   title (h1[tabindex=-1]), as Back and the skip control do. A control that is
//   only hidden in place is treated like a removed one.
// It acts only while focus is on the page (body), never after a pointer press
// elsewhere, and never inside [data-focus-managed] (components that place focus
// themselves, such as ExplicitAction).
export function useFocusRescue() {
  useEffect(() => {
    let last: HTMLElement | null = null;
    let next: HTMLElement[] = [];
    let prev: HTMLElement[] = [];
    let ancestors: HTMLElement[] = [];
    let managed = false;
    // The shown section's title when the last control got focus (R6-DEM-036).
    let titleAtFocus: string | null = null;
    // The last focused control was disabled after it got focus (a request is running).
    let wasDisabled = false;
    let waitEnable: MutationObserver | null = null;
    let frame = 0;
    const usable = (e: HTMLElement) => e.isConnected && !e.closest("[hidden]") && !(e as HTMLButtonElement).disabled && (e.checkVisibility?.() ?? true);
    const shownTitle = () => Array.from(document.querySelectorAll<HTMLElement>('h1[tabindex="-1"]')).find(usable) ?? null;
    const onFocusIn = (ev: FocusEvent) => {
      const t = ev.target;
      if (!(t instanceof HTMLElement) || t === document.body) return;
      waitEnable?.disconnect();
      waitEnable = null;
      last = t;
      wasDisabled = false;
      const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE));
      const at = all.indexOf(t);
      next = at >= 0 ? all.slice(at + 1, at + 25) : [];
      prev = at >= 0 ? all.slice(Math.max(0, at - 25), at).reverse() : [];
      ancestors = [];
      for (let p = t.parentElement; p; p = p.parentElement) ancestors.push(p);
      managed = Boolean(t.closest("[data-focus-managed]"));
      titleAtFocus = shownTitle()?.textContent ?? null;
    };
    const onPointer = (ev: PointerEvent) => {
      if (!(ev.target instanceof Element) || !ev.target.closest(FOCUSABLE)) last = null;
    };
    const rescue = () => {
      const active = document.activeElement;
      if (!last || managed || (active && active !== document.body)) return;
      const el = last;
      if (el.isConnected && !(el as HTMLButtonElement).disabled && !usable(el)) {
        // Hidden in place (its section or panel was hidden): handled as removed, below.
      } else if (el.isConnected) {
        if (!(el as HTMLButtonElement).disabled) {
          // Enabled again after a disabled spell, focus still on the page: give it back.
          if (wasDisabled) {
            wasDisabled = false;
            el.focus();
          }
          return;
        }
        wasDisabled = true;
        if (waitEnable) return;
        waitEnable = new MutationObserver(() => {
          if ((el as HTMLButtonElement).disabled) return;
          waitEnable?.disconnect();
          waitEnable = null;
          const now = document.activeElement;
          if (last === el && el.isConnected && (!now || now === document.body)) el.focus();
        });
        waitEnable.observe(el, { attributes: true, attributeFilter: ["disabled"] });
        return;
      }
      // Another section is shown now: its title, not a neighbour from the old one.
      const title = shownTitle();
      if (title && (title.textContent ?? null) !== titleAtFocus) {
        last = null;
        title.focus();
        return;
      }
      const container = ancestors.find((p) => p.isConnected && !p.closest("[hidden]"));
      const target = [...next, ...prev].find((e) => usable(e) && (!container || container.contains(e)));
      last = null;
      target?.focus();
    };
    const observer = new MutationObserver(() => {
      if (last && (last as HTMLButtonElement).disabled) wasDisabled = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(rescue);
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      observer.disconnect();
      waitEnable?.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
}
