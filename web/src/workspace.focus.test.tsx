import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useFocusRescue } from "./workspace";

// The workspace shell's focus rescue (workspace.tsx useFocusRescue): focus never
// falls silently to the page. R6-DEM-036 adds the case a browser walkthrough
// found: Home's "Open Vocabulary" replaces the Home section, the focused card
// button goes with it, and focus fell to <body>; it now goes to the shown
// section's title, as Back and the skip control do.

afterEach(cleanup);

function Shell({ managed = false }: { managed?: boolean }) {
  useFocusRescue();
  const [section, setSection] = useState<"home" | "notebook">("home");
  const [items, setItems] = useState(["a", "b", "c"]);
  const [hideFirst, setHideFirst] = useState(false);
  return (
    <div>
      <h1 tabIndex={-1}>{section === "home" ? "Learning home" : "Mistake Notebook"}</h1>
      {section === "home" ? (
        <section {...(managed ? { "data-focus-managed": "" } : {})}>
          <button type="button" onClick={() => setSection("notebook")}>
            Open Vocabulary
          </button>
        </section>
      ) : (
        <section>
          <p>My vocabulary</p>
          <div>
            <button type="button" hidden={hideFirst} onClick={() => setHideFirst(true)}>
              Hide me
            </button>
            <button type="button">Stay</button>
          </div>
          <ul>
            {items.map((i) => (
              <li key={i}>
                <button type="button" onClick={() => setItems((xs) => xs.filter((x) => x !== i))}>
                  Remove {i}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const activate = async (name: string) => {
  const b = screen.getByRole("button", { name });
  b.focus();
  expect(document.activeElement).toBe(b);
  await act(async () => {
    fireEvent.click(b);
  });
  // A browser moves focus off a control that leaves the page or is hidden.
  if (document.activeElement === b) b.blur();
};

describe("focus rescue in the workspace shell (R6-DEM-036)", () => {
  it("moves focus to the new section's title when a link replaces the section", async () => {
    render(<Shell />);
    await activate("Open Vocabulary");
    const title = screen.getByRole("heading", { level: 1, name: "Mistake Notebook" });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it("hands focus to the neighbour, not the title, when a control is hidden in place", async () => {
    render(<Shell />);
    await activate("Open Vocabulary");
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
    await activate("Hide me");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Stay" })));
  });

  it("still hands focus to the nearest surviving item when one is removed", async () => {
    render(<Shell />);
    await activate("Open Vocabulary");
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
    await activate("Remove b");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove c" })));
  });

  it("leaves focus alone for components that place it themselves (data-focus-managed)", async () => {
    render(<Shell managed />);
    await activate("Open Vocabulary");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(document.body);
  });
});
