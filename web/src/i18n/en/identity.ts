// Namespace "identity" (en): every key starts with "identity.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "identity.featureKey": "feature key {index}",
  "identity.key": "key",
  "identity.featureValue": "feature value {index}",
  "identity.value": "value",
  "identity.removeFeature": "remove feature {index}",
  "identity.addFeature": "+ add feature",
  "identity.hint": "Fields are normalized server-side (lowercased, whitespace-collapsed) before the identity signature is computed.",
} satisfies Record<string, string>;
