import { lazy, useState, type ComponentProps, type ComponentType, type LazyExoticComponent } from "react";
import { LazySection } from "./LazySection";

// A workbench section kept out of the entry script, so a first open (a phone on
// mobile data) downloads, parses and runs only what the first screen needs.
//
// The section's file is requested when the section is first shown or, earlier,
// by preload() (App prefetches the sections once the page has loaded and the
// browser is idle). A section whose file has already arrived renders at once,
// exactly as an eagerly imported one: no loading line, no extra render. Until
// then LazySection shows its loading line, or its reload message when the file
// cannot be loaded.
//
// A failed preload is quiet and forgotten, so showing the section later asks for
// the file once more (an ordinary first request, not a retry loop); a failure
// then is the section's own and LazySection reports it. Its "Try again" (DF-005)
// asks for the file once more through a fresh lazy wrapper, in place; only that
// press asks again, never a timer.
export interface DeferredSection<P> {
  (props: P): JSX.Element;
  preload: () => Promise<void>;
}

// C is the section component itself, so the wrapper takes exactly its props.
export function deferredSection<C extends ComponentType<any>>(load: () => Promise<C>): DeferredSection<ComponentProps<C>> {
  type P = ComponentProps<C>;
  let loaded: C | null = null;
  let pending: Promise<C> | null = null;
  const get = () =>
    (pending ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        pending = null;
        throw error;
      },
    ));
  // React.lazy keeps a rejected load for good, so a retry needs a new wrapper;
  // the newest one is shared by every later mount.
  // A failed wrapper is also replaced for the next mount (going to Home and back
  // asks for the file again instead of showing the old failure).
  const makeLazy = (): LazyExoticComponent<C> => {
    const wrapper = lazy(() =>
      get().then(
        (component) => ({ default: component }),
        (error: unknown) => {
          if (Lazy === wrapper) Lazy = makeLazy();
          throw error;
        },
      ),
    );
    return wrapper;
  };
  let Lazy: LazyExoticComponent<C> = makeLazy();
  function Section(props: P) {
    // Chosen once per mount (and per retry): switching from the lazy wrapper to
    // the component later would remount the section and lose its state.
    const [shown, setShown] = useState<{ Shown: C | LazyExoticComponent<C>; attempt: number }>(() => ({ Shown: loaded ?? Lazy, attempt: 0 }));
    const retry = () => {
      Lazy = makeLazy();
      setShown((s) => ({ Shown: loaded ?? Lazy, attempt: s.attempt + 1 }));
    };
    const { Shown } = shown;
    return (
      <LazySection attempt={shown.attempt} onRetry={retry}>
        <Shown {...props} />
      </LazySection>
    );
  }
  Section.preload = () => get().then(
    () => undefined,
    () => undefined,
  );
  return Section;
}

// prefetchWhenIdle runs each loader once the page's load event has passed and
// the browser is idle (or after 2 s where requestIdleCallback is missing), so
// the first screen's own files and API calls go first. The returned function
// cancels whatever has not started yet.
export function prefetchWhenIdle(loaders: ReadonlyArray<() => Promise<void>>): () => void {
  let cancelled = false;
  let idleHandle: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    if (cancelled) return;
    for (const load of loaders) void load();
  };
  const whenIdle = () => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === "function") idleHandle = window.requestIdleCallback(run, { timeout: 5000 });
    else timer = setTimeout(run, 2000);
  };
  if (document.readyState === "complete") whenIdle();
  else window.addEventListener("load", whenIdle, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", whenIdle);
    if (idleHandle !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleHandle);
    if (timer !== null) clearTimeout(timer);
  };
}
