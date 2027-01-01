// UI localization for the workbench and the public demo (FLH-083).
//
// Only application-owned text is translated: navigation, controls, labels,
// confirmations, empty/loading states, outcome banners, accessibility labels and
// explanations. Learner content, stored or AI-generated text, Concept identities,
// IDs, wire values, provider/retriever names, provenance and raw server error
// details are always shown as they are. Known status values get a display label
// only; the raw value still drives logic and CSS.
//
// English is the default on first use, whatever the browser language. An explicit
// choice is kept in localStorage; if storage is unavailable or holds anything but a
// supported locale, English is used. Switching re-renders in place, so drafts,
// navigation, selections and pending or unknown operations are kept.
//
// The 简体中文 catalog comes from ./zhCatalog: bundled in the workbench, a chunk
// loaded on first need in the public demo (R6-I18N-006,
// docs/plans/R6-I18N-CATALOG-ON-DEMAND.md). While it loads after an explicit
// choice the page stays as it is; a stored choice shows a loading status instead
// of English until it arrives. A failed load leaves English and says so; only a
// new explicit choice tries again.
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { en, type MessageKey } from "./en";
import { zhCatalog } from "./zhCatalog";

export type Locale = "en" | "zh-CN";
export type { MessageKey };

// The language names are shown in their own language, never translated.
export const LOCALES: ReadonlyArray<{ code: Locale; name: string }> = [
  { code: "en", name: "English" },
  { code: "zh-CN", name: "简体中文" },
];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_STORAGE_KEY = "flh.ui-locale.v1";

type Catalog = Record<MessageKey, string>;

// The catalogs in memory. English is always there; 简体中文 is there from the
// start when bundled, otherwise once loadCatalog has fetched it.
const catalogs: Partial<Record<Locale, Catalog>> = { en, ...(zhCatalog.ready ? { "zh-CN": zhCatalog.ready } : {}) };
let zhLoading: Promise<void> | null = null;

export const isLocale = (value: unknown): value is Locale => value === "en" || value === "zh-CN";

export const isCatalogLoaded = (locale: Locale): boolean => catalogs[locale] !== undefined;

// loadCatalog resolves once the locale's catalog is in memory. Concurrent calls
// share one request; a failed request is forgotten, so the next call (made only
// on an explicit choice) requests again.
export function loadCatalog(locale: Locale): Promise<void> {
  if (isCatalogLoaded(locale)) return Promise.resolve();
  zhLoading ??= zhCatalog.load().then(
    (catalog) => {
      catalogs["zh-CN"] = catalog;
    },
    (error: unknown) => {
      zhLoading = null;
      throw error;
    },
  );
  return zhLoading;
}

// readStoredLocale never throws: unavailable storage or an invalid value means English.
export function readStoredLocale(): Locale {
  try {
    const value = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(value) ? value : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

// storeLocale reports whether the explicit choice could be saved.
export function storeLocale(locale: Locale): boolean {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    return true;
  } catch {
    return false;
  }
}

// A message to be rendered later in whatever locale is current then. Helpers that
// run outside React (and async results kept in state) return these, so a language
// switch also re-renders text that was produced before the switch.
export type MessageRef = { readonly msgKey: MessageKey; readonly vars?: Vars };
export type VarValue = string | number | MessageRef;
export type Vars = Readonly<Record<string, VarValue>>;
export const msg = (key: MessageKey, vars?: Vars): MessageRef => ({ msgKey: key, vars });
const isMessageRef = (value: unknown): value is MessageRef =>
  typeof value === "object" && value !== null && "msgKey" in value;

// Msg is anything a banner or notice can show: a message reference, a render
// function evaluated with the current locale, or plain content. Plain strings are
// shown verbatim (used for raw server error details, which are never translated).
export type Msg = MessageRef | ((i18n: I18n) => ReactNode) | ReactNode;

// A key that has `.one` and `.other` variants.
type PluralBase<K = MessageKey> = K extends `${infer B}.one` ? (`${B}.other` extends MessageKey ? B : never) : never;

export interface I18n {
  // The locale shown now (its catalog is loaded).
  locale: Locale;
  setLocale: (locale: Locale) => void;
  // False when the last explicit choice could not be saved (it still applies now).
  persisted: boolean;
  // The locale whose catalog is being fetched after an explicit choice, if any.
  pending: Locale | null;
  // The locale whose catalog could not be fetched, until the next choice.
  failed: Locale | null;
  t: (key: MessageKey, vars?: Vars) => string;
  // Plural selection on `count` (also available as {count} in the message).
  tp: (base: PluralBase, count: number, vars?: Vars) => string;
  // A whole-sentence template whose {placeholders} are filled with React nodes, so
  // markup never lives inside translated strings.
  tn: (key: MessageKey, nodes: Readonly<Record<string, ReactNode>>) => ReactNode;
  // Display label for a known status value; unknown values are shown as given.
  status: (value: string) => string;
  render: (message: Msg | null | undefined) => ReactNode;
}

const placeholder = /\{(\w+)\}/g;

export function format(locale: Locale, key: MessageKey, vars?: Vars): string {
  const template = catalogs[locale]?.[key] ?? en[key] ?? key;
  if (!vars) return template;
  return template.replace(placeholder, (whole, name: string) => {
    const value = vars[name];
    if (value === undefined) return whole;
    return isMessageRef(value) ? format(locale, value.msgKey, value.vars) : String(value);
  });
}

// English text of a message reference, for code and tests outside React.
export const formatEn = (message: MessageRef): string => format("en", message.msgKey, message.vars);

function pluralKey(locale: Locale, base: string, count: number): MessageKey {
  // English distinguishes one from other; Chinese has no grammatical plural.
  const form = locale === "en" && count === 1 ? "one" : "other";
  return `${base}.${form}` as MessageKey;
}

export function statusKey(value: string): MessageKey | null {
  const key = `status.${value}` as MessageKey;
  return key in en ? key : null;
}

interface LocaleState {
  persisted: boolean;
  pending: Locale | null;
  failed: Locale | null;
}

function makeI18n(locale: Locale, setLocale: (l: Locale) => void, state: LocaleState): I18n {
  const t = (key: MessageKey, vars?: Vars) => format(locale, key, vars);
  const i18n: I18n = {
    locale,
    setLocale,
    ...state,
    t,
    tp: (base, count, vars) => format(locale, pluralKey(locale, base, count), { count, ...vars }),
    tn: (key, nodes) => {
      const template = format(locale, key);
      const parts: ReactNode[] = [];
      let last = 0;
      for (const match of template.matchAll(placeholder)) {
        const at = match.index ?? 0;
        if (at > last) parts.push(template.slice(last, at));
        const name = match[1];
        parts.push(name in nodes ? <Fragment key={`${name}-${at}`}>{nodes[name]}</Fragment> : match[0]);
        last = at + match[0].length;
      }
      if (last < template.length) parts.push(template.slice(last));
      return <>{parts}</>;
    },
    status: (value) => {
      const key = statusKey(value);
      return key ? t(key) : value;
    },
    render: (message) => {
      if (message === null || message === undefined) return null;
      if (typeof message === "function") return message(i18n);
      if (isMessageRef(message)) return t(message.msgKey, message.vars);
      return message;
    },
  };
  return i18n;
}

// Outside a provider (for example a component rendered alone in a test) text is English.
const EnglishContext = createContext<I18n>(makeI18n(DEFAULT_LOCALE, () => undefined, { persisted: true, pending: null, failed: null }));

// A stored choice whose catalog is not in the bundle is requested as soon as this
// module runs, before the first render. A failure here is reported by the
// provider, which waits on the same request.
const bootLocale = readStoredLocale();
if (!isCatalogLoaded(bootLocale)) loadCatalog(bootLocale).catch(() => undefined);

// Shown instead of the application while a stored choice's catalog loads: the
// same bilingual words and class as index.html's startup placeholder, because no
// catalog can be assumed yet.
function CatalogBoot() {
  return (
    <div className="flh-boot" role="status">
      <p>
        <span lang="en">Loading French Learning Hub…</span> · <span lang="zh-CN">正在加载…</span>
      </p>
    </div>
  );
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [stored] = useState<Locale>(() => readStoredLocale());
  const [locale, setLocaleState] = useState<Locale>(() => (isCatalogLoaded(stored) ? stored : DEFAULT_LOCALE));
  const [booting, setBooting] = useState(() => !isCatalogLoaded(stored));
  const [persisted, setPersisted] = useState(true);
  const [pending, setPending] = useState<Locale | null>(null);
  const [failed, setFailed] = useState<Locale | null>(null);
  // The latest explicit choice; a late catalog applies only if it is still wanted.
  const wanted = useRef<Locale>(stored);
  const shown = useRef<Locale>(locale);
  shown.current = locale;

  useEffect(() => {
    if (!booting) return;
    let live = true;
    loadCatalog(stored).then(
      () => {
        if (!live) return;
        if (wanted.current === stored) setLocaleState(stored);
        setBooting(false);
      },
      () => {
        if (!live) return;
        if (wanted.current === stored) {
          wanted.current = DEFAULT_LOCALE;
          setFailed(stored);
        }
        setBooting(false);
      },
    );
    return () => {
      live = false;
    };
  }, [booting, stored]);

  const setLocale = useCallback((next: Locale) => {
    if (!isLocale(next)) return;
    wanted.current = next;
    setFailed(null);
    const apply = () => {
      setPersisted(storeLocale(next));
      setLocaleState(next);
      setPending(null);
    };
    if (isCatalogLoaded(next)) {
      apply();
      return;
    }
    setPending(next);
    loadCatalog(next).then(
      () => {
        if (wanted.current === next) apply();
      },
      () => {
        if (wanted.current !== next) return;
        wanted.current = shown.current;
        setPending(null);
        setFailed(next);
      },
    );
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const value = useMemo(() => makeI18n(locale, setLocale, { persisted, pending, failed }), [locale, setLocale, persisted, pending, failed]);
  if (booting) return <CatalogBoot />;
  return <EnglishContext.Provider value={value}>{children}</EnglishContext.Provider>;
}

export const useI18n = (): I18n => useContext(EnglishContext);

// LanguageSelect is the explicit English / 简体中文 choice.
export function LanguageSelect() {
  const { locale, setLocale, persisted, pending, failed, t } = useI18n();
  const nameOf = (code: Locale) => LOCALES.find((l) => l.code === code)?.name ?? code;
  return (
    <div className="language-select">
      <label>
        {/* Its own element, so the workbench can hide the word for the eye on a phone (LF-001, workspace.css); it still names the select. */}
        <span className="language-label">{t("language.label")}</span>{" "}
        <select value={pending ?? locale} aria-busy={pending ? true : undefined} onChange={(event) => setLocale(event.target.value as Locale)}>
          {LOCALES.map((l) => (
            <option key={l.code} value={l.code} lang={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      {pending ? (
        <p className="hint" role="status">
          {t("language.loading", { language: nameOf(pending) })}
        </p>
      ) : null}
      {failed ? (
        <p className="hint" role="alert">
          {t("language.loadFailed", { language: nameOf(failed) })}
        </p>
      ) : null}
      {!persisted ? (
        <p className="hint" role="status">
          {t("language.notSaved")}
        </p>
      ) : null}
    </div>
  );
}

// Text renders a Msg with the current locale.
export function Text({ message }: { message: Msg | null | undefined }) {
  const i18n = useI18n();
  return <>{i18n.render(message)}</>;
}
