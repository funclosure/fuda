# Passing comments on: `fuda serve --tell`

    fuda serve --tell "<command>"

What you write in a ticket's comment box can go to the session that works on it. Fuda doesn't know your sessions, so a command of yours does the finding and the sending. It's the one the server was started with, run with `sh -c`. It gets one JSON object on stdin, and nothing in its arguments. Without `--tell`, a comment is only kept with its ticket.

## Who would get it?
Asked when the comment box is opened. It has 5 seconds.

    → {"do":"who","ticket":{…}}
    ← {"to":"Robin","others":["Max"]}

`to` is the best choice, or null for nobody. `others` is who else could, best first. Each name must be unique: it's shown as it is and handed back unchanged.

## Pass it on
Asked after the comment is saved, once for each comment, in order for each name. It has 200 seconds.

    → {"do":"send","to":"Robin","id":"FUN-12/2026-12-23T01:02:03.000Z","ticket":{…},"comment":{"at":"…","by":"Alex","body":"…"}}
    ← {"state":"waking"}
    ← {"state":"sent"}

One line for each step, as soon as it's true; the last one counts. Add `"to":"Max"` if it went to someone else than asked.

**The `id` stays the same when you try again.** After a time-out Fuda can't know whether it arrived, so the command should never deliver the same `id` twice.

## If it can't
End with an exit code other than 0, and one plain sentence on stderr. The page shows it, with Try again. Ending without `sent` counts as not sent too. The comment is kept in every case.

## The ticket
What `fuda show <id> --json` prints, and:
- `people`: who has changed it, the latest first, by the tracker's history. Your own name on the page is left out.
- `folder`: where the tracker is. A picture in a comment is written `files/FUN-12/lamp.png`, from there.

## What is never passed on
A comment from the command line, whoever it's signed by. Otherwise a session could speak as you, or two could answer each other for ever.
