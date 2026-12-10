# Obsidian export

Contract for `cmd/obsidian-export` and `internal/obsidianexport` (FLH-159).
The rules in `AGENTS.md` apply as well.

## Obsidian export (command line only)

- It reads a running server with `GET` requests only. It adds no route, table or
  setting, and calls no provider.
- Learner-authored fields (question input and context, quoted words, record
  texts, exercise and task titles and prompts, a recorded attempt) are written
  only with `-include-original`. Generated or corrected text is written by
  default and withheld only when it repeats a whole learner text or line of 12
  characters or more, or when an example sentence was cut from one. This is not
  anonymization: partial or altered quotations and paraphrases get through, and
  no document may say that a default export holds none of the learner's words.
  A new exported field must be classified as learner text or not, with a test.
- Audio, credentials, the token and the server address are never written or
  printed.
- Invited instances are never exported: keep the refusals (the invite tool's
  default port range, instances under local invite roots, before any request,
  with no override) and keep loopback the default. A token is never sent over
  `http` to a server that is not on loopback. Redirects and proxies stay off.
- It writes only `<vault>/FLH/`; refuses `..` and symbolic links; writes through
  a handle on each checked folder and takes a write back if the folder was moved
  or replaced meanwhile.
- A note is never written under its own name: a synced temporary file is
  hard-linked (new note, never overwriting) or renamed (replacement) into place.
- A folder that differs from one of the export only in letter case stops the
  run before writing; such a note name is reported and not written.
- It replaces only a note that still matches the checksum in its own marker
  line, and removes only what the same run created. Kept, stale and leftover
  files are reported, with a remark where original texts are known to be in them.
- `-dry-run` makes the refusals, requests and per-note decisions of a run through
  the same code, prints the same report lines, and creates, writes or removes
  nothing and changes no modification time in the vault (reading may update
  access times). A new check or decision applies to both.
- The same server answers give the same bytes: fixed order, no generation time.
- `[[...]]` links name only notes of the same export; server text stays escaped
  and bare addresses are broken.
- Agents never run it against a real instance or a real vault; tests use fake or
  temporary servers and temporary directories. A first real run is the owner's.
