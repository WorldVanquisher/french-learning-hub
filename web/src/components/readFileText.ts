// readFileText uses FileReader, which every target browser (and jsdom) supports.
// The file is decoded as UTF-8 (or as its byte-order mark says) in this browser.
export function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("could not read the file"));
    reader.readAsText(file);
  });
}

// A transcript or passage file larger than this is not read at all.
export const MAX_TEXT_FILE_BYTES = 1024 * 1024;

// Bytes that did not decode (U+FFFD) or control characters other than tab and
// line breaks: not a text file the server would accept, or a wrong encoding.
export function isUnreadableText(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(text);
}
