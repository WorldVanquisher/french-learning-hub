// POST/GET /content-error-reports (content_error_reports_v1): the learner's own reports that a
// Reading or Listening text or question looks wrong. A report never changes the lesson.
export interface ContentErrorReport {
  id: number;
  report_id: string;
  kind: "reading" | "listening";
  content_id: string;
  title: string;
  location: string;
  category: string;
  note: string;
  excerpt: string;
  created_at: string;
}

export interface ContentErrorReportInput {
  report_id: string;
  kind: string;
  content_id: string;
  title: string;
  location: string;
  category: string;
  note: string;
  excerpt: string;
}

export interface ContentErrorReportList {
  schema_version: string;
  count: number;
  reports: ContentErrorReport[];
}
