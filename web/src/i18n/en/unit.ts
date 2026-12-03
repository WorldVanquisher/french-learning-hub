// Namespace "unit" (en): every key starts with "unit.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "unit.candidateTitle": "Candidate #{id} · {kind}",
  "unit.state.historical": "Historical version",
  "unit.state.checking": "Checking…",
  "unit.state.unknown": "Review status unknown",
  "unit.state.awaiting": "Awaiting review",
  "unit.state.filed": "Filed under Concept #{id}",
  "unit.state.decided": "Not awaiting review",
  "unit.unit": "Unit",
  "unit.canonical": "Canonical",
  "unit.statement": "Statement",
  "unit.example": "Example",
  "unit.confidence": "Confidence",
  "unit.kind": "Kind",
  "unit.admission": "Admission",
  "unit.admission.override": "{state} (human override: {decision})",
  "unit.admission.machine": "{state} (machine: {reason})",
} satisfies Record<string, string>;
