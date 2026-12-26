// The page. One thing on screen at a time: the list, or one ticket. Everything it can do is in COMMANDS, which gives the
// keys, the ⌘K menu and the buttons their meaning. The server says when a ticket changes; nothing here polls.
export {};

interface Row { id: string; title: string; status: string; priority: string; project: string; labels: string[]; created: string; updated: string; closed?: string }
interface Whole extends Row { by: string; body: string; rev: string; html: string; files: Named[]; links: Link[]; backlinks: Link[]; comments: { at: string; by: string; html: string; files: Named[]; told?: Told }[] }
/** who a comment went to, and what became of it */
interface Told { to: string; state: "sending" | "waking" | "sent" | "not sent"; why?: string }
/** a picture or a video on the Mac that a text names by its path: where to ask for it, or why it can't be shown */
interface Named { path: string; src?: string; video?: boolean; still?: string; why?: string }
interface Link { kind: string; id: string }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** makes an element. Text is always text, never HTML */
function el(tag: string, attrs: Record<string, string> = {}, ...inside: (Node | string)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...inside);
  return e;
}
/** the small picture for a status or a priority */
function mark(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), use = document.createElementNS(svg.namespaceURI!, "use"), id = name.replace(" ", "-");
  svg.setAttribute("class", `mark ${id}`); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", name === "None" ? "No priority" : name);
  if (name === "label" || name === "project") svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#${id}`); svg.append(use);
  return svg;
}
/** a project's own icon ("" is all of them). Once one has an icon, the others get a plain mark, so their names line up */
const icon = (project: string) => icons[project] || (project === "" && Object.keys(icons).length) ? el("img", { class: "icon", src: icons[project] ?? "/icon.svg", alt: "" }) : Object.keys(icons).length ? mark("project") : undefined;
const list = $("list"), page = $("ticket"), ask = $<HTMLInputElement>("ask"), comment = $<HTMLTextAreaElement>("comment");
const menuBox = $<HTMLDialogElement>("menu"), newBox = $<HTMLDialogElement>("new");

const STATUSES = ["Backlog", "Todo", "In Progress", "In Review", "Done", "Canceled"], PRIORITIES = ["Urgent", "High", "Medium", "Low", "None"];
const VIEWS: Record<string, string[]> = { Active: ["In Review", "In Progress", "Todo"], Backlog: ["Backlog"], Closed: ["Done", "Canceled"] };
const byNumber = (id: string) => Number(id.split("-")[1]);
const plural = (ids: string[]) => ids.length === 1 ? ids[0]! : `${ids.length} tickets`;

// ---- what's remembered in this browser: where you were, and every word not sent yet ----
const saved = (k: string) => { try { return localStorage.getItem(`fuda:${k}`) ?? ""; } catch { return ""; } };
const save = (k: string, v: string) => { try { if (v) localStorage.setItem(`fuda:${k}`, v); else localStorage.removeItem(`fuda:${k}`); } catch {} };

const rows = new Map<string, Row>();
let broken: { file: string; why: string }[] = [], icons: Record<string, string> = {};             // (the projects that have an icon, and where it is)
let project = saved("project"), view = saved("view") in VIEWS ? saved("view") : "Active";      // (project: "" is all, "-" is none)
let shown: string[] = [], current = "", open: Whole | null = null;
const picked = new Set<string>();
/** the ticket being read or pointed at, as it was listed: if a session moves it, it keeps its place until you go on */
let kept: Row | null = null;

const reading = () => rows.has(location.hash.slice(1)) ? location.hash.slice(1) : "";
/** what a command is about: the ticket being read, else the selected ones, else the one pointed at */
const targets = () => reading() ? [reading()] : picked.size ? [...picked] : current ? [current] : [];
const one = () => targets().length === 1;

/** a key as it's drawn: one cap for each key to press */
const caps = (key: string) => el("span", { class: "keys" }, ...key.split(" ").flatMap((k) => k === "Enter" ? "⏎" : k === "Escape" ? "Esc" : /^[A-Z]$/.test(k) ? ["⇧", k] : k.startsWith("⌘") ? ["⌘", k.slice(1).toUpperCase()] : k ? k.toUpperCase() : []).map((k) => el("kbd", {}, k)));

// ---- dates ----
function ago(iso: string) {
  const at = new Date(iso), min = (Date.now() - at.getTime()) / 60_000;
  if (min < 1) return "now";
  if (min < 60) return `${Math.floor(min)}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "2-digit" }) });
}
const when = (iso: string) => el("time", { datetime: iso, title: new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) }, ago(iso));
setInterval(() => document.querySelectorAll("time").forEach((t) => { const now = ago(t.dateTime); if (t.textContent !== now) t.textContent = now; }), 60_000);

// ---- the list ----
function groups(): [string, Row[]][] {
  const place = (r: Row) => r.id === kept?.id ? kept : r, by = new Map(VIEWS[view]!.map((s) => [s, [] as Row[]]));
  for (const r of rows.values()) { const p = place(r); if (!project || p.project === (project === "-" ? "" : project)) by.get(p.status)?.push(r); }
  // (an order that editing doesn't change, so nothing moves under the reader)
  for (const g of by.values()) g.sort(view === "Closed" ? (a, b) => ((a.closed ?? a.updated) < (b.closed ?? b.updated) ? 1 : -1)
    : (a, b) => PRIORITIES.indexOf(place(a).priority) - PRIORITIES.indexOf(place(b).priority) || byNumber(b.id) - byNumber(a.id));
  return [...by].filter(([, g]) => g.length);
}
const made = new Map<string, { e: HTMLElement; of: string }>();
/** the element for this, made again only when what it shows has changed */
function keep(key: string, of: unknown, make: () => HTMLElement) {
  const now = JSON.stringify(of), have = made.get(key);
  if (have?.of === now) return have.e;
  const e = make();
  have?.e.replaceWith(e);
  made.set(key, { e, of: now });
  return e;
}
/** puts these in it, in this order. What's there already isn't touched, so a video in it plays on */
function lay(into: HTMLElement, wanted: HTMLElement[]) {
  let at = into.firstChild;
  for (const e of wanted) if (e === at) at = at.nextSibling; else into.insertBefore(e, at);
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}
/** (its status is the heading's. Only one that kept its place while its status changed has a mark of its own) */
const drawRow = (r: Row, under: string) => el("a", { class: "row", id: r.id, href: `#${r.id}`, role: "option", tabindex: "-1" },
  mark(r.priority), el("span", { class: "no" }, r.id), ...(r.status === under ? [] : [mark(r.status)]), el("b", {}, r.title),
  el("span", { class: "lb" }, r.labels.join(", ")), el("span", { class: "pj" }, ...(r.project ? [icon(r.project) ?? "", r.project] : [])), when(r.closed ?? r.updated));

/** what scrolls: on a phone the whole page, so it goes on behind the browser's bars; else the list or the ticket itself */
const phone = matchMedia("(max-width: 700px)"), scroller = (box: HTMLElement) => phone.matches ? document.scrollingElement! : box;
let place = 0;                                                    // (where the list was when a ticket was opened)
history.scrollRestoration = "manual";

function draw() {
  // (the ticket pointed at stays where it is on the screen, whatever comes or goes above it)
  const before = reading() ? undefined : $(current)?.getBoundingClientRect().top, was = shown;
  const wanted = broken.map((b) => keep(`broken ${b.file}`, b, () => el("p", { class: "broken" }, `${b.file} can't be read, so it's left alone: ${b.why}`)));
  shown = [];
  for (const [name, group] of groups()) {
    wanted.push(keep(`group ${name}`, group.length, () => el("h2", { role: "presentation" }, mark(name), name, el("span", {}, String(group.length)))));
    for (const r of group) { wanted.push(keep(r.id, [r, name, icons], () => drawRow(r, name))); shown.push(r.id); }
  }
  if (!shown.length) wanted.push(el("p", { class: "none" }, view === "Active" ? "Nothing active here." : view === "Backlog" ? "The backlog is empty." : "Nothing closed yet."));
  lay(list, wanted);

  for (const id of picked) if (!shown.includes(id)) picked.delete(id);
  if (shown.includes(current)) { point(current, false); if (before !== undefined) scroller(list).scrollTop += $(current).getBoundingClientRect().top - before; }
  else { const i = was.indexOf(current); point(was.slice(i + 1).find((id) => shown.includes(id)) ?? shown[Math.min(Math.max(i, 0), shown.length - 1)] ?? ""); }      // (it went: the one that took its place)
  drawPicked(); drawAround();
}
function point(id: string, follow = true) {
  current = id;
  list.querySelector(".now")?.classList.remove("now");
  $(id)?.classList.add("now");
  list.setAttribute("aria-activedescendant", id);
  if (follow) $(id)?.scrollIntoView({ block: "nearest" });
}
function drawPicked() {
  list.querySelectorAll(".row").forEach((e) => e.setAttribute("aria-selected", String(picked.has(e.id))));
  $("picked").replaceChildren(...(picked.size ? [`${picked.size} selected`, caps("⌘k"), " to change", caps("Escape"), " to clear"] : []));
}

const projects = () => ["", ...[...new Set([...rows.values()].map((r) => r.project))].filter(Boolean).sort((a, b) => a.localeCompare(b)),
  ...(project === "-" || [...rows.values()].some((r) => !r.project && !VIEWS.Closed!.includes(r.status)) ? ["-"] : [])];
const called = (p: string) => p === "" ? "All tickets" : p === "-" ? "No project" : p;
function drawAround() {
  $("where").firstElementChild!.textContent = called(project);
  if ($("here").getAttribute("src") !== (icons[project] ?? "/icon.svg")) $("here").setAttribute("src", icons[project] ?? "/icon.svg");
  $("views").replaceChildren(...Object.keys(VIEWS).map((v) => el("button", { "data-do": `Go to ${v.toLowerCase()}`, "aria-pressed": String(v === view), title: `G then ${v[0]}` }, v)));
  document.body.classList.toggle("one", !!project);
  if (reading()) $("place").textContent = shown.includes(reading()) ? `${shown.indexOf(reading()) + 1} / ${shown.length}` : "";
}

// ---- moving ----
function go(to: { project?: string; view?: string }) {
  if (reading()) back();
  kept = null; picked.clear(); current = "";
  project = to.project ?? project; view = to.view ?? view;
  save("project", project); save("view", view);
  draw(); scroller(list).scrollTop = place = 0; list.focus({ preventScroll: true });
}
function move(by: number) {
  const from = reading() || current, to = shown[Math.min(Math.max(shown.indexOf(from) + by, 0), shown.length - 1)];
  if (!to || to === from) return;
  if (reading()) openTicket(to); else { settle(to); point(to); }
}
/** going on from a ticket that kept its place: now it goes where it belongs */
function settle(next: string) { if (kept && kept.id !== next) { kept = null; current = next; draw(); } }

function openTicket(id: string) {
  if (reading()) history.replaceState(history.state, "", `#${id}`); else history.pushState({ from: "list" }, "", `#${id}`);
  return arrive();
}
function back() {
  if (history.state?.from === "list") history.back();
  history.replaceState(null, "", location.pathname);
  arrive();
}
/** shows what the address says: a ticket, or the list */
async function arrive() {
  const id = reading();
  if (location.hash && !id) say(`There's no ${location.hash.slice(1, 40)}.`);
  const was = document.body.classList.contains("reading");
  if (id && !was) place = scroller(list).scrollTop;
  document.body.classList.toggle("reading", !!id);
  if (id && !was) scroller(page).scrollTop = 0;
  stopEditing();
  if (id) {
    settle(id);
    if (shown.includes(id)) point(id, false);
    drawAround();
    page.focus({ preventScroll: true });
    await show(id);
  } else {
    open = null; document.title = "Fuda";
    list.focus({ preventScroll: true });
    if (was) scroller(list).scrollTop = place;
    if (rows.size) { settle(current); point(current); }
  }
}
addEventListener("popstate", arrive);

// ---- one ticket ----
let asked = 0, editing = "";
async function show(id: string) {
  const mine = ++asked;
  let t: Whole;
  try { t = await server(`/api/ticket/${id}`); } catch (e: any) { say(e.message); return; }
  if (mine !== asked || reading() !== id || JSON.stringify(t) === JSON.stringify(open)) return;
  const same = open?.id === id, unfolded = [...page.querySelectorAll("details")].map((d) => d.open);
  open = t;
  if (!same) for (const key of made.keys()) if (/^(text|said) /.test(key)) made.delete(key);
  document.title = `${id} ${t.title}`;
  if (!editing) lay($("text"), drawText(t));
  drawFacts(t);
  $("count").replaceChildren(...(t.comments.length ? ["Comments", el("span", {}, String(t.comments.length))] : []));
  lay($("said"), t.comments.map((c, i) => keep(`said ${i}`, [id, c], () => el("div", { class: "said" }, el("p", {}, el("b", {}, c.by), when(c.at), ...sentTo(c.told)), markdown(c.html, c.files), ...unsent(c)))));
  if (same) page.querySelectorAll("details").forEach((d, i) => { d.open = unfolded[i] ?? false; });
  else { scroller(page).scrollTop = 0; comment.value = saved(`comment ${id}`); thumbs(comment); $("reply").classList.toggle("full", !!comment.value); drawGoes(); if (comment.value || document.activeElement === comment) askWho(); }
}
function drawText(t: Whole) {
  const links = [...t.links, ...t.backlinks];
  return [el("h1", {}, t.title), keep("text ", [t.id, t.html, t.files], () => markdown(t.html, t.files)),
    ...(links.length ? [el("ul", { class: "links" }, ...links.map((l) => {
      const r = rows.get(l.id);
      return el("li", {}, el("span", {}, l.kind.replace("-", " ")), ...(r ? [mark(r.status)] : []), el("a", { href: `#${l.id}` }, `${l.id}  ${r?.title ?? ""}`));
    }))] : []),
    ...(saved(`edit ${t.id}`) ? [el("p", { class: "note" }, el("button", { class: "plain", "data-do": "Edit" }, "Go on with your unsaved edit", el("kbd", {}, "E")))] : [])];
}
const PROPS: [string, string, (t: Row) => [Node | string, string, boolean]][] = [
  ["Change status", "s", (t) => [mark(t.status), t.status, true]],
  ["Change priority", "p", (t) => [mark(t.priority), t.priority === "None" ? "No priority" : t.priority, t.priority !== "None"]],
  ["Change labels", "l", (t) => [mark("label"), t.labels.join(", ") || "No labels", !!t.labels.length]],
  ["Move to project", "P", (t) => [(t.project && icon(t.project)) || mark("project"), t.project || "No project", !!t.project]],
];
/** what's known about it: in the margin beside the text, and its status at the top too, so the comments still have it in view */
function drawFacts(t: Whole) {
  $("crumb").replaceChildren(mark(t.status), t.project ? `${t.project} › ${t.id}` : t.id);
  $("props").replaceChildren(...drawProps(t));
}
const drawProps = (t: Whole) => [...PROPS.map(([name, key, of]) => {
  const [m, text, some] = of(t);
  return el("button", { "data-do": name, title: name, ...(some ? {} : { class: "empty" }) }, m, el("span", {}, text), caps(key));
}), el("p", {}, el("span", {}, t.by === "from Linear" ? "From Linear" : `By ${t.by}`), el("span", {}, "Created ", when(t.created)), el("span", {}, t.closed ? "Closed " : "Changed ", when(t.closed ?? t.updated)))];

/** what the server made of the Markdown (safe: src/markdown.ts), with the files it names shown, and the tickets as links */
function markdown(html: string, files: Named[]) {
  const e = el("div", { class: "md" }), found: Text[] = [];
  e.innerHTML = html;
  const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) found.push(texts.currentNode as Text);
  const under = new Map<Element, HTMLElement>();
  for (const f of files) {
    const at = [...e.querySelectorAll<HTMLElement>("[data-file]")].find((x) => [x.dataset.file, unescaped(x.dataset.file!)].includes(f.path)) ?? found.find((t) => t.data.includes(f.path))?.parentElement;
    const block = at?.closest("li, td, th, p, h1, h2, h3, h4, h5, h6, summary") ?? e;
    if (!under.has(block)) { const row = el("div", { class: "shown" }); under.set(block, row); if (block === e || block.matches("li, td, th")) block.append(row); else block.after(row); }
    under.get(block)!.append(f.why ? el("p", { class: "note" }, `${f.path} ${f.why}.`) : f.video ? el("video", { src: f.src!, title: f.path, controls: "", preload: "none", ...(f.still ? { poster: f.still } : {}) }) : el("img", { src: f.src!, title: f.path, alt: f.path, loading: "lazy" }));
  }
  for (const t of found.filter((t) => !t.parentElement!.closest("a, pre, code"))) {
    const parts = t.data.split(/\b([A-Z][A-Z0-9]*-[1-9]\d*)\b/);
    if (parts.some((p, i) => i % 2 && rows.has(p))) t.replaceWith(...parts.map((p, i) => i % 2 && rows.has(p) ? el("a", { href: `#${p}`, title: rows.get(p)!.title }, p) : p));
  }
  return e;
}

const unescaped = (s: string) => { try { return decodeURI(s); } catch { return s; } };

// ---- a picture or a video, large ----
const viewBox = $<HTMLDialogElement>("view"), media = () => [...page.querySelectorAll<HTMLImageElement | HTMLVideoElement>(".md img, .md video")];
let large = 0;
function enlarge(n: number) {
  const from = media()[n];
  if (!from) return;
  const big = from.cloneNode() as typeof from;
  if (from instanceof HTMLVideoElement && big instanceof HTMLVideoElement) { from.pause(); big.currentTime = from.currentTime; big.autoplay = true; }
  large = n;
  viewBox.replaceChildren(big);
  if (!viewBox.open) viewBox.showModal();
}
viewBox.onclick = (e) => { if (!(e.target instanceof HTMLVideoElement)) viewBox.close(); };
viewBox.addEventListener("close", () => viewBox.replaceChildren());
/** one that can't be shown after all: in words, with its path. (A video whose picture this browser can't play has a sound, but no width) */
async function sorry(e: Event) {
  const m = e.target;
  if (!(m instanceof HTMLImageElement || m instanceof HTMLVideoElement) || !m.closest(".md, #view") || (e.type !== "error" && !(m instanceof HTMLVideoElement && !m.videoWidth))) return;
  const r = await fetch(m.src, { headers: { range: "bytes=0-0" } }).catch(() => null);
  if (r) m.replaceWith(el("p", { class: "note" }, r.ok ? `This browser can't ${m instanceof HTMLVideoElement ? "play" : "show"} ${m.title || (m as HTMLImageElement).alt}.` : (await r.json()).error));
}
document.addEventListener("error", sorry, true); document.addEventListener("loadedmetadata", sorry, true);

// ---- writing in a ticket ----
/** what a form does when it's sent: once, however often it's asked, and nothing can be typed into it meanwhile */
function onSend(form: HTMLFormElement | HTMLElement, send: () => Promise<unknown>) {
  let busy = false;
  const hold = (on: boolean) => { busy = on; form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((f) => { f.readOnly = on; }); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    hold(true);
    try { await adding; await send(); } catch (err: any) { say(err.message); } finally { hold(false); }           // (what you wrote stays)
  };
}
async function edit() {
  const id = targets()[0]!;
  if (reading() !== id) await openTicket(id); else if (open?.id !== id) await show(id);
  if (open?.id !== id || editing) return;
  const draft: { title: string; body: string; rev: string; from: { title: string; body: string } } = JSON.parse(saved(`edit ${id}`) || "null")
    ?? { title: open.title, body: open.body, rev: open.rev, from: { title: open.title, body: open.body } };
  const mine = (f: "title" | "body") => draft[f] !== draft.from[f];
  /** takes the newest of what you haven't touched. With `all`, what you have touched counts as written over it */
  const catchUp = (now: Whole, all: boolean) => {
    if (all || !mine("body")) draft.rev = now.rev;
    for (const f of ["title", "body"] as const) { const touched = mine(f); if (!touched) draft[f] = now[f]; if (all || !touched) draft.from[f] = now[f]; }
  };
  catchUp(open, false);
  editing = id;
  const title = el("input", { id: "edit-title", "aria-label": "Title" }) as HTMLInputElement, body = el("textarea", { id: "edit-body", "aria-label": "Description" }) as HTMLTextAreaElement;
  title.value = draft.title; body.value = draft.body;
  const note = el("div"), form = el("form", {}, note, title, body, el("footer", {}, el("button", { class: "main" }, "Save", el("kbd", {}, "⌘"), el("kbd", {}, "⏎")), el("button", { class: "plain", type: "button" }, "Discard"), picButton()));
  form.oninput = () => { draft.title = title.value; draft.body = body.value; save(`edit ${id}`, JSON.stringify(draft)); };
  form.querySelector<HTMLElement>(".plain")!.onclick = () => { save(`edit ${id}`, ""); leaveEdit(); };
  onSend(form, async () => {
    const q = { id, ...(mine("title") ? { title: draft.title, was: { title: draft.from.title } } : {}), ...(mine("body") ? { body: draft.body, rev: draft.rev } : {}) };
    try { if (mine("title") || mine("body")) await server("/api/change", q); }
    catch (err: any) {
      if (err.status !== 409) throw err;
      const now: Whole = await server(`/api/ticket/${id}`), titles = mine("title") && now.title !== draft.from.title, bodies = mine("body") && now.rev !== draft.rev;
      catchUp(now, true); title.value = draft.title; body.value = draft.body; save(`edit ${id}`, JSON.stringify(draft));
      return note.replaceChildren(el("p", { class: "note" }, `Someone changed this ${titles && bodies ? "title and description" : titles ? "title" : "description"} while you were writing. Save again to replace it with yours, or copy what you need from theirs:`),
        ...(titles ? [el("p", { class: "note" }, now.title)] : []), ...(bodies ? [el("details", {}, el("summary", {}, "Theirs"), el("pre", {}, now.body))] : []));
    }
    save(`edit ${id}`, ""); leaveEdit(); say(`${id} saved.`);
  });
  $("text").replaceChildren(form); thumbs(body);
  body.focus(); body.setSelectionRange(0, 0); scroller(page).scrollTop = 0;
}
function stopEditing() { editing = ""; }
function leaveEdit() { const id = editing; stopEditing(); open = null; page.focus({ preventScroll: true }); if (id) show(id); }

// ---- who gets a comment, and what became of it (only if the server was started with --tell) ----
let tells = false;
/** who'd get one on this ticket (to: null is nobody), who else could, and why nobody can. `chosen`: by the person, so it stays */
let goes: { id: string; to: string | null; others: string[]; why?: string; chosen?: boolean } | null = null, finding: Promise<unknown> = Promise.resolve();
const goesNow = () => goes?.id === reading() ? goes : null;
function askWho() {
  const id = reading();
  if (!tells || !id || goesNow()?.chosen) return;
  finding = server(`/api/who/${id}`).catch((e) => ({ to: null, others: [], why: e.message })).then((said) => { if (reading() === id && !goesNow()?.chosen) { goes = { id, ...said }; drawGoes(); } });
}
function drawGoes() {
  const g = goesNow();
  $("goes").hidden = !tells;
  $("goes").replaceChildren(el("span", {}, ...(!g ? ["Goes to…"] : g.to ? ["Goes to ", el("b", {}, g.to)] : [g.why ? `Just a note: ${g.why}` : "Just a note"])), caps("⌘j"));
}
async function chooseGoes() {
  comment.focus(); await finding;
  const g = goesNow(), id = reading();
  if (!g) return;
  const to = (to: string | null) => { goes = { id, to, others: able(g).filter((n) => n !== to), chosen: true }; drawGoes(); comment.focus(); };
  menu("Who gets it?", (q) => matching([...able(g).map((n) => ({ label: n, on: n === g.to, run: () => to(n) })), { label: "Just a note", on: !g.to, run: () => to(null) }], q), about());
}
const able = (g: { to: string | null; others: string[] }) => [...(g.to ? [g.to] : []), ...g.others];
comment.onfocus = askWho;
const sentTo = (t?: Told) => !t || t.state === "not sent" ? [] : [el("span", { class: "told" }, `${{ sending: "Sending to", waking: "Waking", sent: "Sent to" }[t.state]} ${t.to}${t.state === "sent" ? "" : "…"}`)];
function unsent(c: Whole["comments"][number]) {
  if (c.told?.state !== "not sent") return [];
  const b = el("button", {}, "Try again"), other = el("button", {}, "Send to…");
  b.onclick = () => again(c.at); other.onclick = () => sendOther(c.at);
  return [el("p", { class: "unsent" }, `Not sent to ${c.told.to} yet: ${c.told.why}.`, ...(tells ? [b, other] : []))];
}
const again = (at: string, to?: string) => { const id = reading(); return server("/api/tell", { id, at, to }).then(() => show(id), (e) => say(e.message)); };
async function sendOther(at: string) {
  try { const g = await server(`/api/who/${reading()}`); menu("Send it to…", (q) => matching(able(g).map((n) => ({ label: n, run: () => again(at, n) })), q), about()); } catch (e: any) { say(e.message); }
}
const lastUnsent = () => open?.comments.findLast((c) => c.told?.state === "not sent")?.at;

comment.oninput = () => { save(`comment ${reading()}`, comment.value); $("reply").classList.toggle("full", !!comment.value); };
onSend($("reply"), async () => {
  const id = reading(), text = comment.value;
  if (!text.trim()) return;
  if (tells && !goesNow()) await finding;
  const to = tells ? goesNow()?.to : null;
  await server("/api/comment", { id, body: text, ...(to ? { to } : {}) });
  save(`comment ${id}`, "");
  if (reading() === id) { comment.value = ""; thumbs(comment); $("reply").classList.remove("full"); page.focus({ preventScroll: true }); await show(id); scroller(page).scrollTop = scroller(page).scrollHeight; }
});

// ---- pictures: each waits at the server until the text that names it is sent, and is then kept with it, as one change ----
const chooser = el("input", { type: "file" }) as HTMLInputElement;
function choose(accept: string, multiple: boolean, then: (files: File[]) => unknown) {
  chooser.accept = accept; chooser.multiple = multiple;
  chooser.onchange = () => { const files = [...chooser.files!]; chooser.value = ""; then(files); };
  chooser.click();
}
const picButton = () => document.querySelector(".pic")!.cloneNode(true);
let adding: Promise<unknown> = Promise.resolve();                 // (sending waits for it)
const base64 = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = () => no(new Error(`${f.name} can't be read.`)); r.readAsDataURL(f); });
/** puts them in what's being written: the new ticket, the description, or else a comment */
function add(files: File[]) {
  const id = reading(), box = newBox.open ? newBody : editing ? $<HTMLTextAreaElement>("edit-body") : comment;
  const there = () => box === newBody ? newBox.open : box.isConnected && reading() === id;
  if (!newBox.open && !id) return say("Open a ticket first, or start a new one, and add the picture there.");
  adding = adding.then(async () => {
    for (const f of files) try {
      if (f.size > 10e6) throw new Error(`${f.name} is ${(f.size / 1e6).toFixed(1)} MB; the most for a picture is 10.`);
      say("Adding the picture…", "", undefined, true);
      const { path } = await server("/api/picture", { name: f.name, data: await base64(f) }), words = f.name.replace(/\.[^.]*$/, "").replace(/[[\]\\\s]+/g, " ").trim();
      if (!there()) throw new Error("The picture wasn't added: you had gone on.");
      const { value, selectionStart: from, selectionEnd: to } = box;
      // (what's pasted is always called image.png)
      box.setRangeText(`${from && value[from - 1] !== "\n" ? "\n\n" : ""}![${!words || words === "image" ? "picture" : words}](${path})\n`, from, to, "end");
      box.dispatchEvent(new Event("input", { bubbles: true })); box.focus();
      say("");
    } catch (e: any) { say(e.message); }
  });
}
/** a project's icon, from any picture; if it has one, it can also go */
function changeIcon(project: string) {
  const send = async (q: object, said: string) => { try { ({ icons } = await server("/api/icon", { project, ...q })); draw(); if (open) drawFacts(open); say(said); } catch (e: any) { say(e.message); } };
  const another = () => choose("image/*,.icns", false, async ([f]) => { if (!f) return; if (f.size > 10e6) return say(`${f.name} is ${(f.size / 1e6).toFixed(1)} MB; the most for a picture is 10.`); send({ name: f.name, data: await base64(f) }, `${project} has a new icon.`); });
  if (!icons[project]) return another();
  menu(`The icon of ${project}…`, (q) => matching([{ label: "Choose another picture…", run: another }, { label: "Remove it", run: () => send({}, `${project} has no icon now.`) }], q));
}
/** the pictures named in what's being written, small, under it */
function thumbs(box: HTMLTextAreaElement) {
  let row = box.nextElementSibling;
  if (!row?.matches(".thumbs")) box.after(row = el("div", { class: "thumbs" }));
  const found = [...box.value.matchAll(/!\[([^\]\n]*)\]\(((?:pasted|files)\/[\w./-]+)\)/g)], now = found.map((m) => m[2]).join(" ");
  if (row.getAttribute("data-of") === now) return;
  row.setAttribute("data-of", now); row.replaceChildren(...found.map((m) => el("img", { src: `/${m[2]}`, alt: m[1]! })));
}
document.addEventListener("input", (e) => { if (e.target instanceof HTMLTextAreaElement) thumbs(e.target); });
/** the files in a paste or a drop. (A table copied from a spreadsheet brings a picture of itself: then it's the text that's meant) */
const filesIn = (d: DataTransfer | null) => !d || (d.types.includes("text/plain") && d.types.includes("text/html")) ? [] : [...d.files];
document.addEventListener("paste", (e) => { const files = filesIn(e.clipboardData); if (files.length && !menuBox.open) { e.preventDefault(); add(files); } });
document.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
document.addEventListener("drop", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); add([...e.dataTransfer.files]); } });
// (Safari takes the focus from what you're writing when a button is pressed, and the comment's buttons would go with it)
document.addEventListener("mousedown", (e) => { if ((e.target as Element).closest(".pic, #goes")) e.preventDefault(); });

// ---- changing tickets: on the screen at once, then in the file; and ⌘Z takes it back ----
const undos: { text: string; of: string; run: () => Promise<unknown> }[] = [];
type Fields = Partial<Pick<Row, "status" | "priority" | "project" | "labels">>;
/** each ticket with its new fields, and what to ask the server for */
async function change(what: { id: string; to: Fields; path: string; q: object; back: object }[], said: string, undoing = false) {
  what = what.filter(({ id, to }) => Object.entries(to).some(([k, v]) => String((rows.get(id) as any)?.[k]) !== String(v)));
  if (!what.length) return;
  const old = what.map(({ id }) => rows.get(id)!);
  if (reading()) kept ??= rows.get(reading())!;
  for (const { id, to } of what) rows.set(id, { ...rows.get(id)!, ...to });
  if (!undoing) undos.push({ text: said, of: what[0]!.id, run: () => {
    // (it says what you had left there, and the server refuses if a session has changed it since: this page may not know)
    return change(what.map(({ id, to, path, q, back }, i) => ({ id, path, q: path === "/api/change" ? { ...back, was: to } : back, back: q, to: Object.fromEntries(Object.keys(to).map((k) => [k, (old[i] as any)[k]])) })), "", true);
  } });
  draw();
  if (open && what.some((w) => w.id === open!.id)) { Object.assign(open, rows.get(open.id)); drawFacts(open); }
  if (!undoing) say(`${plural(what.map((w) => w.id))}: ${said}`, "Undo", undo);
  const stay: string[] = [];
  let wrong = "";
  for (const w of what) try { rows.set(w.id, (await server(w.path, { id: w.id, ...w.q })).row); }
    catch (e: any) { if (e.status === 409) stay.push(w.id); else { wrong = e.message; break; } }
  if (!stay.length && !wrong) return;
  say(wrong || `${plural(stay)} changed since, so ${stay.length === 1 ? "it stays as it is" : "they stay as they are"}.`);
  await load().then(() => { draw(); if (reading()) show(reading()); }, () => {});
}
const set = (ids: string[], to: Fields, said: string) => change(ids.map((id) => ({ id, to, path: "/api/change", q: to, back: Object.fromEntries(Object.keys(to).map((k) => [k, (rows.get(id) as any)[k]])) })), said);
const label = (ids: string[], name: string, on: boolean) => change(ids.map((id) => {
  const had = rows.get(id)!.labels;
  return { id, to: { labels: on ? [...new Set([...had, name])] : had.filter((l) => l !== name) }, path: "/api/label", q: { label: name, on }, back: { label: name, on: !on } };
}), `${name} ${on ? "added" : "removed"}`);
async function undo() { const last = undos.pop(); if (!last) return say("Nothing to undo."); say(`Undone: ${last.text}`); const saving = last.run(); if (!reading() && shown.includes(last.of)) point(last.of); await saving; }

// ---- the menu: one box for every choice ----
interface Item { label: string; mark?: Node; note?: string; keys?: string; at?: string; on?: boolean; stay?: boolean; run: () => unknown }
type Items = (q: string) => Item[] | Promise<Item[]>;
let items: Items = () => [], choices: Item[] = [], at = 0, turn = 0;
const fold = (s: string) => s.normalize("NFC").toLowerCase();
const matching = (all: Item[], q: string) => all.filter((i) => fold(q).split(/\s+/).every((w) => fold(i.label).includes(w)));
function menu(placeholder: string, from: Items, about = "", query = "") {
  items = from; at = 0; choices = [];
  ask.placeholder = placeholder; ask.setAttribute("aria-label", placeholder); ask.value = query; $("about").textContent = about;
  if (!menuBox.open) menuBox.showModal();
  ask.focus(); ask.select(); fill();
}
async function fill(stay = false) {
  const mine = ++turn, q = ask.value.trim();
  let got: Item[];
  try { got = await items(q); } catch (e: any) { say(e.message); return; }
  if (mine !== turn) return;
  choices = got.slice(0, 80);
  at = stay ? Math.min(at, Math.max(choices.length - 1, 0)) : q ? 0 : Math.max(choices.findIndex((c) => c.on && !c.stay), 0);
  const marks = choices.some((c) => c.mark);
  $("choices").classList.toggle("bare", !marks);
  $("choices").replaceChildren(...(choices.length ? choices.map((c, i) => el("div", { class: "item", id: `choice-${i}`, role: "option" },
    ...(marks ? [c.mark ?? el("i")] : []), el("span", {}, c.label), c.on ? el("span", { class: "at" }, "✓") : c.at ? el("span", { class: "at" }, c.at) : caps(c.keys ?? ""), ...(c.note ? [el("small", {}, c.note)] : []))) : [el("p", {}, q ? `Nothing matches “${q}”.` : "Nothing here.")]));
  aim(at);
}
function aim(i: number, follow = true) {
  at = i;
  $("choices").querySelectorAll(".item").forEach((e, n) => e.setAttribute("aria-selected", String(n === at)));
  ask.setAttribute("aria-activedescendant", `choice-${at}`);
  if (follow) $(`choice-${at}`)?.scrollIntoView({ block: "nearest" });
}
function take(c = choices[at]) {
  if (!c) return;
  if (!c.stay) menuBox.close();
  c.run();
  if (c.stay) { if (ask.value) { ask.value = ""; at = 0; } fill(true); }
}
ask.oninput = () => fill();
$("choices").onpointermove = (e) => { const i = [...$("choices").children].indexOf((e.target as Element).closest(".item")!); if (i >= 0 && i !== at && (e.movementX || e.movementY)) aim(i, false); };
$("choices").onclick = (e) => { const i = [...$("choices").children].indexOf((e.target as Element).closest(".item")!); if (i >= 0) take(choices[i]); };
for (const box of [menuBox, newBox, viewBox]) {
  if (box !== viewBox) box.onclick = (e) => { if (e.target === box) box.close(); };
  box.addEventListener("close", () => { if (document.activeElement === document.body) (reading() ? page : list).focus({ preventScroll: true }); });
}

const about = () => { const ids = targets(); return ids.length === 1 ? `${ids[0]}  ${rows.get(ids[0]!)!.title}` : ids.length ? plural(ids) : ""; };
const names = (of: (r: Row) => string[]) => { const n = new Map<string, number>(); for (const r of rows.values()) for (const x of of(r)) if (x) n.set(x, (n.get(x) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([x]) => x); };
const withNew = (all: Item[], q: string, make: (name: string) => Item) => [...matching(all, q), ...(q && !all.some((i) => fold(i.label) === fold(q)) ? [make(q)] : [])];
const chooseStatus = (now: string, then: (s: string) => unknown, of = "") => menu("Change status to…", (q) => matching(STATUSES.map((s, i) => ({ label: s, mark: mark(s), keys: String(i + 1), on: s === now, run: () => then(s) })), q), of);
const choosePriority = (now: string, then: (p: string) => unknown, of = "") => menu("Change priority to…", (q) => matching(PRIORITIES.map((p, i) => ({ label: p === "None" ? "No priority" : p, mark: mark(p), keys: String((i + 1) % 5), on: p === now, run: () => then(p) })), q), of);
const chooseProject = (now: string, then: (p: string) => unknown, of = "") => menu("Move to project…", (q) => withNew([...names((r) => [r.project]), ""].map((p) => ({ label: p || "No project", mark: p ? icon(p) : undefined, on: p === now, run: () => then(p) })), q, (p) => ({ label: `New project “${p}”`, run: () => then(p) })), of);
const chooseLabels = (has: (l: string) => boolean, then: (l: string, on: boolean) => unknown, of = "", more: () => string[] = () => []) => menu("Add or remove labels…", (q) => withNew([...new Set([...names((r) => r.labels), ...more()])].map((l) => ({ label: l, on: has(l), stay: true, run: () => then(l, !has(l)) })), q, (l) => ({ label: `New label “${l}”`, stay: true, run: () => then(l, true) })), of);

/** tickets, found by the server: every word must be there, in any project, open or closed */
async function find(q: string, run: (id: string) => unknown): Promise<Item[]> {
  const item = (r: Row, note = ""): Item => ({ label: r.title, mark: mark(r.status), at: r.id, note, run: () => run(r.id) });
  if (!q) return [...rows.values()].sort((a, b) => (a.updated < b.updated ? 1 : -1)).slice(0, 12).map((r) => item(r));
  const hits: { id: string; match: string }[] = await server(`/api/search?q=${encodeURIComponent(q)}`);
  const exact = [...rows.values()].filter((r) => /^\d+$/.test(q) ? r.id.endsWith(`-${q}`) : r.id === q.toUpperCase());        // (a number: that ticket first)
  return [...exact.map((r) => item(r)), ...hits.filter((h) => rows.has(h.id) && !exact.some((r) => r.id === h.id)).map((h) => item(rows.get(h.id)!, h.match))];
}
let lastSearch = "";
const search = () => menu("Search every ticket…", (q) => { lastSearch = q; return find(q, openTicket); }, "", lastSearch);
function link() {
  const id = targets()[0]!;
  menu("How is it linked?", (q) => matching([["blocks", "Blocks"], ["blocked-by", "Blocked by"], ["child-of", "Child of"], ["parent-of", "Parent of"], ["related", "Related to"], ["duplicates", "Duplicate of"]].map(([kind, name]) => ({
    label: `${name}…`, run: () => menu(`${name}…`, (q) => find(q, (to) => linked({ id, kind, to }, `${id} linked to ${to}.`)), about()) })), q), about());
}
const unlink = () => { const t = open!; menu("Remove which link?", (q) => matching([...t.links, ...t.backlinks].map((l) => ({ label: `${l.kind.replace("-", " ")} ${l.id} ${rows.get(l.id)?.title ?? ""}`, run: () => linked({ id: t.id, kind: l.kind, to: l.id, remove: true }, `${t.id} no longer linked to ${l.id}.`) })), q), about()); };
const linked = (q: object, said: string) => server("/api/link", q).then(() => { say(said); if (reading()) show(reading()); }, (e) => say(e.message));

// ---- a new ticket ----
let fresh = { title: "", body: "", status: "Todo", priority: "None", project: "", labels: [] as string[] };
const newTitle = $<HTMLInputElement>("new-title"), newBody = $<HTMLTextAreaElement>("new-body");
function newTicket() {
  fresh = JSON.parse(saved("new") || "null") ?? { title: "", body: "", status: view === "Backlog" ? "Backlog" : "Todo", priority: "None", project: project === "-" ? "" : project, labels: [] };
  newTitle.value = fresh.title; newBody.value = fresh.body; thumbs(newBody);
  drawNew(); newBox.showModal(); newTitle.focus();
}
function drawNew(focus = "") {
  if (newBox.open) save("new", fresh.title || fresh.body ? JSON.stringify(fresh) : "");
  $("new-props").replaceChildren(...PROPS.map(([name, , of]) => { const [m, text] = of(fresh as unknown as Row); return el("button", { type: "button", "data-new": name }, ...(m instanceof Element ? [m] : []), text); }));
  if (focus) $("new-props").querySelector<HTMLElement>(`[data-new="${focus}"]`)?.focus();
}
$("new-props").onclick = (e) => {
  const name = (e.target as Element).closest<HTMLElement>("[data-new]")?.dataset.new, put = (to: Partial<typeof fresh>) => { Object.assign(fresh, to); drawNew(menuBox.open ? "" : name); };
  if (name === "Change status") chooseStatus(fresh.status, (status) => put({ status }));
  if (name === "Change priority") choosePriority(fresh.priority, (priority) => put({ priority }));
  if (name === "Move to project") chooseProject(fresh.project, (project) => put({ project }));
  if (name === "Change labels") chooseLabels((l) => fresh.labels.includes(l), (l, on) => put({ labels: on ? [...fresh.labels, l] : fresh.labels.filter((x) => x !== l) }), "", () => fresh.labels);
};
newTitle.oninput = newBody.oninput = () => { fresh.title = newTitle.value; fresh.body = newBody.value; drawNew(); };
newTitle.onkeydown = (e) => { if (e.key === "Enter" && !e.metaKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); newBody.focus(); } };
newBox.addEventListener("close", () => { if (saved("new")) say("Not filed yet. C brings back what you wrote."); });
onSend(newBox.querySelector("form")!, async () => {
  if (!fresh.title.trim()) { newTitle.focus(); return; }
  const { row } = await server("/api/new", fresh);
  save("new", ""); newBox.close();
  rows.set(row.id, row); draw();
  if (shown.includes(row.id) && !reading()) point(row.id);
  say(`${row.id} filed.`, "Open", () => openTicket(row.id));
});

// ---- everything it can do ----
interface Command { name: string; key: string; on?: () => unknown; run: () => unknown }
const some = () => targets().length > 0, listed = () => !reading() && !!current;
const first = () => rows.get(targets()[0]!)!;
const COMMANDS: Command[] = [
  { name: "Open ticket", key: "Enter", on: listed, run: () => openTicket(current) },
  { name: "Change status", key: "s", on: some, run: () => { const ids = targets(); chooseStatus(one() ? first().status : "", (status) => set(ids, { status }, status), about()); } },
  { name: "Change priority", key: "p", on: some, run: () => { const ids = targets(); choosePriority(one() ? first().priority : "", (priority) => set(ids, { priority }, priority === "None" ? "no priority" : priority), about()); } },
  { name: "Change labels", key: "l", on: some, run: () => { const ids = targets(); chooseLabels((l) => ids.every((id) => rows.get(id)!.labels.includes(l)), (l, on) => label(ids, l, on), about()); } },
  { name: "Move to project", key: "P", on: some, run: () => { const ids = targets(); chooseProject(one() ? first().project : "-", (project) => set(ids, { project }, project || "no project"), about()); } },
  { name: "Comment", key: "m", on: one, run: async () => { if (!reading()) await openTicket(targets()[0]!); comment.focus(); } },
  { name: "Choose who gets the comment", key: "⌘j", on: () => tells && reading() && !editing, run: chooseGoes },
  { name: "Try sending the comment again", key: "", on: () => tells && reading() && lastUnsent(), run: () => again(lastUnsent()!) },
  { name: "Send the comment to someone else", key: "", on: () => tells && reading() && lastUnsent(), run: () => sendOther(lastUnsent()!) },
  { name: "Edit", key: "e", on: one, run: edit },
  { name: "Add a picture", key: "i", on: () => newBox.open || one(), run: async () => { if (!newBox.open && !reading()) await openTicket(targets()[0]!); choose("image/png,image/jpeg,image/gif,image/webp", true, add); } },
  { name: "View pictures and videos", key: "v", on: () => reading() && media().length, run: () => enlarge(0) },
  { name: "Link to another ticket", key: "r", on: one, run: link },
  { name: "Remove a link", key: "", on: () => reading() && open && open.links.length + open.backlinks.length, run: unlink },
  { name: "Select", key: "x", on: listed, run: () => { if (!picked.delete(current)) picked.add(current); drawPicked(); } },
  { name: "Copy number", key: "⌘.", on: some, run: () => { const ids = targets().join(" "); navigator.clipboard.writeText(ids).then(() => say(`${ids} copied.`), () => say("The browser didn't allow copying.")); } },
  { name: "Undo", key: "⌘z", on: () => undos.length, run: undo },
  { name: "New ticket", key: "c", run: newTicket },
  { name: "Search", key: "/", run: search },
  { name: "Next ticket", key: "j", run: () => move(1) },
  { name: "Previous ticket", key: "k", run: () => move(-1) },
  { name: "Go to active", key: "g a", run: () => go({ view: "Active" }) },
  { name: "Go to backlog", key: "g b", run: () => go({ view: "Backlog" }) },
  { name: "Go to closed", key: "g c", run: () => go({ view: "Closed" }) },
  { name: "Go to project", key: "g p", run: () => menu("Go to project…", (q) => matching(projects().map((p, i) => ({ label: called(p), mark: icon(p), on: p === project, keys: String(i + 1), run: () => go({ project: p }) })), q)) },
  { name: "Change a project's icon", key: "", on: () => names((r) => [r.project]).length, run: () => { const p = reading() ? first().project : project === "-" ? "" : project; if (p) changeIcon(p); else menu("Whose icon?", (q) => matching(names((r) => [r.project]).map((p) => ({ label: p, mark: icon(p), run: () => changeIcon(p) })), q)); } },
  { name: "Back", key: "Escape", on: () => reading() || picked.size, run: () => { if (reading()) back(); else { picked.clear(); drawPicked(); } } },
  { name: "Commands", key: "⌘k", run: () => menu("Type a command, or find a ticket…", async (q) => [
    ...matching(COMMANDS.filter((c) => c.name !== "Commands" && (!c.on || c.on())).map((c) => ({ label: c.name, keys: c.key, run: c.run })), q), ...(q.length > 1 ? await find(q, openTicket) : [])], about()) },
];
const run = (c?: Command) => { if (c && (!c.on || c.on())) c.run(); };

document.onclick = (e) => {
  const at = e.target as Element, name = at.closest<HTMLElement>("[data-do]")?.dataset.do, row = at.closest(".row");
  if (name) run(COMMANDS.find((c) => c.name === name));
  else if (at.matches(".md img") && !at.closest("a")) enlarge(media().indexOf(at as HTMLImageElement));
  else if (row && !e.metaKey && !e.shiftKey) { e.preventDefault(); openTicket(row.id); }
};
list.onpointermove = (e) => { const id = (e.target as Element).closest(".row")?.id; if (id && id !== current && e.pointerType === "mouse" && (e.movementX || e.movementY)) point(id, false); };

let before = "", beforeAt = 0;
addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey) return;            // (choosing a Chinese character isn't a command)
  const on = document.activeElement as HTMLElement | null, writing = on?.matches("textarea, input");
  if (menuBox.open) {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0, quick = !ask.value && /^\d$/.test(e.key) ? choices.find((c) => c.keys === e.key) : undefined;
    if (step && choices.length) aim((at + step + choices.length) % choices.length);
    else if (e.key === "Enter") take(); else if (quick) take(quick);
    else if (e.metaKey && e.key === "k") menuBox.close(); else return;
    return e.preventDefault();
  }
  if (viewBox.open) {
    // (in a video, the arrows are its own)
    const by = e.key === "j" || (e.key === "ArrowRight" && !viewBox.querySelector("video")) ? 1 : e.key === "k" || (e.key === "ArrowLeft" && !viewBox.querySelector("video")) ? -1 : 0;
    if (by) { e.preventDefault(); enlarge(large + by); }
    return;
  }
  if (e.metaKey && e.key === "Enter") { const form = on?.closest("form"); if (form) { e.preventDefault(); form.requestSubmit(); } return; }
  if (newBox.open) return;
  if (writing && !(e.metaKey && (e.key === "k" || (e.key === "j" && on === comment)))) {
    if (e.key === "Escape") { e.preventDefault(); if (editing) leaveEdit(); else page.focus({ preventScroll: true }); }
    return;
  }
  if (e.key === "Enter" && on?.closest("a, button, summary")) return;                     // (it presses what's focused)
  if (reading() && /^(Arrow|Page|Home|End| )/.test(e.key)) return;                        // (these scroll the ticket)
  // (with a Chinese keyboard on, J gives ㄨ: then it's the key itself that counts)
  let key = e.key.length > 1 || /^[ -~]$/.test(e.key) ? e.key : e.code === "Slash" ? "/" : e.code.replace(/^(Key|Digit)/, "")[e.shiftKey ? "toUpperCase" : "toLowerCase"]();
  if (e.metaKey) key = `⌘${key}`;
  key = { ArrowDown: "j", ArrowUp: "k", "?": "⌘k" }[key] ?? key;
  if (before && Date.now() - beforeAt < 1500) key = `${before} ${key}`;
  before = "";
  if (key === "g") { before = key; beforeAt = Date.now(); return; }
  const c = COMMANDS.find((c) => c.key === key), to = /^[1-9]$/.test(key) ? projects()[Number(key) - 1] : undefined;
  if (c) run(c); else if (to !== undefined) go({ project: to }); else if (key === "Home" || key === "End") point((key === "Home" ? shown[0] : shown.at(-1)) ?? ""); else return;
  e.preventDefault();
});

// ---- the server ----
async function server(path: string, q?: object) {
  let r: Response;
  try { r = await fetch(path, q && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(q) }); } catch { throw new Error("Fuda's server isn't answering. What you wrote is kept here."); }
  const said = await r.json().catch(() => ({ error: `The server said ${r.status}.` }));
  if (!r.ok) throw Object.assign(new Error(said.error), { status: r.status });
  if (said.warnings?.length) say(said.warnings.join(" "));
  return said;
}
let quiet: ReturnType<typeof setTimeout>;
function say(text: string, does = "", act?: () => unknown, stay = false) {
  clearTimeout(quiet);
  const b = does ? el("button", {}, does) : "";
  if (b) b.onclick = () => { $("word").replaceChildren(); act!(); };
  // (over an open dialog, a message must be in it to be seen)
  (newBox.open ? newBox : document.body).append($("word"));
  $("word").replaceChildren(...(text ? [text, b].filter(Boolean) as Node[] : []));
  if (!stay) quiet = setTimeout(() => $("word").replaceChildren(), 5000);
}
async function load() {
  const all = await server("/api/tickets"), had = new Map(rows);
  rows.clear();
  for (const r of all.tickets as Row[]) { const h = had.get(r.id); rows.set(r.id, h && h.updated > r.updated ? h : r); }      // (a change can overtake the list)
  broken = all.unreadable; tells = all.tells; icons = all.icons;
}
let lost = false;
function listen() {
  const events = new EventSource("/api/events");
  // (the list again, now that it's listening: what changed before this moment, nobody told this page)
  events.onopen = async () => { try { await load(); if (lost) say(""); lost = false; draw(); if (reading()) show(reading()); } catch {} };
  events.onmessage = (e) => {
    const { changed, gone, unreadable, unsent, icons: pictures } = JSON.parse(e.data) as { changed: Row[]; gone: string[]; unreadable: typeof broken; unsent?: string; icons?: typeof icons };
    const id = reading() || current, was = rows.get(id);
    for (const r of changed) rows.set(r.id, r);
    for (const id of gone) rows.delete(id);
    broken = unreadable; icons = pictures ?? icons;
    const now = rows.get(id);
    if (was && now && kept?.id !== id && (was.status !== now.status || was.priority !== now.priority || was.project !== now.project)) kept = was;
    draw();
    if (unsent && unsent !== reading()) say(`Your comment on ${unsent} isn't sent yet.`, "Open", () => openTicket(unsent), true);
    if (reading()) show(reading());                 // (its links may have changed, even when it hasn't)
  };
  events.onerror = () => {
    lost = true;
    say("Not connected. Trying again…", "", undefined, true);
    if (events.readyState === EventSource.CLOSED) setTimeout(listen, 3000);
  };
}
try {
  await load();
  if (!projects().includes(project)) project = "";
  draw();
  await arrive();
} catch (e: any) { lost = true; say(e.message, "", undefined, true); }
listen();
