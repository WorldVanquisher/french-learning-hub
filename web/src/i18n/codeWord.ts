import { en, type MessageKey } from "./en";

// A server code (a task's `format`, a notebook source `type`, a reason) as the words the catalog has for it:
// the key is `<prefix>.<code>` in both languages. A code the catalog does not know is shown as it came: never
// blank, never an error. Use this rather than writing a new lookup per page (F14A).
export const codeKey = (prefix: string, code: string): MessageKey | null => {
  const key = `${prefix}.${code}` as MessageKey;
  return key in en ? key : null;
};

export const codeWord = (t: (key: MessageKey) => string, prefix: string, code: string): string => {
  const key = codeKey(prefix, code);
  return key ? t(key) : code;
};
