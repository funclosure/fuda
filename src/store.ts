// The tickets' folder: one Markdown file each, one lock for all writes, one git commit for each change.
import fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { kindOf, plainName } from "./pictures.ts";
import { byId, check, checkLength, format, FudaError, ID, isClosed, LINKS, parse, type Link, type LinkKind, type Ticket } from "./ticket.ts";

export interface Unreadable { file: string; why: string }
export type NewTicket = Pick<Ticket, "title"> & Partial<Pick<Ticket, "status" | "priority" | "project" | "labels" | "body">>;
/** keeps a picture beside the ticket being written, in the same change, and gives its path for the text */
export type Put = (words: string, bytes: Uint8Array) => string;

/** opens the file and takes the kernel's lock on it, or fails at once (macOS); freed when closed or when we die */
const LOCK = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NONBLOCK | 0x20 /* O_EXLOCK */;
const PATIENCE = 30_000;     // (how long a write waits for the others)

export const defaultHome = () => resolve(process.env.FUDA_HOME || join(homedir(), ".fuda"));

export class Store {
  /** what went wrong without stopping the work, for whoever called to show */
  warnings: string[] = [];
  private gitFailed = false;          // (during this write: don't make the others wait while it fails again)
  private constructor(readonly home: string) {}

  static open(home = defaultHome()): Store {
    if (!fs.existsSync(join(home, "fuda.json"))) throw new FudaError(`there are no tickets at ${home}. To start there: fuda init --prefix FUN`);
    return new Store(home);
  }

  static init(home: string, prefix: string): Store {
    if (!ID.test(`${prefix}-1`)) throw new FudaError(`a prefix is capital letters, like FUN; not "${prefix}"`);
    const s = new Store(home);
    fs.mkdirSync(home, { recursive: true });
    s.locked(() => {
      if (fs.existsSync(s.path("fuda.json"))) throw new FudaError(`there are tickets at ${home} already`);
      if (fs.readdirSync(home).some((f) => f !== ".lock")) throw new FudaError(`${home} has other things in it`);
      fs.mkdirSync(s.path("tickets"));
      fs.writeFileSync(s.path(".gitignore"), ".lock\n.tmp\n");
      s.git("fuda", "init", "-q", "-b", "main");
      // (each commit lists every ticket, so pack the history sooner than git would by itself)
      s.git("fuda", "config", "maintenance.geometric-repack.auto", "500");
      s.write("fuda.json", settingsText({ prefix, last: 0 }));
      s.commit("fuda", "A place for tickets", ["fuda.json", ".gitignore"]);
    });
    return s;
  }

  // ---- reading: no lock, since a file is always whole ----

  /** "12", "fun-12" or "FUN-12", as an id */
  id(given: string): string {
    const id = /^\d+$/.test(given) ? `${this.settings().prefix}-${Number(given)}` : given.toUpperCase();
    if (!ID.test(id)) throw new FudaError(`"${given}" isn't a ticket's number; it looks like 12 or FUN-12`);
    return id;
  }

  read(id: string): Ticket {
    let bytes: Uint8Array;
    try { bytes = fs.readFileSync(this.path(fileOf(id))); }
    catch (e: any) {
      if (e.code === "ENOENT") throw new FudaError(`there's no ${id}`);
      throw new FudaError(`I can't read ${id} (${this.path(fileOf(id))}): ${e.message}`);
    }
    try {
      const t = parse(bytes);
      if (t.id !== id) throw new FudaError(`it says it's ${t.id}`);
      return t;
    } catch (e: any) { throw new FudaError(`I can't read ${id} (${this.path(fileOf(id))}): ${e.message}`); }
  }

  /** every ticket, by number, and the files that couldn't be read */
  all(): { tickets: Ticket[]; unreadable: Unreadable[] } {
    const tickets: Ticket[] = [], unreadable: Unreadable[] = [];
    for (const id of this.names()) {
      const file = this.path(fileOf(id));
      if (!ID.test(id)) { unreadable.push({ file, why: "its name isn't a ticket's" }); continue; }
      try { tickets.push(this.read(id)); }
      catch (e: any) { unreadable.push({ file, why: e.message }); }
    }
    return { tickets: tickets.sort((a, b) => byId(a.id, b.id)), unreadable };
  }

  /** what other tickets say about this one, in this one's words: FUN-3 blocks it → { kind: "blocked-by", id: "FUN-3" } */
  static backlinks(id: string, tickets: Ticket[]): { kind: string; id: string }[] {
    return tickets.flatMap((t) => t.links.filter((l) => l.id === id).map((l) => ({ kind: LINKS[l.kind], id: t.id })));
  }

  /** who has changed this ticket, the latest first, by the history. (Each commit's words start with its ticket) */
  people(id: string): string[] {
    try { return [...new Set(this.git("fuda", "log", "--format=%an", `--grep=^${id} `).split("\n").filter(Boolean))]; }
    catch { return []; }                          // (the ticket matters more than its history)
  }

  // ---- writing: under the lock, one commit each ----

  /** a new ticket; `finish` may still change it once it has its number, so its pictures have a place */
  create(n: NewTicket, by: string, finish?: (t: Ticket, put: Put) => void): Ticket {
    return this.locked(() => {
      const settings = this.settings();
      const last = Math.max(settings.last, ...this.names().filter((id) => id.startsWith(settings.prefix + "-")).map((id) => Number(id.split("-")[1]) || 0));
      const id = `${settings.prefix}-${last + 1}`, now = new Date().toISOString();
      const draft = { id, status: "Backlog", priority: "None", project: "", labels: [], links: [], body: "", comments: [], ...n, by, created: now, updated: now } satisfies Ticket;
      const { put, pictures } = this.pictures(id);
      finish?.(draft, put);
      const t = check(draft);
      checkLength(t);
      if (isClosed(t.status)) t.closed = now;
      this.commitStrays();
      this.write("fuda.json", settingsText({ ...settings, last: last + 1 }));    // (first, so no crash can repeat a number)
      const kept = this.keepPictures(pictures);
      this.write(fileOf(id), format(t), t);
      this.commit(by, `${id} new: ${t.title}`, ["fuda.json", fileOf(id), ...kept]);
      return t;
    });
  }

  /** changes a ticket as it is at this moment; `edit` changes it in place and says what it did, for the history */
  change(id: string, by: string, edit: (t: Ticket, put: Put) => string): { ticket: Ticket; changed: boolean } {
    return this.locked(() => {
      const before = this.read(id), draft = structuredClone(before), { put, pictures } = this.pictures(id);
      const what = edit(draft, put);
      const t = check(draft);
      checkLength(t, before);
      if (Bun.deepEquals(before, t)) return { ticket: before, changed: false };
      const now = new Date().toISOString();
      if (t.updated === before.updated) t.updated = now;       // (an import may bring its own dates)
      if (t.status !== before.status && t.closed === before.closed) t.closed = isClosed(t.status) ? now : undefined;
      this.commitStrays();
      const kept = this.keepPictures(pictures);
      this.write(fileOf(id), format(t), t);
      this.commit(by, `${id} ${what}`, [fileOf(id), ...kept]);
      return { ticket: t, changed: true };
    });
  }

  /** makes or removes a link; `kind` may be either end's word for it. Gives back the ticket it's kept on */
  link(from: string, word: string, to: string, by: string, remove = false): { ticket: Ticket; changed: boolean } {
    let kind = word as LinkKind;
    if (!Object.hasOwn(LINKS, word)) {
      const own = Object.entries(LINKS).find(([, inverse]) => inverse === word);
      if (!own) throw new FudaError(`"${word}" isn't a kind of link. They are: ${[...new Set(Object.entries(LINKS).flat())].join(", ")}`);
      kind = own[0] as LinkKind;
      [from, to] = [to, from];
    }
    if (kind === "related" && byId(from, to) > 0) [from, to] = [to, from];     // (the same link either way round)
    if (from === to) throw new FudaError("a ticket can't be linked to itself");
    const same = (l: Link) => l.kind === kind && l.id === to;
    return this.change(from, by, (t) => {
      if (remove) t.links = t.links.filter((l) => !same(l));
      else if (!t.links.some(same)) { this.read(to); t.links.push({ kind, id: to }); }
      return `${remove ? "no longer " : ""}${kind} ${to}`;
    });
  }

  /** brings tickets in with their own numbers: all of them, or none if anything's wrong. Safe to run again */
  import(raw: unknown, by: string): { added: string[]; same: string[] } {
    if (!Array.isArray(raw)) throw new FudaError("an import is a JSON list of tickets, as `fuda export` writes it");
    const wrong: string[] = [], tickets = new Map<string, Ticket>();
    raw.forEach((r, i) => {
      const { rev, backlinks, ...own } = r ?? {};                              // (what `show --json` adds)
      try {
        const t = check(own);
        if (tickets.has(t.id)) wrong.push(`${t.id} is in the list twice`);
        tickets.set(t.id, t);
      } catch (e: any) { wrong.push(`${r?.id ?? `number ${i + 1} in the list`}: ${e.message}`); }
    });
    return this.locked(() => {
      const have = new Set(this.names()), added: Ticket[] = [], same: string[] = [];
      for (const t of tickets.values()) {
        if (!have.has(t.id)) { added.push(t); continue; }
        try { if (Bun.deepEquals(this.read(t.id), t)) same.push(t.id); else wrong.push(`there's a different ${t.id} here already`); }
        catch (e: any) { wrong.push(e.message); }
      }
      if (wrong.length) throw new FudaError(`nothing was imported:\n${wrong.slice(0, 20).map((w) => `  ${w}`).join("\n")}${wrong.length > 20 ? `\n  and ${wrong.length - 20} more` : ""}`);
      if (!added.length) return { added: [], same };
      const settings = this.settings();
      const numbers = added.filter((t) => t.id.startsWith(settings.prefix + "-")).map((t) => Number(t.id.split("-")[1]));
      this.commitStrays();
      this.write("fuda.json", settingsText({ ...settings, last: numbers.reduce((a, b) => Math.max(a, b), settings.last) }));
      for (const t of added) this.write(fileOf(t.id), format(t), t);
      this.commit(by, `Import of ${added.length} tickets`, ["fuda.json", "tickets"]);
      return { added: added.map((t) => t.id), same };
    });
  }

  /** keeps another file beside the tickets, in the same history; without content, takes it away */
  keep(file: string, content: string | Uint8Array | null, by: string, message: string) {
    this.locked(() => {
      const there = fs.existsSync(this.path(file)) ? fs.readFileSync(this.path(file)) : null;
      if (content === null ? !there : there?.equals(Buffer.from(content as string))) return;
      this.commitStrays();
      fs.mkdirSync(dirname(this.path(file)), { recursive: true });
      if (content === null) fs.rmSync(this.path(file)); else this.write(file, content);
      this.commit(by, message, [file]);
    });
  }

  // ---- underneath ----

  /** gives a ticket's new pictures their paths: each a name of its own, unless the same picture is there already */
  private pictures(id: string) {
    const pictures = new Map<string, Uint8Array>();
    const put: Put = (words, bytes) => {
      const kind = kindOf(bytes, words), name = plainName(words);
      for (let n = 1; ; n++) {
        const file = `files/${id}/${name}${n > 1 ? `-${n}` : ""}.${kind}`, there = pictures.get(file) ?? (fs.existsSync(this.path(file)) ? fs.readFileSync(this.path(file)) : undefined);
        if (there && !Buffer.from(there).equals(bytes)) continue;
        if (!there) pictures.set(file, bytes);
        return file;
      }
    };
    return { put, pictures };
  }
  /** (before the ticket that names them, so it never names one that isn't there) */
  private keepPictures(pictures: Map<string, Uint8Array>): string[] {
    for (const [file, bytes] of pictures) { fs.mkdirSync(dirname(this.path(file)), { recursive: true }); this.write(file, bytes); }
    return [...pictures.keys()];
  }

  private path(file: string) { return join(this.home, file); }

  /** the files' names without .md: ids, unless someone put another file there */
  private names(): string[] {
    return fs.readdirSync(this.path("tickets")).filter((f) => f.endsWith(".md") && !f.startsWith(".")).map((f) => f.slice(0, -3));
  }

  private settings(): { prefix: string; last: number } {
    const file = this.path("fuda.json");
    try {
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!ID.test(`${s.prefix}-1`) || !Number.isInteger(s.last) || s.last < 0) throw new Error("it needs a prefix and the last number used");
      return s;
    } catch (e: any) { throw new FudaError(`I can't read ${file}: ${e.message}`); }
  }

  private locked<T>(work: () => T): T {
    if (process.platform !== "darwin") throw new FudaError("Fuda's lock works on macOS only, so it won't write here");
    let fd: number | undefined;
    for (const start = Date.now(); fd === undefined;) {
      try { fd = fs.openSync(this.path(".lock"), LOCK); }
      catch (e: any) {
        if (e.code !== "EAGAIN") throw e;
        if (Date.now() - start > PATIENCE) throw new FudaError(`others have been writing for ${PATIENCE / 1000} seconds; nothing was changed. Try again`);
        Bun.sleepSync(2 + Math.random() * 8);
      }
    }
    this.gitFailed = false;
    try { return work(); } finally { fs.closeSync(fd); }
  }

  /** puts a whole file in place, or leaves the old one. The lock is held, so one name for the temp file is enough */
  private write(file: string, content: string | Uint8Array, ticket?: Ticket) {
    if (ticket && !Bun.deepEquals(parse(Buffer.from(content as string)), ticket)) throw new FudaError(`${ticket.id} wouldn't read back the same, so it wasn't saved`);
    const fd = fs.openSync(this.path(".tmp"), "w");
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(this.path(".tmp"), this.path(file));
  }

  /** what's in the folder and not in the history: edits by hand, or a change whose commit didn't happen */
  private commitStrays() { this.commit("unknown", "Changes found here: made by hand, or saved without a commit", ["."]); }

  /** adds the files to the history. The tickets matter more than their history: if git can't, say so and carry on */
  private commit(by: string, message: string, files: string[]) {
    if (this.gitFailed) return;
    for (let tries = 0; ; tries++) {
      try {
        if ((tries || files[0] === ".") && !this.git(by, "status", "--porcelain", "--", ...files)) return;     // (nothing new)
        this.git(by, "add", "--", ...files);
        this.git(by, "commit", "-qm", message);
        return;
      } catch (e: any) {
        // A git left running by a fuda that was killed can be in our way, and is done in a moment. One that was killed
        // itself leaves its lock for good: we hold the tickets' lock, so after a minute it can only be that.
        if (tries < 30 && /lock|nothing (added )?to commit/.test(e.message)) {
          const lock = /Unable to create '(.+\.lock)': File exists/.exec(e.message)?.[1];
          const since = lock && fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
          if (since && Date.now() - since > 60_000) fs.rmSync(lock, { force: true });
          else Bun.sleepSync(100);
          continue;
        }
        this.gitFailed = true;
        this.warnings.push(`the change is saved, but git couldn't add it to the history; the next change will try again. Git says: ${e.message}`);
        return;
      }
    }
  }

  private git(by: string, ...args: string[]): string {
    // Only our own repository and settings: none of the person's git config, and nothing from a git hook we may be run in.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    Object.assign(env, {
      GIT_DIR: this.path(".git"), GIT_WORK_TREE: this.home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C",
      GIT_AUTHOR_NAME: by, GIT_AUTHOR_EMAIL: "fuda@localhost", GIT_COMMITTER_NAME: "fuda", GIT_COMMITTER_EMAIL: "fuda@localhost",
    });
    const r = Bun.spawnSync(["git", ...args], { cwd: this.home, env, stdin: "ignore", timeout: 20_000 });
    if (r.exitCode === 0) return r.stdout.toString();
    throw new Error(`${r.stderr}${r.stdout}`.trim() || `git ${args[0]} didn't finish`);
  }
}

/** a project's icon, in the tracker's folder. No name of a project can lead out of it, or be too long for a file's */
export function iconOf(project: string) {
  const name = encodeURIComponent(project.toWellFormed());
  return `icons/${name.length > 200 ? Bun.SHA256.hash(name, "hex") : name}.png`;
}
const fileOf = (id: string) => `tickets/${id}.md`;
const settingsText = (s: { prefix: string; last: number }) => JSON.stringify(s, null, 2) + "\n";
