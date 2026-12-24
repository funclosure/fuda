# Fuda for agents

The tickets of the person you work for. `fuda help` is the whole manual; add `--json` to any command to get JSON.

**Say who you are:** `--by "<your session's name>"` on each change, or `FUDA_BY` set where your session starts (an `export` in one tool call is gone in the next). Without either, a Claude session signs as `claude <id>`, and other agents may sign as the person.

**Before you file one,** look for it: `fuda search lamp switch` (every word must be there).

**File it.** The title says what's wrong or wanted; the description says why, and how to tell it's done.

    fuda new "The desk lamp ignores its switch" -p Home -l bug --priority high -b - <<'EOF'
    Pressing the switch does nothing. Seen twice today.
    Done when: the switch turns it on and off.
    EOF

**Work on it.**

    fuda ls -p Home -s todo                 what's waiting
    fuda move 12 in-progress                when you start; "In Progress already" means someone else has it: ask first
    fuda show 12                            read it all, comments too
    fuda comment 12 "Found it: the wire."   what you learned, decided or need
    fuda move 12 in-review                  when the person should look; say in a comment what to look at
    fuda move 12 done                       when it's finished and checked
    fuda link 12 blocks 15                  also blocked-by, child-of, duplicates, related

**Show it.** `fuda comment 12 "After the fix" --picture shot.png` keeps the picture in the tracker, so it's still there when your scratch folder isn't. `new` takes `--picture` too, and both take several. For a video, or a picture that can stay where it is, name its full path (`~/Movies/trip.mp4`): the page shows it there, on any device. So **naming a picture or a video makes it viewable by whoever can open the page.** In a ticket, `files/FUN-12/shot.png` means `~/.fuda/files/FUN-12/shot.png`. A picture stays in the history for good: nothing with a password or a key in it.

**If you're told of a comment on a ticket,** the person wrote it on the page, and it was passed on to you. Answer on the ticket, with `comment`: it shows there as it lands. `show` says which comments were sent, and to whom.

**Take care.** Never edit the files in the tickets' folder, and never post to the page's server: what goes through it is signed as the person. Use the command. To rewrite a description, `show` it first, then `edit 12 -b - --rev <rev>`; if it's refused, someone changed it: read it again. Prefer a comment to a rewrite. There's no delete: `move 12 canceled`, and say why. If a warning says a file can't be read, tell the person and leave the file alone.
