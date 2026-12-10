// The French accent bar: inserting into a controlled field through its own
// onChange, with the caret, selection, focus and input-method rules, and the
// toolbar's keyboard behaviour.
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, LOCALE_STORAGE_KEY } from "../i18n";
import { AccentBar } from "./AccentBar";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const CHARS = ["é", "è", "ê", "ë", "à", "â", "ç", "î", "ï", "ô", "û", "ù", "ü", "œ", "æ", "«", "»", "’"];

function Field({
  initial = "",
  onChange = () => {},
  disabled,
  readOnly,
  maxLength,
}: {
  initial?: string;
  onChange?: (next: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  maxLength?: number;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <textarea aria-label="field" ref={ref} value={value} disabled={disabled} readOnly={readOnly} maxLength={maxLength} onChange={(e) => setValue(e.target.value)} />
      <AccentBar
        fieldRef={ref}
        value={value}
        disabled={disabled || readOnly}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    </>
  );
}

const field = () => screen.getByLabelText("field") as HTMLTextAreaElement;
const bar = () => screen.getByRole("toolbar", { name: "French characters" });
const key = (ch: string) => screen.getByRole("button", { name: new RegExp(`^Insert (capital )?${ch}( |$)`) });
const shift = () => screen.getByRole("button", { name: "Capital letters" });
const select = (from: number, to = from) => {
  field().focus();
  field().setSelectionRange(from, to);
};
const caret = () => [field().selectionStart, field().selectionEnd];

describe("inserting a character", () => {
  it("offers every character", () => {
    render(<Field />);
    for (const ch of CHARS) expect(key(ch)).toHaveTextContent(ch);
  });

  it("puts it at the cursor, leaves the cursor after it, and calls onChange once", () => {
    const onChange = vi.fn();
    render(<Field initial="cafe noir" onChange={onChange} />);
    select(3, 4);
    field().setSelectionRange(4, 4);
    fireEvent.click(key("é"));
    expect(field().value).toBe("cafeé noir");
    expect(caret()).toEqual([5, 5]);
    expect(onChange.mock.calls).toEqual([["cafeé noir"]]);
    expect(document.activeElement).toBe(field());
  });

  it("replaces the selection", () => {
    const onChange = vi.fn();
    render(<Field initial="garcon" onChange={onChange} />);
    select(3, 4);
    fireEvent.click(key("ç"));
    expect(field().value).toBe("garçon");
    expect(caret()).toEqual([4, 4]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("replacing a character by itself moves the cursor after it, and no later render moves it back", () => {
    const view = render(<Field initial="abc" />);
    select(1);
    fireEvent.click(key("é"));
    field().setSelectionRange(1, 2);
    fireEvent.click(key("é"));
    expect(field().value).toBe("aébc");
    expect(caret()).toEqual([2, 2]);
    field().setSelectionRange(4, 4);
    fireEvent.click(shift()); // any re-render of the bar
    expect(caret()).toEqual([4, 4]);
    view.unmount();
  });

  it("goes through onChange: a field whose owner ignores the change keeps its value", () => {
    const onChange = vi.fn();
    function Frozen() {
      const ref = useRef<HTMLTextAreaElement>(null);
      return (
        <>
          <textarea aria-label="field" ref={ref} value="abc" onChange={() => {}} />
          <AccentBar fieldRef={ref} value="abc" onChange={onChange} />
        </>
      );
    }
    render(<Frozen />);
    select(3);
    fireEvent.click(key("é"));
    expect(onChange.mock.calls).toEqual([["abcé"]]);
    expect(field().value).toBe("abc");
  });

  it("adds at the end of a field that has never had focus", () => {
    render(<Field initial="Bonjour" />);
    field().setSelectionRange(0, 0); // what a browser may report before any focus
    fireEvent.click(key("é"));
    expect(field().value).toBe("Bonjouré");
    expect(document.activeElement).toBe(field());
    expect(caret()).toEqual([8, 8]);
  });

  it("uses the kept cursor of a field that lost focus to the toolbar", () => {
    render(<Field initial="ab" />);
    select(1);
    key("é").focus();
    fireEvent.click(key("é"));
    expect(field().value).toBe("aéb");
    expect(document.activeElement).toBe(field());
  });

  it("keeps focus in the field on a pointer press", () => {
    render(<Field />);
    // false: the default action (moving focus to the button) was prevented.
    expect(fireEvent.mouseDown(key("é"))).toBe(false);
    expect(fireEvent.mouseDown(shift())).toBe(false);
  });

  it("writes capitals while the shift key of the bar is on, or with Shift held", () => {
    render(<Field />);
    select(0);
    expect(shift()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(shift());
    expect(shift()).toHaveAttribute("aria-pressed", "true");
    for (const ch of ["É", "Ç", "Œ", "«"]) fireEvent.click(key(ch));
    expect(field().value).toBe("ÉÇŒ«");
    fireEvent.click(shift());
    fireEvent.click(key("é"));
    fireEvent.click(key("ç"), { shiftKey: true });
    fireEvent.click(key("’"), { shiftKey: true });
    expect(field().value).toBe("ÉÇŒ«éÇ’");
  });

  it("inserts nothing while an input method is composing", () => {
    const onChange = vi.fn();
    render(<Field initial="ni" onChange={onChange} />);
    select(2);
    fireEvent.compositionStart(field());
    fireEvent.click(key("é"));
    expect(onChange).not.toHaveBeenCalled();
    expect(field().value).toBe("ni");
    fireEvent.compositionEnd(field());
    fireEvent.click(key("é"));
    expect(field().value).toBe("nié");
  });

  it("says so when an input method is mid-word, and clears the note afterwards", () => {
    render(<Field initial="ni" />);
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.compositionStart(field());
    fireEvent.click(key("é"));
    expect(screen.getByRole("status")).toHaveTextContent(/finish the word/i);
    expect(field().value).toBe("ni");
    fireEvent.compositionEnd(field());
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(key("é"));
    expect(field().value).toBe("nié");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is unavailable with a disabled or read-only field", () => {
    const onChange = vi.fn();
    const { unmount } = render(<Field disabled onChange={onChange} />);
    for (const b of [...CHARS.map(key), shift()]) expect(b).toBeDisabled();
    unmount();
    render(<Field readOnly initial="x" onChange={onChange} />);
    fireEvent.click(key("é"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("writes nothing into a read-only field even when the owner leaves the bar on", () => {
    const onChange = vi.fn();
    function Careless() {
      const ref = useRef<HTMLTextAreaElement>(null);
      return (
        <>
          <textarea aria-label="field" ref={ref} value="x" readOnly />
          <AccentBar fieldRef={ref} value="x" onChange={onChange} />
        </>
      );
    }
    render(<Careless />);
    fireEvent.click(key("é"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not go past the field's length limit", () => {
    const onChange = vi.fn();
    render(<Field initial="abc" maxLength={3} onChange={onChange} />);
    select(3);
    fireEvent.click(key("é"));
    expect(onChange).not.toHaveBeenCalled();
    select(0, 1); // replacing keeps the length
    fireEvent.click(key("é"));
    expect(field().value).toBe("ébc");
  });

  it("sends no request and stores nothing", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<Field />);
    select(0);
    fireEvent.click(shift());
    for (const ch of CHARS) fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Insert (capital )?${ch.toLocaleUpperCase("fr")}( |$)`) }));
    expect(field().value).toHaveLength(CHARS.length);
    expect(fetch).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("the toolbar", () => {
  const stops = () => Array.from(bar().querySelectorAll("button")).filter((b) => b.tabIndex === 0);
  const press = (k: string) => act(() => void fireEvent.keyDown(document.activeElement!, { key: k }));

  it("is one Tab stop, and the arrow keys, Home and End move within it", () => {
    render(<Field />);
    const all = Array.from(bar().querySelectorAll("button"));
    expect(all).toHaveLength(CHARS.length + 1);
    expect(stops()).toEqual([all[0]]);
    all[0].focus();
    press("ArrowRight");
    expect(document.activeElement).toBe(all[1]);
    expect(stops()).toEqual([all[1]]);
    press("ArrowDown");
    expect(document.activeElement).toBe(all[2]);
    press("ArrowUp");
    press("ArrowLeft");
    expect(document.activeElement).toBe(all[0]);
    press("ArrowLeft");
    expect(document.activeElement).toBe(all.at(-1));
    press("ArrowRight");
    expect(document.activeElement).toBe(all[0]);
    press("End");
    expect(document.activeElement).toBe(all.at(-1));
    press("Home");
    expect(document.activeElement).toBe(all[0]);
    expect(stops()).toEqual([all[0]]);
  });

  it("makes the button that was used the Tab stop", () => {
    render(<Field />);
    fireEvent.click(key("ç"));
    expect(stops()).toEqual([key("ç")]);
  });

  it("names itself and every key in both languages", () => {
    const { unmount } = render(<Field />);
    expect(key("é")).toHaveAccessibleName("Insert é");
    expect(bar()).toBeInTheDocument();
    fireEvent.click(shift());
    expect(key("É")).toHaveAccessibleName("Insert capital É");
    unmount();
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    render(
      <LocaleProvider>
        <Field />
      </LocaleProvider>,
    );
    expect(screen.getByRole("toolbar", { name: "法语字符" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "插入 é" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "大写字母" }));
    expect(screen.getByRole("button", { name: "插入大写 É" })).toBeInTheDocument();
  });
});
