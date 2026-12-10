# FLH-159 — Export part of the learning record into an Obsidian vault

Owner request (2026-12-02): "later we can output part of our FLH content into
the Obsidian folder". This item is that request, with the scope below chosen by
the coordinating session of that night; the choice of parts and the privacy
defaults await the owner's confirmation.

## Owner and files

One implementation owner, in an isolated working copy.

- New: `cmd/obsidian-export/`, `internal/obsidianexport/`.
- Changed: `Makefile` (build the new command in `make verify`), `README.md`,
  `README.zh-CN.md`, `docs/DAILY_USE.md`, `docs/ARCHITECTURE.md`.
- No server route, handler, migration, setting, dependency or web change.
- Contract and `AGENTS.md` changes are handed over as patches.

## Scope

One command that reads a **running** server with `GET` requests only and writes
Markdown notes under `<vault>/FLH/`.

| Part | Read from |
| --- | --- |
| Mistake Notebook records | `GET /mistake-notebook/items` |
| Saved vocabulary | `GET /vocabulary` |
| This week's practice | `GET /learning-week` |
| Questions and their effective explanations | `GET /learning-records`, `GET /analyses/{id}/effective` |
| Concepts the questions and terms belong to | `GET /concepts`, `GET /knowledge-library/concepts/{id}` |

Sign-in reuses `internal/clientauth` (`FRENCH_HUB_TOKEN_FILE`).

## Privacy defaults

1. Learner-authored fields only with `-include-original`: no question input or
   context, no quoted words, recorded answer or record text, and no exercise or task title or
   prompt (the learner may have typed them). A generated or corrected text that
   repeats a whole such text or line of 12 characters or more is withheld too.
   This is not anonymization: corrected sentences and explanations can quote the
   learner.
2. No audio and no credential, ever. Nothing from the connection (URL, token) is
   written into a note.
3. No invited instance. Refused, with no flag to override: a server whose port
   is in the invite tool's default range, or whose port or host belongs to an
   instance under an invite root on this machine. A server that is not on
   loopback is refused unless `-allow-remote-server`. Shipped invite instances
   also have sign-in on and no command-line token, so the command cannot read
   them.
4. Writes only under `<vault>/FLH/`. A `..` in the vault path or a symbolic link
   at the vault root, `FLH/`, a subfolder or a note is refused before anything is
   written.
5. A file is replaced only if it carries this command's marker line and is
   unchanged since the command wrote it. A hand-written or hand-edited file is
   left alone and reported. Nothing is deleted; stale notes are reported.
6. Every run first says that the vault may be synchronized elsewhere (the
   owner's is, through Syncthing to a NAS), so exported text leaves this machine.

## Output

- Deterministic: the same server answers give byte-identical files. No current
  time is written.
- Every note has frontmatter (`type`, `source: FLH`, `flh_ids`,
  `export_version`, `includes_original`); every item carries its FLH ids.
- `[[...]]` links point only at notes of the same export.
- Server text is escaped so that it cannot create links, embeds, tags, HTML or
  code blocks.

## Not in this item

Writing drafts, reading and listening notes, grammar pages per Concept, import
back into FLH, scheduled runs, a button in the workbench, any server change.

## Acceptance

- [ ] Fake-server and temporary-directory tests cover the four parts, with and
      without `-include-original`.
- [ ] A test against the real handler over a temporary database proves the
      response shapes the command reads.
- [ ] No token and no audio field reaches a note or the output.
- [ ] Two exports of the same data are byte-identical.
- [ ] A hand-written file of the same name, and a hand-edited exported note, are
      kept and reported; nothing is deleted.
- [ ] `..` and symbolic links are refused; nothing is written outside `FLH/`.
- [ ] An invited instance and a non-loopback server are refused before any
      request.
- [ ] The command is built by `make verify` and documented.

The command has not been run against any real instance or real vault; the first
such run needs the owner's approval.

## Rollback

Remove the two new directories and the documentation lines. Notes already
written stay in the vault until the owner deletes the `FLH/` folder.
