# Fuda: the design

## A ticket
One Markdown file, `tickets/FUN-279.md`. Fields on top (each value is JSON, so any title is safe and it's still valid YAML), then the description, then the comments:

    ---
    id: "FUN-279"
    title: "修好書桌的燈"
    status: "In Progress"
    priority: "High"
    project: "Home"
    labels: ["bug"]
    links: [{"kind":"blocks","id":"FUN-281"}]
    by: "Robin"
    created: "2026-12-23T01:02:03.000Z"
    updated: "2026-12-23T04:05:06.000Z"
    ---

    The description, in Markdown.

    ## Comment · 2026-12-23T04:05:06.000Z · claude 1a2b3c4d

    What was said.

- **Status:** Backlog, Todo, In Progress, In Review, Done, Canceled. **Priority:** Urgent, High, Medium, Low, None.
- **Links:** blocks, duplicates, child-of, related. Each is kept on one ticket only, so it can't be half made. The other ticket's side is worked out when it's shown.
- **Projects and labels** are only names on tickets. A new one is spelled as the others already spell it, and a new project is pointed out, so a typo shows.
- **A project's icon** is `icons/Home.png`, in the same git repository, named after the project (encoded, so any name is safe). macOS's own `sips` makes it from any picture it can read, as a PNG of at most 128 pixels, so it stays small and an SVG never reaches the page.
- **Files and pictures** live in `files/FUN-279/`, in the same git repository. The text points at them from the tracker's folder, `![the lamp](files/FUN-279/lamp.png)`, so the folder can move and the web page can serve them. A picture is saved in the same change as the text that names it, just before it. What counts is how the file itself starts (PNG, JPEG, GIF or WebP, up to 10 MB), not its name.
- **Files that stay where they are:** a picture or a video that a ticket names by its path (`~/Movies/trip.mp4`, in backticks, plain, or as a link) is shown under the line that names it. It isn't copied, so the history stays small.
- **`closed`** is when it became Done or Canceled. It goes away if the ticket is opened again.
- **Other fields** are kept and shown as they are. Tickets from Linear have one, `linear`: its address there, and what Fuda has no field for (assignee, milestone, started, archived, attachments).
- There is no delete. Cancel it instead; its number is never used again.

## How it's stored
Measured on a Mac with an M5 Pro, with 5,000 tickets of about 2 KB (files: the finished command, start to finish; SQLite: a trial of the queries alone):

| | Files in git | SQLite and a text export |
|---|---|---|
| **Many writers** | Needs our own lock (one, held by the kernel) and tests to prove it | Built in, and proven |
| **Speed** | List or search everything: 0.2 s. A change: 0.07 s, mostly git. With 250 tickets: 0.02 s and 0.05 s | 2 to 6 ms. A change: under 1 ms |
| **History** | Git's: who, when, what, and a way back | A table we'd write, and a viewer for it |
| **Readable without Fuda** | Always: it's the text itself | Only the export, which can fall behind |
| **If something breaks** | One damaged file is one ticket | One damaged file is every ticket |

**So: files in git.** SQLite is faster and safer out of the box, but one person and 20 sessions don't need more than the 15 or so changes a second this gives. What matters more is that the tickets stay readable, each change has a name on it, and damage stays small. If it ever gets slow, a SQLite index can be added as a cache, with the files still the truth.

## Many sessions at once
- **One lock for all writes** (`.lock`, held through macOS's `O_EXLOCK`). The kernel frees it if the holder dies, so it's never stale. Reading takes no lock.
- **Numbers:** given under the lock, one above the highest ever used. The counter is saved before the ticket, so a crash can skip a number but never repeat one.
- **A write:** a temp file, flushed, read back in memory to check, then renamed. A reader sees the old ticket or the new one, never half.
- **The same ticket:** each change is applied to the ticket as it is at that moment, so changes to different fields, labels and comments all land. If two sessions set the same field, the later one wins and git has both.
- **The description** is the exception, since replacing it could wipe out someone's work: `edit --body` needs the `--rev` that `show` printed, and is refused if the description changed since.
- **The page** says what it expects to find when it saves a title, a description or an undo, and is refused if that has changed since. It sends only what you changed.
- **Size:** a title or a name is at most 500 letters, a description or a comment 200 KB. This is asked when something is written, not when it's read or imported.
- **History:** each change is one commit under its writer's name. If git fails, the ticket is still saved, Fuda says so, and the next change commits it. Edits made by hand get a commit of their own.
- **A file that can't be read** is named in a warning and left alone: the rest still work, changes to it are refused, and `export` stops instead of leaving it out.

## The commands
`init`, `new`, `ls`, `show`, `edit`, `move`, `comment`, `link`, `search`, `icon`, `export`, `import`, `serve`. All take `--json`; text comes from stdin with `-`; `fuda help` is the whole manual.
Who wrote it: `--by`, else `FUDA_BY`, else the Claude session's id, else the Mac's user.

## How it's reached
- **On the same Mac:** the command works on the files directly. No server has to be running.
- **Where:** `~/.fuda` (or `FUDA_HOME`), its own git repository with no remote. Only `fuda init` makes one, so a wrong path is an error, not an empty tracker.
- **From another machine:** `ssh <your mac> fuda ls`. The page also goes through `tailscale serve`: the guard asks Tailscale which of its names lead here.
- **A comment that reaches someone:** with `fuda serve --tell "<command>"`, the comment box says who will get what you write, and `⌘J` changes it. The comment is saved first, then passed on by the command ([tell.md](tell.md)). What became of it is kept in its heading: `## Comment · 2026-12-23T04:05:06.000Z · Alex · {"to":"Robin","state":"sent"}`. Only the page passes comments on, never the command line. If the server stops midway, the comment counts as not sent, and waits for Try again.
- **Something else that shows tickets,** like a board on a wall: `fuda serve --on-change "<command>" --project Home` runs that command after a ticket of the project changes, whoever changed it, and once when the server starts. The command reads the tickets itself, with `fuda export`; it's told nothing, and must not change one, or it would set itself off. A burst of changes makes one run (after 1 quiet second, or 5 at most), one at a time, stopped after 30 s. If it fails, that's one line in the log, and the next change tries again.

## Tickets from Linear
`tools/linear.ts` brings them in from pages a session saved, with their numbers, dates and comments, and `tools/linear-check.ts` compares the two sides field by field, sharing no code with it. Run again, it takes what changed in Linear since the last time; what was changed in Fuda stays, and where both changed the same field it keeps Fuda's and says so. Linear's answer is kept whole in `linear/issues.json`, without the signatures on its links.

## The page
`fuda serve` opens it at http://localhost:5290. One thing on screen at a time, the list or one ticket, and a key for everything: `⌘K` lists what can be done now, with its key.
- **The look:** one line runs down every screen. On its left is what's known about a ticket, on its right what it says. The comments are points on it, and it ends where yours goes. A ticket's facts stay in view beside its text and end with it, since below them the margin is the comments'; its status is on the line at the top as well. A highlighter shows where you are. A status is a mark on the line, the tag of the icon: it fills from the stub up, and when the ticket is done the stub is torn off. In the list only the headings have one, so a ticket that a session moves while you're on it gets its own. Colour is for statuses, urgent things and links. On a phone the list keeps its line, and an open ticket gives its width to the words.
- **`web/app.ts`** has one table, `COMMANDS`, behind the keys, the menu and the buttons, so they can't disagree. No framework, and nothing loaded from elsewhere.
- **A change shows at once** and is then saved through the same `src/store.ts`; `⌘Z` takes back what you changed, unless a session has changed it since. The server tells every open page when a file changes, whoever changed it.
- **On a phone** the page itself scrolls, not a box in it. Safari keeps a box above its buttons, and would cut the list off there.
- **Nothing moves under the reader:** a ticket you're on keeps its place if a session moves it, until you go on. Words not sent yet are kept in the browser.
- **Pictures** are pasted, dropped or chosen while writing. Each waits in the Mac's temporary folder, outside the tracker, until the text that names it is sent, so a draft that's thrown away leaves nothing in the history. macOS clears that folder after a few days; then the page says so, and asks for the picture again.
- **Files a ticket names** are handed out by `src/named.ts`. **Naming a picture or a video in a ticket makes it viewable by whoever can open the page.** The page asks for one by ticket and place (`/named/FUN-12/0/0`), never by path. Each time, the server looks for it in the ticket's text again, and checks that it's a real picture or video by how the file starts, and that it's really inside the home folder after following links. If it can't be shown, the page says why. Paths in a block of code are left alone. A video is fetched from Play on, piece by piece. Until then it shows a small still, which macOS makes when it's first asked for and the server keeps in memory. macOS can't read WebM, so those have none.
- **Icons** show beside a project's name: at the top, in the menus, in the list and on a ticket. A project without one has a plain mark once another has an icon. Each picture has an address of its own, so a browser can keep it.
- **Safe:** it listens on 127.0.0.1 only, and `src/guard.ts` checks every request before anything else. A ticket's Markdown can't run a script or load anything from elsewhere (`src/markdown.ts`).
- **An app:** `web/manifest.json` and three PNGs of `web/icon.svg`, its colour to the edges, let it be added to the Dock or a phone's home screen. The system rounds the corners. There's no offline copy: without the server there's nothing to show.
- **Who wrote it:** the page signs with the name `fuda serve` was started with. Linear signed all sessions' work as one account, so the page shows that as "from Linear"; the files keep the name.

## Built with
Bun and TypeScript, and nothing else at run time. It runs on macOS only, because of the lock.
