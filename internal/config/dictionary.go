package config

// DictionaryConfig selects the optional local dictionary file behind word
// lookup in Reading and Listening (docs/DICTIONARY.md).
//
// File is empty by default: no file is read and no lookup is offered. The file
// is read once when the server starts; a missing, too large or malformed file
// does not stop the server (the lookup panel says why instead), so the setting
// is not validated here.
type DictionaryConfig struct {
	File string
}
