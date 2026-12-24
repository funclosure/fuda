<p align="center"><img src="web/icon.svg" alt="" width="72"></p>

<h1 align="center">Fuda 札</h1>

<p align="center">A small ticket tracker for one person and their coding agents.</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/list-dark.png">
    <img src="docs/list-light.png" alt="Fuda's page: a list of tickets grouped by status. One line runs down it, with the numbers on its left and the titles on its right, and a highlighter marks one of them">
  </picture>
</p>

- **Your tickets are files.** Each is a Markdown file in a git repository on your Mac. You can read them without Fuda, and every change has a name on it and a way back.
- **Your agents use the command.** `fuda` is short, answers in JSON when asked, and lets many sessions write at once without losing a change.
- **You use the page.** One thing on screen at a time, and a key for everything. What an agent changes shows up by itself.

There are no teams, permissions, cycles, estimates or notifications. *Fuda* (札) is Japanese for a wooden tag, a slip or a ticket.

## Install

You need a Mac, git and [Bun](https://bun.sh) (made with 1.4.2). There's nothing else to install.

```sh
git clone https://github.com/funclosure/fuda.git
ln -s "$PWD/fuda/bin/fuda" ~/.local/bin/fuda      # or any other folder on your PATH
fuda init --prefix FUN                            # your tickets will be FUN-1, FUN-2…, in ~/.fuda
```

## Use it

```sh
fuda new "The desk lamp ignores its switch" -p Home -l bug
fuda ls
fuda move 1 in-progress
fuda comment 1 "Found it: the wire."
fuda serve                                        # the page, at http://localhost:5290
```

`fuda help` is the whole manual. On the page, `⌘K` lists everything you can do, with its key. The ones to start with: `J` `K` to move, `Enter` to open, `C` for a new ticket, `S` for its status, `G` `P` or a number for a project, `/` to search, `⌘Z` to undo. Paste or drop a picture while you write, and it's kept with the ticket. `V` shows a ticket's pictures large.

A project is just a name you give a ticket with `-p`. `fuda icon Home house.svg` gives it an icon: any picture will do, an app's `.icns` too. On the page it's "Change a project's icon" in `⌘K`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/ticket-dark.png">
    <img src="docs/ticket-light.png" alt="One ticket open: its status, priority, label and project in the margin, its description beside them, and its comments as a timeline on the line">
  </picture>
</p>

## Your agents

Add a line like this to your `CLAUDE.md` or `AGENTS.md`, with the path to your copy:

> Tickets are in Fuda. Read /path/to/fuda/docs/agents.md before you file or move one.

What you write on a ticket can also go straight to the session that works on it: start the page with `fuda serve --tell "<command>"`, and give it a command that finds your sessions. [What it's asked, and what it answers](docs/tell.md).

## Keep the page on

This starts it when you log in, and again if it stops:

```sh
cat > ~/Library/LaunchAgents/local.fuda.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.fuda</string>
  <key>ProgramArguments</key><array><string>$(command -v fuda)</string><string>serve</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$(dirname "$(command -v bun)"):$(dirname "$(command -v git)"):/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/fuda.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/fuda.log</string>
</dict></plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.fuda.plist
```

To give it a window of its own and a place in the Dock, open it in Safari and choose File, then Add to Dock. In Chrome it's in the menu, under Cast, save, and share.

After you update Fuda, restart it: `launchctl kickstart -k gui/$(id -u)/local.fuda`.

## From your phone

The page listens on your Mac only. With [Tailscale](https://tailscale.com), `tailscale serve --bg 5290` opens it to your own devices, and Fuda sees that by itself. A picture or a video on your Mac that a ticket names by its path, like `~/Movies/trip.mp4`, shows in the page there too. So naming one makes it viewable by whoever can open your page. On an iPhone, Share, then Add to Home Screen, makes it an app there too.

**There's no login.** Whoever can reach the page can read and change your tickets, under your name. So keep it to a tailnet that's only yours, and never use `tailscale funnel`, which opens it to everyone.

## Good to know

- **Back it up.** `~/.fuda` is only on your Mac. It's a git repository, so you can push it to a private one.
- **It runs on macOS only,** because of how it locks its files.
- **It's made for one person.** With 5,000 tickets, a list takes about 0.2 seconds and a change 0.07.
- **Coming from another tracker?** `fuda import <file.json>` brings tickets in with their own numbers, dates and comments. The file is a list in the shape `fuda export` writes, which an agent can make from what your old tracker exports.

## Work on it

`bun install` once (for the types only), then `bun run test` and `bun run typecheck`. To try things away from your own tickets: `export FUDA_HOME=/tmp/fuda-try`, then `bin/fuda init --prefix TRY`. [docs/design.md](docs/design.md) says how it works and why.

MIT licence. The numbers and keys on the page are set in [Paper Mono](https://github.com/paper-design/paper-mono), under [its own licence](web/PaperMono-OFL.txt).
