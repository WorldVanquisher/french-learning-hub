// Namespace "lookup" (en): every key starts with "lookup.". Click-a-word lookup in a local dictionary
// file (Reading passage, revealed Listening transcript); add keys here and in the other language's file.
export const messages = {
  "lookup.region": "Look up a word",
  "lookup.disabled": "No dictionary file is set up yet, so words cannot be looked up here. How to put one in place: docs/DICTIONARY.md.",
  "lookup.unusable": "The dictionary file cannot be used: {message} (see docs/DICTIONARY.md).",
  "lookup.statusFailed": "Could not check the dictionary: {message}",
  "lookup.hint": "Click or tap a word to see its meaning in your local dictionary file ({entries} entries). To look up a phrase, select it and press “Look up the selected text”. Nothing is sent anywhere.",
  "lookup.input": "Word to look up",
  "lookup.button": "Look up",
  "lookup.selection": "Look up the selected text",
  "lookup.noSelection": "Select a word or a short phrase in the text first.",
  "lookup.searching": "Looking up “{word}”…",
  "lookup.result": "Meaning of {word}",
  "lookup.notFound": "“{word}” is not in the dictionary. Plurals, feminine forms and conjugated verbs are not reduced to their base word; try the base word in the box.",
  "lookup.folded": "Found “{entry}” by ignoring accents.",
  "lookup.elision": "Showing “{entry}”, the word after the apostrophe in “{word}”.",
  "lookup.failed": "The lookup failed: {message}",
  "lookup.close": "Close",
} satisfies Record<string, string>;
