import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useI18n } from "../i18n";
import "./AccentBar.css";

// A row of French characters for a keyboard that cannot type them (private
// workbench only; never in the public demo). It writes into one controlled
// field through the owner's onChange, at the cursor or over the selection,
// sends nothing and stores nothing.

type Field = HTMLTextAreaElement | HTMLInputElement;

const CHARACTERS = ["é", "è", "ê", "ë", "à", "â", "ç", "î", "ï", "ô", "û", "ù", "ü", "œ", "æ", "«", "»", "’"];
const BUTTONS = CHARACTERS.length + 1; // the capitals key comes first

export function AccentBar({
  fieldRef,
  value,
  onChange,
  disabled = false,
}: {
  fieldRef: RefObject<Field>;
  // The field's current value, and the way its owner changes it.
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [capitals, setCapitals] = useState(false);
  const [active, setActive] = useState(0); // the toolbar's one Tab stop
  const bar = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [held, setHeld] = useState(false); // a press was ignored mid-composition
  const used = useRef<Field | null>(null); // the field, once it has had focus
  const caret = useRef<{ value: string; at: number } | null>(null);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const focus = () => void (used.current = field);
    const start = () => void (composing.current = true);
    const end = () => {
      composing.current = false;
      setHeld(false);
    };
    if (document.activeElement === field) focus();
    field.addEventListener("focus", focus);
    field.addEventListener("compositionstart", start);
    field.addEventListener("compositionend", end);
    return () => {
      field.removeEventListener("focus", focus);
      field.removeEventListener("compositionstart", start);
      field.removeEventListener("compositionend", end);
    };
  });

  // Writing a controlled value moves the cursor to the end: put it back after
  // the character, once the owner's new value is on the page.
  useLayoutEffect(() => {
    const wanted = caret.current;
    caret.current = null;
    if (wanted && wanted.value === value) fieldRef.current?.setSelectionRange(wanted.at, wanted.at);
  });

  const insert = (character: string) => {
    const field = fieldRef.current;
    if (!field || disabled || field.disabled || field.readOnly) return;
    if (composing.current) {
      // An input method is mid-word; inserting now would corrupt it. Say so,
      // since some phone keyboards stay in composition for Latin words too.
      setHeld(true);
      return;
    }
    // A field that never had focus has no cursor the learner put there.
    const placed = used.current === field || document.activeElement === field;
    const from = placed ? (field.selectionStart ?? value.length) : value.length;
    const to = placed ? (field.selectionEnd ?? from) : value.length;
    const next = value.slice(0, from) + character + value.slice(to);
    // The field's own limit holds for typing only; keep it here too.
    if (field.maxLength >= 0 && next.length > field.maxLength && next.length > value.length) return;
    field.focus();
    const at = from + character.length;
    if (next === value) {
      // A selection replaced by itself: nothing for the owner to change (and
      // possibly no re-render), so only the cursor moves.
      field.setSelectionRange(at, at);
      return;
    }
    caret.current = { value: next, at };
    onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (active + 1) % BUTTONS
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (active + BUTTONS - 1) % BUTTONS
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? BUTTONS - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    setActive(to);
    bar.current?.querySelectorAll("button")[to]?.focus();
  };

  const button = (at: number) => ({
    type: "button" as const,
    disabled,
    tabIndex: at === active ? 0 : -1,
    onFocus: () => setActive(at),
    // A press must not take focus (and an input method's work) from the field.
    onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
  });

  return (
    <div ref={bar} className="accent-bar" role="toolbar" aria-label={t("accents.toolbar")} onKeyDown={onKeyDown}>
      <button
        {...button(0)}
        aria-label={t("accents.capitals")}
        aria-pressed={capitals}
        onClick={() => {
          setActive(0);
          setCapitals((on) => !on);
        }}
      >
        ⇧
      </button>
      {CHARACTERS.map((lower, i) => {
        const upper = lower.toLocaleUpperCase("fr");
        const shown = capitals ? upper : lower;
        return (
          <button
            key={lower}
            {...button(i + 1)}
            aria-label={t(shown !== lower ? "accents.insertCapital" : "accents.insert", { char: shown })}
            onClick={(event) => {
              setActive(i + 1);
              insert(event.shiftKey ? upper : shown);
            }}
          >
            <span lang="fr">{shown}</span>
          </button>
        );
      })}
      {held && (
        <span role="status" className="accent-bar-note">
          {t("accents.composing")}
        </span>
      )}
    </div>
  );
}
