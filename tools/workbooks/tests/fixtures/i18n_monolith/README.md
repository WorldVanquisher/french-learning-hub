# i18n_monolith test fixture

A fixed copy of the single-file UI catalogs (`web/src/i18n/en.ts`, `zh-CN.ts`) for
`tests/test_i18n_split.py` (R6-FIN-007). Once the catalogs in `web/src` are split by namespace
(R6-WB-032), the generator tests still run against these files.

Cut from integ/v1.1.0 (tree `df0272c9…`): the original header and trailer, and of each of the 65
namespaces its first two keys, up to six when the key carries a comment, plus every message that
names "French Learning Hub" — 129 keys per language, same keys in both. Comments and values are
byte-for-byte those of the source. It is test data, not a catalog: never import it from `web/`.
