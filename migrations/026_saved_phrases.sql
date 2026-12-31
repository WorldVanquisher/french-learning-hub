-- 026_saved_phrases.sql: words and phrases the learner saves straight from a text they
-- are reading or listening to. Additive only: two new tables, no existing table, row or
-- index is changed.
--
-- A saved phrase is NOT a Knowledge Concept: it never enters concept identity, support or
-- resolution. It is a bookmark on the learner's own selection with the sentence it was
-- selected in and where that text came from. Saving and removing append rows; nothing is
-- ever updated or deleted, so a removal keeps the phrase, its sentence and its source.

CREATE TABLE saved_phrases (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    phrase          TEXT    NOT NULL CHECK (length(phrase) BETWEEN 1 AND 200),      -- as selected (NFC)
    phrase_key      TEXT    NOT NULL CHECK (length(phrase_key) BETWEEN 1 AND 200),  -- phrase_key_v1
    sentence        TEXT    NOT NULL CHECK (length(sentence) BETWEEN 1 AND 1000),   -- as in the text (NFC)
    sentence_key    TEXT    NOT NULL CHECK (length(sentence_key) BETWEEN 1 AND 1000),
    source_kind     TEXT    NOT NULL CHECK (source_kind IN ('reading', 'listening')),
    source_id       INTEGER NOT NULL CHECK (source_id >= 1),   -- reading passage id / listening transcript id
    source_position TEXT    NOT NULL CHECK (length(source_position) <= 60), -- paragraph id (p2) or line number
    created_at      TEXT    NOT NULL,
    UNIQUE (phrase_key, sentence_key)                          -- one word in one sentence is one saved phrase
);
CREATE TRIGGER saved_phrases_no_update BEFORE UPDATE ON saved_phrases
BEGIN SELECT RAISE(ABORT, 'saved phrases are append-only'); END;
CREATE TRIGGER saved_phrases_no_delete BEFORE DELETE ON saved_phrases
BEGIN SELECT RAISE(ABORT, 'saved phrases are append-only'); END;

-- The learner's decisions: a row per change of state (saved or removed). The latest row
-- of a phrase is its current state.
CREATE TABLE saved_phrase_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    phrase_id  INTEGER NOT NULL REFERENCES saved_phrases(id),
    saved      INTEGER NOT NULL CHECK (saved IN (0, 1)),
    created_at TEXT    NOT NULL
);
CREATE INDEX idx_saved_phrase_events_phrase ON saved_phrase_events(phrase_id, id);
CREATE TRIGGER saved_phrase_events_no_update BEFORE UPDATE ON saved_phrase_events
BEGIN SELECT RAISE(ABORT, 'saved phrase events are append-only'); END;
CREATE TRIGGER saved_phrase_events_no_delete BEFORE DELETE ON saved_phrase_events
BEGIN SELECT RAISE(ABORT, 'saved phrase events are append-only'); END;
