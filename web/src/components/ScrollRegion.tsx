import type { ReactNode } from "react";

// ScrollRegion is a block that may scroll and holds nothing focusable of its own:
// it is in the tab order, so a keyboard user can reach and scroll it, and it is a
// named region, so a screen reader says what was reached. The element that takes
// this component must be the one the stylesheet lets scroll; its focus ring is
// listed in styles.css by class name.
export function ScrollRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={className} role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
