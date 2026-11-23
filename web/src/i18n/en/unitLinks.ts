// Namespace "unitLinks" (en): every key starts with "unitLinks.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "unitLinks.historical": "Historical unit: not reviewable while another version is current.",
  "unitLinks.checking": "Checking review status…",
  "unitLinks.unknown": "Review status unknown.",
  "unitLinks.awaiting": "Awaiting concept review.",
  "unitLinks.notAwaiting": "Not awaiting review (already resolved or marked INVALID).",
  "unitLinks.review": "Review unit #{id} in Concept Review",
  "unitLinks.inspect": "Inspect unit #{id}",
  "unitLinks.inspectHistorical": "Inspect stored labels of unit #{id}",
  "unitLinks.decision.loading": "Reading where this unit is filed…",
  "unitLinks.decision.failed": "Could not read where this unit is filed: {message}",
  "unitLinks.decision.filed": "Filed under Concept #{concept} (CURRENT SAME, event #{link}, {source}).",
  "unitLinks.decision.filedHistory": "A later correction can move it; this decision then remains as history.",
  "unitLinks.decision.invalid": "Marked INVALID: not filed under any Concept.",
  "unitLinks.openConcept": "Open Concept #{id} in Knowledge Library",
} satisfies Record<string, string>;
