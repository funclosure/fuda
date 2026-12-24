// What a ticket is, and how it reads as a file: fields on top (each value is JSON), the description, the comments.

export const STATUSES = ["Backlog", "Todo", "In Progress", "In Review", "Done", "Canceled"] as const;
export const PRIORITIES = ["Urgent", "High", "Medium", "Low", "None"] as const;
/** each kind of link, and what it's called from the other end */
export const LINKS = { blocks: "blocked-by", duplicates: "duplicated-by", "child-of": "parent-of", related: "related" } as const;

export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type LinkKind = keyof typeof LINKS;
export interface Link { kind: LinkKind; id: string }
export interface Comment { at: string; by: string; body: string; told?: Told }
/** what became of a comment that was to go to someone. (Waking is never kept: it's over in a moment) */
export interface Told { to: string; state: "sending" | "waking" | "sent" | "not sent"; why?: string }
export interface Ticket {
  id: string;
  title: string;
  status: Status;
  priority: Priority;
  project: string;          // ("" for none)
  labels: string[];
  links: Link[];            // (the ones kept on this ticket; the other end is worked out when it's shown)
  by: string;
  created: string;
  updated: string;
  closed?: string;          // (when it became Done or Canceled; gone if it's opened again)
  body: string;
  comments: Comment[];
  [other: string]: unknown; // (fields Fuda doesn't know are kept as they are)
}

/** a mistake the person or agent can put right: printed as it is, without a stack */
export class FudaError extends Error {}

export const isClosed = (s: Status) => s === "Done" || s === "Canceled";
export const ID = /^[A-Z][A-Z0-9]*-[1-9]\d*$/;
/**
 * Refuses new words that are far too long. Asked when they're written, never when a file is read or imported, so a ticket
 * that already has them still reads, and its other fields can still change.
 */
export function checkLength(t: Ticket, was?: Ticket) {
  const line = (what: string, s: string, had: (string | undefined)[]) => { if (s.length > 500 && !had.includes(s)) throw new FudaError(`the ${what} is ${s.length} letters; the most is 500`); };
  const text = (what: string, s: string, had: (string | undefined)[]) => {
    const size = Buffer.byteLength(s);
    if (size > 200_000 && !had.includes(s)) throw new FudaError(`the ${what} is ${Math.ceil(size / 1000)} KB; the most is 200 KB. Put it in a file and give its path`);
  };
  line("title", t.title, [was?.title]); line("project", t.project, [was?.project]); line("name of who wrote it", t.by, [was?.by]);
  for (const l of t.labels) line("label", l, was?.labels ?? []);
  text("description", t.body, [was?.body]);
  for (const c of t.comments) { text("comment", c.body, was?.comments.map((c) => c.body) ?? []); line("name of who wrote it", c.by, was?.comments.map((c) => c.by) ?? []); }
}
/** orders ids by prefix, then by number */
export const byId = (a: string, b: string) => {
  const [p, n] = a.split("-"), [q, m] = b.split("-");
  return p === q ? Number(n) - Number(m) : p! < q! ? -1 : 1;
};

/** text as it's kept: valid Unicode, \n line ends, no blank lines around it */
export const clean = (s: string) => s.toWellFormed().replace(/\r\n?/g, "\n").replace(/^\s*\n/, "").trimEnd();
/** the same, on one line: titles, names, labels */
export const oneLine = (s: string) => s.toWellFormed().replace(/\s+/g, " ").trim();
/** how words are compared: without case, and with é the same however it's typed */
export const fold = (s: string) => s.normalize("NFC").toLowerCase();

const isText = (v: unknown): v is string => typeof v === "string";
const isTold = (v: any) => v === undefined || (typeof v === "object" && v !== null && isText(v.to) && !!oneLine(v.to) && ["sending", "sent", "not sent"].includes(v.state) && (v.why === undefined || isText(v.why)));
const isDate = (v: unknown) => isText(v) && /^\d{4}-\d\d-\d\dT/.test(v) && !Number.isNaN(Date.parse(v));

/** checks and tidies a ticket from a file or an import; says everything that's wrong with it at once */
export function check(raw: unknown): Ticket {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new FudaError("it isn't a ticket");
  // (in the order they're written; the ones with no usual value must be there)
  const t = {
    id: undefined, title: undefined, status: undefined, priority: "None", project: "", labels: [], links: [],
    by: undefined, created: undefined, updated: undefined, closed: undefined, body: "", comments: [], ...raw,
  } as unknown as Ticket;
  const wrong: string[] = [];
  const need = (ok: boolean, what: string) => { if (!ok) wrong.push(what); return ok; };
  const list = (v: unknown): v is any[] => Array.isArray(v);

  need(isText(t.id) && ID.test(t.id), "id must look like FUN-12");
  if (need(isText(t.title), "title must be text")) need((t.title = oneLine(t.title)) !== "", "title is empty");
  need(STATUSES.includes(t.status), `status must be one of ${STATUSES.join(", ")}`);
  need(PRIORITIES.includes(t.priority), `priority must be one of ${PRIORITIES.join(", ")}`);
  if (need(isText(t.project), "project must be text")) t.project = oneLine(t.project);
  if (need(list(t.labels) && t.labels.every(isText), "labels must be a list of text"))
    t.labels = [...new Set(t.labels.map(oneLine).filter(Boolean))];
  if (need(list(t.links) && t.links.every((l) => l && Object.hasOwn(LINKS, l.kind) && isText(l.id) && ID.test(l.id)),
    `links must be a list of {kind, id}, kind one of ${Object.keys(LINKS).join(", ")}`)) t.links = t.links.map(({ kind, id }) => ({ kind, id }));
  if (need(isText(t.by), "by must be text")) need((t.by = oneLine(t.by)) !== "", "by is empty");
  need(isDate(t.created), "created must be a date like 2026-12-23T01:02:03Z");
  need(isDate(t.updated), "updated must be a date like 2026-12-23T01:02:03Z");
  need(t.closed === undefined || isDate(t.closed), "closed must be a date like 2026-12-23T01:02:03Z, or left out");
  if (need(isText(t.body), "body must be text")) t.body = clean(t.body);
  if (need(list(t.comments) && t.comments.every((c) => c && isDate(c.at) && isText(c.by) && oneLine(c.by) && isText(c.body) && isTold(c.told)),
    "comments must be a list of {at, by, body}, and told as {to, state, why}")) t.comments = t.comments.map((c) => ({ at: c.at, by: oneLine(c.by), body: clean(c.body),
    ...(c.told ? { told: { to: oneLine(c.told.to), state: c.told.state, ...(c.told.why ? { why: oneLine(c.told.why) } : {}) } } : {}) }));

  if (wrong.length) throw new FudaError(wrong.join("; "));
  return t;
}

// A comment starts at a line like "## Comment · <when> · <who>", and after that, as JSON, whom it went to, if it did. A line of text that looks like one gets a backslash in
// front when written and loses it when read (in Markdown it reads the same).
const escape = (s: string) => s.replace(/^(?=\\*## Comment · )/gm, "\\");
const unescape = (s: string) => s.replace(/^\\(?=\\*## Comment · )/gm, "");

/** a short fingerprint of the description, so an edit can tell whether it changed since it was read */
export const revOf = (t: Ticket) => Bun.hash(t.body).toString(16).padStart(16, "0").slice(0, 8);

export function format(t: Ticket): string {
  const { body, comments, ...fields } = t;
  const parts = [`---\n${Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join("")}---`];
  if (body) parts.push(escape(body));
  for (const c of comments) parts.push(`## Comment · ${c.at} · ${c.by}${c.told ? ` · ${JSON.stringify(c.told)}` : ""}`, ...(c.body ? [escape(c.body)] : []));
  return parts.join("\n\n") + "\n";
}

/** reads a ticket's file; throws a FudaError that says what's wrong with it */
export function parse(bytes: Uint8Array): Ticket {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n/g, "\n"); }
  catch { throw new FudaError("it isn't text (not valid UTF-8)"); }
  if (!text.trim()) throw new FudaError("it's empty");
  const end = text.indexOf("\n---\n", 3);
  if (!text.startsWith("---\n") || end < 0) throw new FudaError("its fields (between two --- lines) are missing");

  const raw: Record<string, unknown> = {};
  for (const line of text.slice(4, end).split("\n")) {
    if (!line.trim()) continue;
    const [, key, value] = /^([A-Za-z_][\w-]*):\s*([^]*)$/.exec(line) ?? [];
    if (!key || value === undefined) throw new FudaError(`I can't read this line: ${line}`);
    if (Object.hasOwn(raw, key)) throw new FudaError(`it has ${key} twice`);
    try { raw[key] = JSON.parse(value); }
    catch {
      if (/^["[{]/.test(value)) throw new FudaError(`I can't read this line: ${line}`);
      raw[key] = value;       // (a plain word, as someone would type it by hand: status: Done)
    }
  }

  const [body, ...rest] = text.slice(end + 5).split(/^## Comment · /m);
  raw.body = unescape(body!);
  raw.comments = rest.map((part) => {
    // (the last {"to": on the line: inside the JSON its quotes are escaped)
    const [, at, sent, told, by = sent, said] = /^(\S+) · (?:(.+) · (\{"to":.*\})|(.+))(?:\n([^]*))?$/.exec(part) ?? [], wrong = `I can't read this comment's heading: ${part.split("\n")[0]}`;
    if (!at) throw new FudaError(wrong);
    try { return { at, by, body: unescape(said ?? ""), ...(told ? { told: JSON.parse(told) } : {}) }; } catch { throw new FudaError(wrong); }
  });
  return check(raw);
}
