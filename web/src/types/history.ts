// Portable learning history (learning_history_export_v1, private workbench).

export interface HistoryExportOptions {
  transcripts: boolean;
  notes: boolean;
  // The revision-2 sections, off when absent: everyday questions (learning
  // entries), their original input and context (only with entries), and saved
  // vocabulary.
  entries?: boolean;
  entryTexts?: boolean;
  vocabulary?: boolean;
}

export interface HistoryExportFile {
  format: "ndjson" | "text";
  extension: string;
  opens_as_text: boolean;
  app_import: "preview_only" | "none";
  description: string;
}

// GET /learning-history/export-preview
export interface HistoryExportPreview {
  header: {
    format: "learning_history_export_v1";
    exported_at: string;
    // The last three are absent from servers before revision 2.
    included: { transcripts: boolean; notes: boolean; audio: false; credentials: false; entries?: boolean; entry_texts?: boolean; vocabulary?: boolean };
    never_exported: string[];
    parts: Record<string, boolean>;
    counts: Record<string, number>;
    omitted_texts: Record<string, number>;
  };
  footer: { records: number; sha256: string };
  bytes: number;
  // The largest file the import preview reads; absent from older servers.
  check_max_bytes?: number;
  files: HistoryExportFile[];
}

export interface HistoryImportRow {
  line: number;
  kind: string;
  key: string;
  // "untrusted" (R6-WB-045): the file failed its integrity check; the line was not compared.
  status: "new" | "same" | "conflict" | "untrusted";
  fields: string[];
  resolution: string;
}

// POST /learning-history/import-preview: a report only, nothing written.
export interface HistoryImportPreview {
  format: string | null;
  // The file's revision and the kinds in it the server has no comparison rules
  // for; absent from older servers.
  revision?: number;
  uncompared_kinds?: string[];
  integrity: "complete" | "truncated" | "corrupted" | "unchecked" | "unreadable";
  problems: string[];
  counts: Record<string, number>;
  missing_fields: string[];
  included: Record<string, boolean> | null;
  rows: HistoryImportRow[];
  new: number;
  same: number;
  conflicts: number;
  untrusted?: number; // R6-WB-045; absent from servers before it
  writes: false;
}
