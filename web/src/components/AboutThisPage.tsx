import { useEffect, useState, type ReactNode } from "react";
import { useI18n, type MessageKey } from "../i18n";

// ST-004: on a phone (≤640 px) the thing to do comes first. A page's notes
// (what the practice is, how words are counted, where audio stays) fold into
// one closed "About this page", word for word; nothing is removed. On a wider
// screen they are shown where they are, unchanged.

export const NARROW_QUERY = "(max-width: 640px)";

// useNarrowScreen follows the ≤640 px breakpoint of styles.css; without
// matchMedia (tests, old browsers) the screen counts as wide.
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  return narrow;
}

export function AboutThisPage({ children, label = "app.about.page" }: { children: ReactNode; label?: MessageKey }) {
  const { t } = useI18n();
  const narrow = useNarrowScreen();
  if (!narrow) return <>{children}</>;
  return (
    <details className="page-about">
      <summary>{t(label)}</summary>
      {children}
    </details>
  );
}
