// GET /prior-questions (prior_questions_v1, FLH-158): the earlier records
// closest to a new question. Read-only.
import type { Analysis, EffectiveAnalysis } from "./learning";

export interface PriorQuestionConcept {
  concept_id: number;
  target: string;
  pedagogical_intent: string;
  scope: string;
  state: string;
  unit_id: number;
  unit_canonical: string;
}

export interface PriorQuestion {
  entry_id: number;
  created_at: string;
  original_input: string;
  original_context: string;
  matched_terms: string[];
  // null for an unanalyzed record.
  interpretation: { analysis: Analysis; effective: EffectiveAnalysis } | null;
  concepts: PriorQuestionConcept[];
}

export interface PriorQuestions {
  schema_version: "prior_questions_v1";
  query: string;
  terms: string[];
  terms_truncated: boolean;
  limit: number;
  total_matches: number;
  truncated: boolean;
  results: PriorQuestion[];
}
