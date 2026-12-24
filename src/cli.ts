// The `fuda` command: reads what was asked, calls the store, prints the answer. Everything it knows how to do is in HELP.
import fs from "node:fs";
import { find } from "./find.ts";
import { iconFrom, wordsFor } from "./pictures.ts";
import { byId, clean, fold, FudaError, isClosed, oneLine, PRIORITIES, revOf, STATUSES, type Status, type Ticket } from "./ticket.ts";
import { defaultHome, iconOf, Store, type Put } from "./store.ts";

const HELP = `fuda: tickets for one person and their agents

  fuda new <title> [-b <text>] [-p <project>] [-s <status>] [--priority <p>] [-l <label>]… [--picture <file>]…
  fuda ls [-s <status>]… [-p <project>] [-l <label>]… [--priority <p>] [--by <who>] [--all] [-n <count>]
  fuda search <words> [the same filters]     every word must be there; Done and Canceled too
  fuda show <id>
  fuda edit <id> [-t <title>] [-p <project>] [--priority <p>] [-l <label>]… [--unlabel <label>]…
  fuda edit <id> -b <text> --rev <rev>       a new description; show prints the rev of the one you read
  fuda move <id> <status>
  fuda comment <id> <text> [--picture <file>]…   a PNG, JPEG, GIF or WebP, kept in the tracker and shown under the text
  fuda link <id> <kind> <id> [--remove]      blocks, blocked-by, child-of, parent-of, duplicates, duplicated-by, related
  fuda icon <project> <file> | --remove      the project's icon on the page, from any picture, .svg or .icns
  fuda export > tickets.json                 every ticket, whole
  fuda import <file.json>                    brings them in with their own numbers; safe to run again
  fuda serve [--port 5290]                   the page, at http://localhost:5290, on this Mac only
             [--on-change <command> [-p <project>]]  and runs that command after tickets (of that project) change
             [--tell <command>]              and passes comments from the page on, by that command: docs/tell.md
  fuda init --prefix FUN                     starts an empty tracker, once

<id>       12 or FUN-12
<status>   ${STATUSES.join(", ")}  (in-progress is fine too). ls shows the open ones; new starts in Backlog
<p>        ${PRIORITIES.join(", ")}
<text>     Markdown, or - to read it from stdin:  fuda comment 12 - <<'EOF'
--json     on any command: the answer as JSON. Errors and warnings go to stderr; an error exits with 1
--by       on a change: who you are. Else FUDA_BY, else the Claude session's id, else the Mac's user
Tickets    in ~/.fuda or FUDA_HOME, as Markdown files. Read them freely, but change them only with fuda.
           Their history is git's:  git -C ~/.fuda log -p tickets/FUN-12.md`;

const SHORT: Record<string, string> = { b: "body", p: "project", s: "status", l: "label", t: "title", n: "count", h: "help" };
const SWITCHES = ["json", "all", "remove", "help"];
const FILTERS = ["status", "project", "label", "priority", "by", "count"];
/** each command: the words it takes, and its flags besides --json and --help */
const COMMANDS: Record<string, { words: string[]; more?: boolean; flags: string[] }> = {
  new: { words: ["title"], flags: ["body", "project", "status", "priority", "label", "picture", "by"] },
  ls: { words: [], flags: [...FILTERS, "all"] },
  search: { words: ["words"], more: true, flags: FILTERS },
  show: { words: ["id"], flags: [] },
  edit: { words: ["id"], flags: ["title", "body", "rev", "project", "priority", "label", "unlabel", "by"] },
  move: { words: ["id", "status"], flags: ["by"] },
  comment: { words: ["id", "text"], flags: ["picture", "by"] },
  link: { words: ["id", "kind", "id"], flags: ["remove", "by"] },
  icon: { words: ["project"], more: true, flags: ["remove", "by"] },
  export: { words: [], flags: [] },
  import: { words: ["file.json"], flags: ["by"] },
  serve: { words: [], flags: ["port", "by", "on-change", "project", "tell"] },
  init: { words: [], flags: ["prefix"] },
};

/** the words and flags after the command. Text may start with a dash ("- a list"): only -x and --word are flags */
function read(command: string, args: string[]) {
  const spec = COMMANDS[command]!, words: string[] = [], flags: Record<string, string[]> = {};
  const isFlag = (a: string) => /^(-[a-z]|--[a-z][a-z-]*)(=|$)/i.test(a);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") { words.push(...args.slice(i + 1)); break; }
    if (!isFlag(a)) { words.push(a); continue; }
    const [, given, , inline] = /^--?([^=]+)(=([^]*))?$/.exec(a)!;
    const flag = SHORT[given!] ?? given!;
    if (!spec.flags.includes(flag) && flag !== "json" && flag !== "help") {
      throw new FudaError(`${command} has no ${a.split("=")[0]}. It takes ${[...spec.flags, "json"].map((f) => "--" + f).join(", ")}`);
    }
    if (SWITCHES.includes(flag)) { flags[flag] = ["yes"]; continue; }
    const value = inline ?? args[++i];
    if (value === undefined || (inline === undefined && isFlag(value))) throw new FudaError(`--${flag} needs a value after it`);
    const many = ["label", "unlabel", "picture"].includes(flag) || (flag === "status" && command !== "new");
    if (flags[flag] && !many) throw new FudaError(`--${flag} was given twice`);
    (flags[flag] ??= []).push(value);
  }
  const wanted = `fuda ${command} ${spec.words.map((w) => `<${w}>`).join(" ")}`.trim();
  if (flags.help) return { words, flags };
  if (words.length < spec.words.length) throw new FudaError(`it's: ${wanted}`);
  if (words.length > spec.words.length && !spec.more) throw new FudaError(`too many words: it's ${wanted}, so put quotes around text with spaces`);
  return { words, flags };
}

/** a status or priority however it's typed: "in-progress", "In Progress", "inprogress" */
function pick<T extends string>(given: string, from: readonly T[], what: string): T {
  const plain = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "").replace("cancelled", "canceled");
  const found = from.find((f) => plain(f) === plain(given));
  if (!found) throw new FudaError(`"${given}" isn't a ${what}. They are: ${from.join(", ")}`);
  return found;
}

/** text given as it is, or - for stdin */
async function text(given: string): Promise<string> {
  if (given !== "-") return given;
  const said = decode(await Bun.stdin.bytes(), "what came on stdin");
  if (!said.trim()) throw new FudaError("nothing came on stdin");
  return said;
}
function decode(bytes: Uint8Array, what: string): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new FudaError(`${what} isn't text (not valid UTF-8)`); }
}

const whoami = () => process.env.FUDA_BY
  || (process.env.CLAUDE_CODE_SESSION_ID && `claude ${process.env.CLAUDE_CODE_SESSION_ID.slice(0, 8)}`)
  || process.env.AI_AGENT || process.env.USER || "unknown";

const warn = (s: string) => console.error(`fuda: ${s}`);
const print = (s: string) => Bun.write(Bun.stdout, s + "\n");

/** every ticket that can be read, with a warning for each that can't */
function readable(store: Store): Ticket[] {
  const { tickets, unreadable } = store.all();
  for (const u of unreadable) warn(`left out: ${u.why.includes(u.file) ? u.why : `${u.file}: ${u.why}`}`);
  return tickets;
}

/** a project or label as it's already spelled, if it is: "home" → "Home" */
function spelled(given: string, known: string[]): string {
  return known.find((k) => fold(k) === fold(oneLine(given))) ?? oneLine(given);
}
const projectsOf = (tickets: Ticket[]) => [...new Set(tickets.map((t) => t.project).filter(Boolean))].sort();
/** the --project and --label of a change, spelled as the other tickets spell them; says so if the project is new */
function named(store: Store, flags: Record<string, string[]>): { project?: string; labels: string[] } {
  if (!flags.project && !flags.label) return { labels: [] };
  const { tickets } = store.all();
  const projects = projectsOf(tickets), known = tickets.flatMap((t) => t.labels);
  const project = flags.project && spelled(flags.project[0]!, projects);
  if (project && !projects.includes(project)) warn(`"${project}" is a new project.${projects.length ? ` The others: ${projects.join(", ")}` : ""}`);
  return { project, labels: (flags.label ?? []).map((l) => spelled(l, known)) };
}

function filter(tickets: Ticket[], flags: Record<string, string[]>, openOnly: boolean): Ticket[] {
  const statuses = flags.status?.map((s) => pick(s, STATUSES, "status"));
  const priority = flags.priority && pick(flags.priority[0]!, PRIORITIES, "priority");
  const is = (value: string, given?: string[]) => !given || fold(value) === fold(oneLine(given[0]!));
  return tickets.filter((t) =>
    (statuses ? statuses.includes(t.status) : !openOnly || !isClosed(t.status))
    && (!priority || t.priority === priority) && is(t.project, flags.project) && is(t.by, flags.by)
    && (flags.label ?? []).every((l) => t.labels.some((have) => is(have, [l]))));
}
function first<T>(items: T[], flags: Record<string, string[]>): T[] {
  if (!flags.count) return items;
  if (!/^[1-9]\d*$/.test(flags.count[0]!)) throw new FudaError("--count needs a number, 1 or more");
  return items.slice(0, Number(flags.count[0]));
}

const row = (t: Ticket) => { const { body, comments, ...rest } = t; return rest; };
const pad = (s: string, width: number) => s + " ".repeat(Math.max(0, width - Bun.stringWidth(s)));
function table(tickets: Ticket[]): string[] {
  const cells = tickets.map((t) => [t.id, t.status, t.priority === "None" ? "-" : t.priority, t.project || "-", t.title + (t.labels.length ? `  [${t.labels.join(", ")}]` : "")]);
  const widths = [0, 1, 2, 3].map((i) => cells.reduce((w, c) => Math.max(w, Bun.stringWidth(c[i]!)), 0));
  return cells.map((c) => c.map((s, i) => (i < 4 ? pad(s, widths[i]!) : s)).join("  "));
}
const when = (iso: string) => new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });     // (2026-12-23 09:10)

function whole(t: Ticket, tickets: Ticket[]): string {
  const { id, title, status, priority, project, labels, links, by, created, updated, closed, body, comments, ...others } = t;
  const titles = new Map(tickets.map((o) => [o.id, `${o.title} (${o.status})`]));
  const out = [
    `${t.id}  ${t.title}`,
    [t.status, t.priority !== "None" && `${t.priority} priority`, t.project, t.labels.length && `[${t.labels.join(", ")}]`].filter(Boolean).join(" · "),
    `by ${t.by}, ${when(t.created)} · changed ${when(t.updated)}${closed ? ` · closed ${when(closed)}` : ""} · rev ${revOf(t)}`,
    ...[...t.links, ...Store.backlinks(t.id, tickets)].map((l) => `${l.kind} ${l.id}  ${titles.get(l.id) ?? "(not here)"}`),
    ...Object.entries(others).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`),
  ];
  if (t.body) out.push("", t.body);
  for (const c of t.comments) out.push("", `--- ${c.by}, ${when(c.at)}${c.told ? c.told.state === "sent" ? `, sent to ${c.told.to}` : `, not sent to ${c.told.to}` : ""}`, c.body);
  return out.join("\n");
}

async function run(command: string, args: string[]) {
  const { words, flags } = read(command, args);
  if (flags.help) return print(HELP);
  const one = (flag: string) => flags[flag]?.[0];
  const by = oneLine(one("by") ?? whoami());
  if (!by) throw new FudaError("--by needs a name");
  const json = (value: unknown) => print(JSON.stringify(value, null, 2));

  if (command === "init") {
    if (!one("prefix")) throw new FudaError("it's: fuda init --prefix FUN  (the letters in front of every number)");
    const store = Store.init(defaultHome(), one("prefix")!);
    store.warnings.forEach(warn);
    return flags.json ? json({ home: store.home }) : print(`An empty tracker at ${store.home}`);
  }

  const store = Store.open();
  /** the answer to a change: the ticket, and a word if there was nothing to do */
  const changed = async (r: { ticket: Ticket; changed: boolean }, already: string) => {
    store.warnings.forEach(warn);
    if (!r.changed) warn(`no change: ${already}`);
    if (flags.json) return json({ ...r.ticket, rev: revOf(r.ticket) });
    return print(table([r.ticket])[0]!);
  };

  const pictures = (flags.picture ?? []).map((file) => {
    try { return { words: wordsFor(file), bytes: fs.readFileSync(file) }; } catch (e: any) { throw new FudaError(`I can't read ${file}: ${e.message}`); }
  });
  const illustrated = (body: string, put: Put) => [body, ...pictures.map((p) => `![${p.words}](${put(p.words, p.bytes)})`)].filter(Boolean).join("\n\n");

  switch (command) {
    case "new": {
      const body = await text(one("body") ?? ""), { project = "", labels } = named(store, flags);
      const ticket = store.create({
        title: words[0]!, project, labels,
        status: pick(one("status") ?? "Backlog", STATUSES, "status"), priority: pick(one("priority") ?? "None", PRIORITIES, "priority"),
      }, by, (t, put) => { t.body = illustrated(clean(body), put); });
      return changed({ ticket, changed: true }, "");
    }
    case "ls": {
      const all = readable(store), found = filter(all, flags, !flags.all);
      const order = ["In Progress", "In Review", "Todo", "Backlog", "Done", "Canceled"] satisfies Status[];
      found.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority)
        || (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : byId(a.id, b.id)));
      const shown = first(found, flags);
      if (flags.json) return json(shown.map(row));
      const closed = flags.all || flags.status ? 0 : filter(all, flags, false).length - found.length;
      return print([...table(shown), `${found.length} ${found.length === 1 ? "ticket" : "tickets"}`
        + (shown.length < found.length ? `, ${shown.length} shown` : "") + (closed ? `; ${closed} more Done or Canceled (--all)` : "")].join("\n"));
    }
    case "search": {
      if (!words.join("").trim()) throw new FudaError("search needs a word to look for");
      const hits = find(filter(readable(store), flags, false), words.join(" "));
      const shown = first(hits, flags);
      if (flags.json) return json(shown.map((h) => ({ ...row(h.t), match: h.match })));
      const rows = table(shown.map((h) => h.t));
      return print([...shown.flatMap((h, i) => (h.match ? [rows[i]!, `    ${h.match}`] : [rows[i]!])),
        `${hits.length} ${hits.length === 1 ? "ticket" : "tickets"}` + (shown.length < hits.length ? `, ${shown.length} shown` : "")].join("\n"));
    }
    case "show": {
      const t = store.read(store.id(words[0]!)), all = readable(store);
      return flags.json ? json({ ...t, rev: revOf(t), backlinks: Store.backlinks(t.id, all) }) : print(whole(t, all));
    }
    case "edit": {
      const id = store.id(words[0]!);
      if (!["title", "body", "project", "priority", "label", "unlabel"].some((f) => flags[f])) throw new FudaError("edit what? --title, --body, --project, --priority, --label or --unlabel");
      const body = flags.body && clean(await text(one("body")!));
      const { project, labels } = named(store, flags);
      const priority = flags.priority && pick(one("priority")!, PRIORITIES, "priority");
      return changed(store.change(id, by, (t) => {
        if (body !== undefined && body !== t.body && t.body) {
          if (!flags.rev) throw new FudaError(`${id} has a description already, and this would replace it. Read it (fuda show ${id}), then add --rev with the rev it shows`);
          if (one("rev") !== revOf(t)) throw new FudaError(`${id}'s description has changed since you read it, so nothing was saved. Read it again: fuda show ${id}`);
        }
        if (flags.title) t.title = one("title")!;
        if (body !== undefined) t.body = body;
        if (project !== undefined) t.project = project;
        if (priority) t.priority = priority;
        t.labels = [...t.labels.filter((l) => !(flags.unlabel ?? []).some((u) => fold(u) === fold(l))), ...labels.filter((l) => !t.labels.includes(l))];
        return `edit: ${Object.keys(flags).filter((f) => !["json", "by", "rev"].includes(f)).join(", ")}`;
      }), `${id} is like that already`);
    }
    case "move": {
      const id = store.id(words[0]!), status = pick(words[1]!, STATUSES, "status");
      return changed(store.change(id, by, (t) => { const from = t.status; t.status = status; return `${from} → ${status}`; }), `${id} is ${status} already`);
    }
    case "comment": {
      const id = store.id(words[0]!), body = clean(await text(words[1]!));
      if (!body && !pictures.length) throw new FudaError("the comment is empty");
      return changed(store.change(id, by, (t, put) => { t.comments.push({ at: new Date().toISOString(), by, body: illustrated(body, put) }); return "comment"; }), "");
    }
    case "link": {
      const from = store.id(words[0]!), to = store.id(words[2]!);
      const r = store.link(from, words[1]!, to, by, !!flags.remove);
      if (flags.json) return changed(r, "it's like that already");
      store.warnings.forEach(warn);
      return print(`${from} ${flags.remove ? "no longer " : ""}${words[1]} ${to}${r.changed ? "" : " already"}`);
    }
    case "icon": {
      if (words.length !== (flags.remove ? 1 : 2)) throw new FudaError("it's: fuda icon <project> <file>, or fuda icon <project> --remove");
      const projects = projectsOf(readable(store)), project = spelled(words[0]!, projects), file = iconOf(project);
      if (!projects.includes(project)) throw new FudaError(`there's no project "${project}".${projects.length ? ` They are: ${projects.join(", ")}` : ""}`);
      let bytes: Uint8Array | undefined;
      if (!flags.remove) try { bytes = fs.readFileSync(words[1]!); } catch (e: any) { throw new FudaError(`I can't read ${words[1]}: ${e.message}`); }
      store.keep(file, bytes ? iconFrom(bytes, words[1]!) : null, by, `${project}: ${bytes ? "a new icon" : "no icon"}`);
      store.warnings.forEach(warn);
      return flags.json ? json({ project, icon: bytes ? `${store.home}/${file}` : null }) : print(`${project} has ${bytes ? "a new icon" : "no icon"}`);
    }
    case "serve": {
      const port = Number(one("port") ?? 5290);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new FudaError("--port needs a number, like 5290");
      const onChange = one("on-change"), project = one("project");
      if (project && !onChange) throw new FudaError("--project goes with --on-change: which tickets it's for");
      const { serve } = await import("./serve.ts");
      const server = await serve(store, { port, by, onChange, project, tell: one("tell") });
      for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { server.stop(); process.exit(0); });     // (a command under way ends with it)
      return print(`Fuda is at ${server.url}`);
    }
    case "export": {
      const { tickets, unreadable } = store.all();
      if (unreadable.length) throw new FudaError(`nothing was exported, since these can't be read:\n${unreadable.map((u) => `  ${u.file}: ${u.why}`).join("\n")}`);
      return json(tickets);
    }
    case "import": {
      let raw: unknown;
      try { raw = JSON.parse(words[0] === "-" ? await text("-") : decode(await Bun.file(words[0]!).bytes(), "it")); }
      catch (e: any) { throw new FudaError(`I can't read ${words[0] === "-" ? "stdin" : words[0]}: ${e.message}`); }
      const { added, same } = store.import(raw, by);
      store.warnings.forEach(warn);
      return flags.json ? json({ added, same }) : print(`${added.length} added${same.length ? `, ${same.length} here already` : ""}`);
    }
  }
}

export async function main(args: string[]) {
  const [command, ...rest] = args;
  try {
    if (!command || ["help", "--help", "-h"].includes(command)) await print(HELP);
    else if (!Object.hasOwn(COMMANDS, command)) throw new FudaError(`there's no "${command}". The commands: ${Object.keys(COMMANDS).join(", ")}. More: fuda help`);
    else await run(command, rest);
  } catch (e: any) {
    if (e?.code === "EPIPE") return;                       // (whoever was reading has stopped: | head)
    warn(e instanceof FudaError ? e.message : e?.code ? e.message : `something went wrong: ${e?.stack ?? e}`);
    process.exitCode = 1;
  }
}
