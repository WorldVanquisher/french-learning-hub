import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { KEPT_PREFIX, readKept, useKeptText, versionKeys, writeKept } from "./keptText";

const open = (next: number, initial: string, saved: string[]) => {
  const { key, earlier } = versionKeys("writing:7", next);
  return renderHook(() => useKeptText(key, initial, { earlier, saved }), { wrapper: StrictMode });
};
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it("takes over a text kept for a version that was saved meanwhile, and moves it", () => {
  writeKept("writing:7:1", "Bonjour Léa. Je viendrai samedi.");
  const { result } = open(2, "Bonjour Léa.", ["Bonjour Léa."]);
  expect(result.current).toMatchObject({ text: "Bonjour Léa. Je viendrai samedi.", restored: true });
  expect(readKept("writing:7:1")).toBeNull();
  expect(readKept("writing:7:2")).toBe("Bonjour Léa. Je viendrai samedi.");
});

it("does not bring back a text that is already a saved version", () => {
  writeKept("writing:7:1", "Bonjour Léa.\r\n");
  const { result } = open(4, "Version trois.", ["Bonjour Léa.", "Version deux.", "Version trois."]);
  expect(result.current).toMatchObject({ text: "Version trois.", restored: false });
});

it("compares with the server's rule: a kept text that differs only by CRLF inside it is a saved version", () => {
  writeKept("writing:7:1", "  Bonjour Léa,\r\nc’est Sam.  ");
  const { result } = open(2, "Bonjour Léa,\nc’est Sam.", ["Bonjour Léa,\nc’est Sam."]);
  expect(result.current).toMatchObject({ text: "Bonjour Léa,\nc’est Sam.", restored: false });
});

it("prefers the current version's own kept text and leaves the other one stored", () => {
  writeKept("writing:7:1", "Autre onglet.");
  writeKept("writing:7:2", "Ma suite.");
  const { result } = open(2, "Un.", ["Un."]);
  expect(result.current.text).toBe("Ma suite.");
  expect(readKept("writing:7:1")).toBe("Autre onglet.");
});

it("keeps text typed while the save was on its way; drops it when nothing was typed", () => {
  const first = open(1, "", []);
  act(() => first.result.current.setText("Bonjour."));
  const savedAtSubmit = first.result.current.saved;
  act(() => first.result.current.setText("Bonjour. Une phrase de plus."));
  act(() => savedAtSubmit());
  first.unmount();
  const second = open(2, "Bonjour.", ["Bonjour."]);
  expect(second.result.current).toMatchObject({ text: "Bonjour. Une phrase de plus.", restored: true });
  act(() => second.result.current.saved());
  expect(Object.keys(window.localStorage).filter((k) => k.startsWith(KEPT_PREFIX))).toEqual([]);
});
