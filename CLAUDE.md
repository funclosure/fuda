# Fuda 札

A ticket tracker for one person and their agents. Read docs/design.md first.

- Keep it small: the fewest dependencies, the least code, one obvious way to do each thing.
- The tickets are someone's memory of their work. Write to a temp file and rename, never save over a file that couldn't be read, and test with many writers at once. Tests use a scratch folder, never `~/.fuda`.
- Linear is read only here: never change or delete anything in it.
- The page runs nothing from a ticket, loads nothing from elsewhere, and answers only what `src/guard.ts` lets in.
- Write plainly and briefly.
