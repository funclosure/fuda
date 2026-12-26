// The page itself, in the WebKit that comes with macOS: real keys, and then what the files say.
// Each step waits for what it expects, up to a limit, so a busy Mac only makes it slower.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { serve } from "../src/serve.ts";
import { emptyFolder, png, scratch } from "./scratch.ts";

setDefaultTimeout(60_000);
const s = scratch(), folder = emptyFolder(), asked: string[] = [];             // (the person's home folder, and which of its files were asked for)
let server: Awaited<ReturnType<typeof serve>>, view: any, slow = 0, late = 0, deaf = false;       // (a slow link, one that starts to hear late, and one that hears of no changes)
const js = (x: string) => view.evaluate(x);
const press = async (...keys: string[]) => { for (const k of keys) await view.press(k.replace("⌘", ""), { modifiers: k.startsWith("⌘") ? ["Meta"] : [] }); };
/** waits until it gives what's expected; if it never does, fails showing what it gave */
async function until(what: () => unknown, wanted: unknown) {
  let got: unknown;
  for (const end = Date.now() + 15_000; Date.now() < end; await Bun.sleep(20)) if (Bun.deepEquals(got = await what(), wanted)) return;
  expect(got).toEqual(wanted);
}
const now = () => js("document.querySelector('.now')?.id"), text = (at: string) => js(`document.querySelector(${JSON.stringify(at)})?.textContent`);
const says = (at: string, words: string) => until(async () => String(await text(at)).includes(words), true);
const file = (id: string) => s.store.read(id), rex = (id: string, to: object) => { s.store.change(id, "Max", (t) => { Object.assign(t, to); return "x"; }); };
const known = async () => (await (await fetch(server.url + "/api/tickets")).json()).tickets.map((t: any) => t.updated);
const visit = async (hash = "") => { await until(known, s.store.all().tickets.map((t) => t.updated)); await view.navigate("about:blank"); await view.navigate(server.url + hash); await until(() => js("!!document.querySelector('.row')"), true); };
const read = async (id: string) => { await visit(`/#${id}`); await until(() => text("#text h1"), file(id).title); };
const type = (at: string, words: string) => js(`(() => { const e = document.querySelector(${JSON.stringify(at)}); e.value = ${JSON.stringify(words)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
const send = (form: string, times = 1) => js(`Array.from({ length: ${times} }, () => document.querySelector(${JSON.stringify(form)}).requestSubmit()).length`);
const editing = (yes: boolean) => until(() => js("!!document.querySelector('#text form')"), yes);

beforeAll(async () => {
  s.store.create({ title: "One", status: "In Review", project: "Home", body: "See FUN-2.\n\n<img src=x onerror=\"window.bad=1\">" }, "Robin");
  s.store.create({ title: "Two", status: "Todo", project: "Home" }, "Robin");
  s.store.create({ title: "Three", status: "Backlog", project: "Shop" }, "Robin");
  fs.mkdirSync(folder);
  server = await serve(s.store, { port: 0, by: "Alex", home: folder, guard: async (r) => {
    if (r.url.includes("/named/")) asked.push(new URL(r.url).pathname);
    if (slow && r.method === "POST") await Bun.sleep(slow);
    if (late && r.url.endsWith("/api/events")) await Bun.sleep(late);
    return deaf && r.url.endsWith("/api/events") ? new Response(null, { status: 503 }) : null;
  } });
  view = new (Bun as any).WebView({ width: 1200, height: 800 });
  await visit();
});
afterAll(async () => { view?.close(); await server?.stop(); });

test("a status changes by keys, in the file under the page's name, and ⌘Z takes it back", async () => {
  await until(now, "FUN-1");
  await press("s", "5");
  await until(() => file("FUN-1").status, "Done");
  await until(now, "FUN-2");
  await until(() => s.git("log", "-1", "--format=%an %s"), "Alex FUN-1 In Review → Done");
  await press("⌘z");
  await until(() => file("FUN-1").status, "In Review");
  await until(now, "FUN-1");
});
test("undo leaves alone what a session changed since", async () => {
  await press("s", "3");
  await until(() => file("FUN-1").status, "In Progress");
  rex("FUN-1", { status: "Canceled" });
  await press("⌘z");
  await says("#word", "changed since");
  expect(file("FUN-1").status).toBe("Canceled");
});
test("a page that has heard nothing for a while can't undo over a session's later change", async () => {
  rex("FUN-1", { status: "In Review" });
  deaf = true;
  await visit(); await until(now, "FUN-1");
  await press("s", "3");
  await until(() => file("FUN-1").status, "In Progress");
  rex("FUN-1", { status: "Done" });
  await press("⌘z");
  await says("#word", "changed since");
  expect(file("FUN-1").status).toBe("Done");
  deaf = false;
  rex("FUN-1", { status: "In Review" });
});
test("a change that lands while the page is still opening isn't missed", async () => {
  late = 700;
  await visit();
  rex("FUN-2", { title: "Two, renamed" });
  await until(() => text("#FUN-2 b"), "Two, renamed");
  late = 0;
  rex("FUN-2", { title: "Two" });
});
test("several at once: x, then a priority for all of them", async () => {
  await visit(); await until(now, "FUN-1");
  await press("x", "j", "x");
  await says("#picked", "2 selected");
  await press("p", "2");
  await until(() => ["FUN-1", "FUN-2"].map((id) => file(id).priority), ["High", "High"]);
});
test("a ticket opens on its own, names link, and nothing in it runs", async () => {
  await js("document.getElementById('FUN-1').click()");
  await until(() => text("#text h1"), "One");
  expect(await js("document.querySelector('.md a').getAttribute('href')")).toBe("#FUN-2");
  expect(await js("window.bad ?? 0")).toBe(0);
  await press("j");
  await until(() => text("#text h1"), "Two");
});
test("a session's change to the ticket being read shows, and it keeps its place", async () => {
  await until(() => text("#place"), "2 / 2");
  rex("FUN-2", { status: "Done", body: "Fixed." });
  await says("#text .md", "Fixed.");
  expect(await text("#place")).toBe("2 / 2");
  await press("k");
  await until(() => text("#place"), "1 / 1");
});
test("words aren't lost: a comment and a new ticket not sent yet are still there after a reload", async () => {
  await read("FUN-1");
  await press("m"); await view.type("half a thought");
  await read("FUN-1");
  await until(() => js("document.getElementById('comment').value"), "half a thought");
  await send("#reply");
  await until(() => file("FUN-1").comments.map((c) => [c.by, c.body]), [["Alex", "half a thought"]]);
  await until(() => js("document.getElementById('comment').value"), "");
  await press("c"); await view.type("修好書桌的燈");
  await js("document.getElementById('new').close()"); await press("c");
  await until(() => js("document.getElementById('new-title').value"), "修好書桌的燈");
  await send("#new form");
  await until(() => s.store.all().tickets.filter((t) => t.title === "修好書桌的燈").map((t) => t.by), ["Alex"]);
  await until(() => js("document.getElementById('new').open"), false);
});
test("a description someone else changed isn't written over without a word", async () => {
  await read("FUN-1");
  await press("e"); await editing(true);
  await type("#edit-body", "Mine."); rex("FUN-1", { body: "Max's." });
  await send("#text form");
  await says("#text form", "Someone changed this description");
  expect(file("FUN-1").body).toBe("Max's.");
  await send("#text form"); await editing(false);
  expect(file("FUN-1").body).toBe("Mine.");
});
test("saving a description leaves a title someone else changed meanwhile, and a title changed on both sides is a clash", async () => {
  await press("e"); await editing(true);
  rex("FUN-1", { title: "Max's" });
  await type("#edit-body", "Mine again."); await send("#text form"); await editing(false);
  expect(file("FUN-1")).toMatchObject({ title: "Max's", body: "Mine again." });
  await until(() => text("#text h1"), "Max's");
  await press("e"); await editing(true);
  rex("FUN-1", { title: "Max's second", body: "Max's words." });
  await type("#edit-title", "My title"); await send("#text form");
  await says("#text form", "Max's second");
  expect(file("FUN-1").title).toBe("Max's second");
  await send("#text form"); await editing(false);
  expect(file("FUN-1")).toMatchObject({ title: "My title", body: "Max's words." });          // (and the words I never touched are Max's)
});
test("sent three times on a slow link is still one comment, and one ticket", async () => {
  slow = 300;
  const count = () => s.store.all().tickets.flatMap((t) => [t.title, ...t.comments.map((c) => c.body)]).filter((x) => x === "once").length;
  await type("#comment", "once"); await send("#reply", 3);
  await until(count, 1); await until(() => js("document.getElementById('comment').value"), "");
  await press("c"); await type("#new-title", "once"); await send("#new form", 3);
  await until(count, 2); await until(() => js("document.getElementById('new').open"), false);
  await Bun.sleep(900);                          // (time for a second one to land, if there were any)
  slow = 0;
  expect(count()).toBe(2);
});

/** pastes or drops a file, as the browser hands it over */
const hand = (how: "paste" | "drop", name: string, type = "image/png", also: string[] = []) => js(`(() => {
  const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob("${png().toString("base64")}"), (c) => c.charCodeAt(0))], ${JSON.stringify(name)}, { type: "${type}" }));
  for (const t of ${JSON.stringify(also)}) d.setData(t, "a table");
  const e = new Event("${how}", { bubbles: true, cancelable: true }); Object.defineProperty(e, "${how === "paste" ? "clipboardData" : "dataTransfer"}", { value: d });
  return !(document.activeElement ?? document.body).dispatchEvent(e);
})()`);
const box = (id: string) => js(`document.getElementById("${id}").value`), small = (form: string) => js(`[...document.querySelectorAll("${form} .thumbs img")].filter((i) => i.naturalWidth).length`);
test("a pasted picture goes into the comment, shows small, and is kept when it's sent; a table stays a table", async () => {
  await read("FUN-2");
  await press("m"); await type("#comment", "Look:");
  expect(await hand("paste", "image.png", "image/png", ["text/plain", "text/html"])).toBe(false);
  expect(await hand("paste", "image.png")).toBe(true);
  await until(async () => /^Look:\n\n!\[picture\]\(pasted\/[0-9a-f]{16}\.png\)\n$/.test(await box("comment")), true);
  await until(() => small("#reply"), 1);
  await read("FUN-2");                                                         // (it's still there when the page is opened again)
  await until(() => small("#reply"), 1);
  await send("#reply");
  await until(() => file("FUN-2").comments.map((c) => c.body), ["Look:\n\n![picture](files/FUN-2/picture.png)"]);
  await until(() => js("[...document.querySelectorAll('#said img')].filter((i) => i.naturalWidth).length"), 1);
  await until(() => small("#reply"), 0);
});
test("a dropped picture goes into the new ticket or the description that's being written, and sending waits for it", async () => {
  slow = 300;
  await press("c"); await until(() => js("document.getElementById('new').open"), true); await type("#new-title", "With a picture");
  expect(await hand("drop", "The garden gate.png")).toBe(true); await send("#new form");
  await until(() => s.store.all().tickets.filter((t) => t.title === "With a picture").map((t) => t.body.replace(t.id, "it")), ["![The garden gate](files/it/the-garden-gate.png)"]);
  slow = 0;
  await until(() => js("document.getElementById('new').open"), false);
  await read("FUN-3"); await press("e"); await editing(true);
  await hand("drop", "gate.png"); await until(() => small("#text form"), 1);
  await send("#text form"); await editing(false);
  expect(file("FUN-3").body).toBe("![gate](files/FUN-3/gate.png)");
});
test("a file that isn't a picture is refused in words, and one that comes when you've gone on isn't put elsewhere", async () => {
  await read("FUN-3"); await press("m");
  slow = 300; await hand("drop", "late.png"); await js("document.activeElement.blur()"); await press("j", "k", "Escape");
  await says("#word", "you had gone on"); slow = 0;
  await read("FUN-3"); expect(await box("comment")).toBe("");
  await js(`(() => { const d = new DataTransfer(); d.items.add(new File(["%PDF"], "plan.pdf", { type: "application/pdf" })); const e = new Event("drop", { bubbles: true, cancelable: true }); Object.defineProperty(e, "dataTransfer", { value: d }); document.body.dispatchEvent(e); })()`);
  await says("#word", "isn't a picture");
  expect(await box("comment")).toBe("");
});

const shown = (what: string) => js(`document.querySelectorAll("#ticket .shown ${what}").length`), note = () => js("[...document.querySelectorAll('#ticket .shown .note')].map((e) => e.textContent)");
test("a video a ticket names has a player: nothing is asked for before Play, it seeks, and plays on while a session comments", async () => {
  fs.copyFileSync(join(import.meta.dir, "clip.mp4"), join(folder, "clip.mp4")); fs.writeFileSync(join(folder, "a.png"), png());
  rex("FUN-2", { body: "To look at: `~/clip.mp4` here, and ~/gone.mov.\n\n- `~/a.png`", comments: [] });
  asked.length = 0;
  await read("FUN-2");
  await until(async () => [await shown("video"), await js("document.querySelector('#text .shown img')?.naturalWidth"), await note()], [1, 1, ["~/gone.mov isn't there any more."]]);
  expect(await js("[...document.querySelectorAll('#text .shown')].map((e) => e.parentElement.tagName)")).toEqual(["DIV", "LI"]);
  await Bun.sleep(300);
  expect(asked.filter((a) => a !== "/named/FUN-2/0/2")).toEqual(["/named/FUN-2/0/0/still"]);                       // (only a small still of it)
  await js("(() => { const v = document.querySelector('#text video'); v.muted = true; v.loop = true; v.play().catch(() => {}); return 0; })()");
  await until(() => js("document.querySelector('#text video').currentTime > 0.1"), true);
  await js("(() => { const v = document.querySelector('#text video'); window.jumped = 0; v.addEventListener('seeked', () => window.jumped++, { once: true }); v.currentTime = 3; return 0; })()");
  await until(() => js("window.jumped"), 1);
  s.store.change("FUN-2", "Robin", (t) => { t.comments.push({ at: new Date().toISOString(), by: "Robin", body: "Nice" }); t.status = "Done"; return "x"; });
  await says("#said", "Nice");
  expect(await js("document.querySelector('#text video').paused")).toBe(false);
});
test("V shows them large, J and K go through them, and Escape comes back", async () => {
  const large = () => js("document.querySelector('#view[open] > *')?.tagName ?? ''");
  await press("v"); await until(large, "VIDEO");
  expect(await js("document.querySelector('#text video').paused")).toBe(true);
  await press("j"); await until(large, "IMG");
  await press("j"); await until(large, "IMG"); await press("k"); await until(large, "VIDEO");
  await press("Escape"); await until(large, "");
  expect([await js("location.hash"), await js("document.querySelectorAll('#view > *').length")]).toEqual(["#FUN-2", 0]);
  await js("document.querySelector('#text .shown img').click()"); await until(large, "IMG");
  await js("document.querySelector('#view img').click()"); await until(large, "");
});
test("one that goes, or that this browser can't play, says so with its path", async () => {
  fs.writeFileSync(join(folder, "odd.mp4"), Buffer.concat([Buffer.from("\0\0\0\x1cftypisom\0\0\0\x01", "latin1"), Buffer.alloc(3000, 7)])); fs.copyFileSync(join(folder, "clip.mp4"), join(folder, "goes.mp4"));
  rex("FUN-3", { body: "`~/odd.mp4`\n\n`~/goes.mp4`" });
  await read("FUN-3"); await until(() => shown("video"), 2);
  fs.rmSync(join(folder, "goes.mp4"));
  const play = () => js("(() => { document.querySelectorAll('#text video').forEach((v) => { v.muted = true; v.play().catch(() => {}); }); return 0; })()");
  await until(async () => { await play(); return note(); }, ["This browser can't play ~/odd.mp4.", "~/goes.mp4 isn't there any more."]);
});

const label = () => js("document.querySelector('#goes').hidden ? 'hidden' : document.querySelector('#goes span').textContent"), said = () => js("[...document.querySelectorAll('.said:last-child > p')].map((e) => e.matches('.unsent') ? e.textContent : [...e.querySelectorAll('b, .told')].map((x) => x.textContent).join(' · '))");
test("without --tell, nothing is said of who gets a comment", async () => {
  await read("FUN-1"); await press("m");
  expect(await label()).toBe("hidden");
});
test("the comment box says who will get it, ⌘J changes that, and the comment says what became of it", async () => {
  const dir = emptyFolder(), put = (name: string) => fs.writeFileSync(join(dir, name), ""), sent = () => fs.readFileSync(join(dir, "asked"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((q) => q.do === "send").map((q) => [q.to, q.comment.body]);
  fs.mkdirSync(dir);
  const plain = server, telling = await serve(s.store, { port: 0, by: "Alex", home: folder, tell: `'${process.execPath}' '${join(import.meta.dir, "teller.ts")}' '${dir}'` });
  server = telling;
  try {
    await read("FUN-1"); await press("m"); await until(label, "Goes to desk");
    await type("#comment", "wake up"); await press("⌘Enter");
    await until(said, ["Alex · Waking desk…"]);
    put("awake"); await until(said, ["Alex · Sent to desk"]);

    await press("m"); await type("#comment", "refuse"); await press("⌘j");
    await until(() => js("[...document.querySelectorAll('.item')].map((e) => e.textContent)"), ["desk✓", "hall", "fuda", "Just a note"]);
    const choose = (n: number) => js(`document.querySelectorAll(".item")[${n}].click()`);                  // (this WebKit gives no Enter to a text field)
    await choose(1); await until(label, "Goes to hall");
    await until(() => js("document.activeElement.id"), "comment"); await until(label, "Goes to hall");
    await press("⌘Enter");
    await until(said, ["Alex", "Not sent to hall yet: desk didn't wake up.Try againSend to…"]);
    await js("document.querySelector('.unsent button').click()"); await until(() => sent().length, 3);
    await until(async () => (await (await fetch(`${server.url}/api/ticket/FUN-1`)).json()).comments.at(-1).told.state, "not sent");      // (it says "Sending" for a moment, and the buttons go)
    put("mended"); await until(() => js("(() => { const b = document.querySelector('.unsent button + button'); b?.click(); return !!b; })()"), true); await until(() => js("document.querySelectorAll('.item').length"), 3); await choose(2);
    await until(said, ["Alex · Sent to fuda"]);

    await press("m"); await type("#comment", "for me"); await press("⌘j"); await until(() => js("document.querySelector('#menu').open"), true);
    await view.type("note"); await until(() => js("document.querySelectorAll('.item').length"), 1); await choose(0); await until(label, "Just a note");
    await press("⌘Enter"); await until(said, ["Alex"]);
    expect(sent()).toEqual([["desk", "wake up"], ["hall", "refuse"], ["hall", "refuse"], ["fuda", "refuse"]]);

    fs.rmSync(join(dir, "mended")); fs.rmSync(join(dir, "awake"));
    await read("FUN-2"); await press("m"); await until(label, "Goes to desk");
    await type("#comment", "wake, then refuse"); await press("⌘Enter"); await until(said, ["Alex · Waking desk…"]);
    await press("Escape"); await until(() => js("location.hash"), "");
    put("awake"); await says("#word", "Your comment on FUN-2 isn't sent yet.");
    await js("document.querySelector('#word button').click()"); await until(said, ["Alex", "Not sent to desk yet: desk didn't wake up.Try againSend to…"]);

    put("who-fails"); await read("FUN-3"); await press("m"); await until(label, "Just a note: The room isn't open.");
  } finally { server = plain; await telling.stop(); }
});

const own = () => js("[...document.querySelectorAll('.row .no + .mark')].map((e) => [e.closest('.row').id, e.getAttribute('aria-label')])");
test("in the list, a ticket that a session moves while you're on it says its new status, until you go on", async () => {
  s.store.create({ title: "Last", status: "Todo", project: "Home" }, "Robin"); const id = s.store.all().tickets.at(-1)!.id;
  await visit(); await js(`document.getElementById(${JSON.stringify(id)}).dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", movementX: 1 }))`); await until(now, id);
  expect(await own()).toEqual([]);
  rex(id, { status: "In Review" }); await until(own, [[id, "In Review"]]);
  await press("j"); await press("k"); await until(own, []);
});
test("a number shows one project, and there's no sidebar to press", async () => {
  await visit(); await press("3"); await until(() => text("#where"), "Shop"); await press("1"); await until(() => text("#where"), "All tickets");
  expect(await js("document.querySelectorAll('nav').length")).toBe(0);
});
test("a project's icon shows by its name wherever the project does, also in a page that's open when it's set, and can be removed", async () => {
  await visit();
  const src = (at: string) => js(`document.querySelector(${JSON.stringify(at)})?.getAttribute("src")?.split("?")[0]`), row = "#FUN-1 .pj";
  await until(() => src("#here"), "/icon.svg");
  expect(await js("!!document.querySelector('.pj img, .pj svg')")).toBe(false);
  const file = join(folder, "logo.svg"); fs.writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="red"/></svg>');
  await s.fuda("icon", "Home", file);                                                          // (a session does it)
  await until(() => src(`${row} img`), "/icons/Home.png");
  await until(() => js(`(() => { const i = document.querySelector("${row} img"); return i.complete && i.naturalWidth; })()`), 128);
  await js("document.querySelector('#where').click()");                                        // (its name is a button, with an arrow)
  await until(() => js("[...document.querySelectorAll('#choices .item img')].map((i) => i.getAttribute('src').split('?')[0]).join()"), "/icon.svg,/icons/Home.png");
  const choose = async (words: string, left: string) => { await type("#ask", words); await until(() => text("#choices"), left); await js("document.querySelector('.item').click()"); };
  await choose("Home", "Home2");
  await until(() => src("#here"), "/icons/Home.png");
  await read("FUN-1");
  await until(() => src("#props img"), "/icons/Home.png");
  await press("⌘k"); await choose("project's icon", "Change a project's icon");
  await until(() => js("document.querySelector('#ask').placeholder"), "The icon of Home…");
  await choose("Remove", "Remove it");
  await until(() => js("!!document.querySelector('#props img')"), false);
  expect(fs.existsSync(join(s.home, "icons/Home.png"))).toBe(false);
});
test("nothing in the margin lies on anything else, however far a ticket is scrolled, and its status stays in view", async () => {
  const comments = Array.from({ length: 12 }, () => ({ at: new Date().toISOString(), by: "Robin", body: "Some words.\n\nAnd more." }));
  const over = () => js(`(() => { const box = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); }, facts = [...document.querySelectorAll("#props p span, #props button > span")].map(box), names = [...document.querySelectorAll(".said > p:first-child > *")].map(box);
    return [names.length, facts.filter((f) => names.some((n) => f.top < n.bottom - 2 && n.top < f.bottom - 2)).length]; })()`);
  for (const body of ["", "Many words.\n\n".repeat(40)]) {
    rex("FUN-1", { body, comments, status: "In Review" });
    await visit("/#FUN-1"); await until(async () => (await over())[0], 24);
    for (const y of [0, 60, 200, 1200, 1500, 1700, 9999]) { await js(`document.querySelector("#ticket").scrollTop = ${y}`); expect([y, await over()]).toEqual([y, [24, 0]]); }
    expect(await js("document.querySelector('#crumb .mark').getBoundingClientRect().top")).toBeGreaterThan(0);
  }
  rex("FUN-1", { status: "Todo" });
  await until(() => js("document.querySelector('#crumb .mark').getAttribute('aria-label')"), "Todo");
});
test("on a phone the page itself scrolls, its headings stay in view, and back from a ticket the list is where it was", async () => {
  for (let i = 0; i < 30; i++) s.store.create({ title: `Shelf ${i}`, status: "Todo", project: "Shelves" }, "Robin");
  const top = () => js("scrollY");
  await view.resize(390, 700);
  try {
    await visit(); await press("1"); await until(() => js("document.querySelectorAll('.row').length > 29"), true);
    expect(await js("getComputedStyle(document.querySelector('#list')).overflowY")).toBe("visible");
    await js("scrollTo(0, 900)"); await until(top, 900);
    expect(await js("[...document.querySelectorAll('#list h2')].some((h) => { const t = h.getBoundingClientRect(), under = document.querySelector('header').getBoundingClientRect().bottom; return t.top <= under && t.bottom > under + 10; })")).toBe(true);
    const id = await js("(() => { const r = [...document.querySelectorAll('.row')].find((r) => r.getBoundingClientRect().top > 300); r.click(); return r.id; })()");
    await until(() => text("#text h1"), file(id).title); await until(top, 0);
    const at = `Math.abs(document.getElementById("${id}").getBoundingClientRect().top - 300) < 120`;
    await js("document.querySelector('[data-do=Back]').click()"); await until(() => js("location.hash"), "");
    await until(() => js(at), true);
    await js("document.querySelector('#where').click()"); await until(() => js("getComputedStyle(document.documentElement).overflowY"), "hidden");       // (nothing moves behind a menu)
    await js("document.querySelector('.item').click()"); await until(top, 0);
  } finally { await view.resize(1200, 800); }
});
test("on a phone the buttons at the top are icons, as wide as a finger and with a name; on the Mac they're words with their keys", async () => {
  const id = s.store.create({ title: "Oil the hinge", status: "Todo", project: "Home" }, "Robin").id;
  const buttons = () => js(`[...document.querySelectorAll("header .do")].filter((b) => b.offsetWidth).map((b) => { const r = b.getBoundingClientRect(), i = b.querySelector("svg");
    return [b.ariaLabel ?? "", b.innerText.replace(/\\s+/g, " ").trim(), !!i?.getBoundingClientRect().width, r.width >= 44 && r.height >= 44 && r.right <= innerWidth]; })`);
  await view.resize(390, 700);
  try {
    await visit(); await until(buttons, [["Search", "", true, true], ["New ticket", "", true, true]]);
    await visit("#" + id); await until(buttons, [["Actions", "", true, true]]);
  } finally { await view.resize(1200, 800); }
  await visit(); await until(async () => (await buttons()).map((b: any[]) => [b[1].replace(" ", ""), b[2]]), [["Search/", false], ["NewC", false], ["Commands⌘K", false]]);
});
test("the font is Fuda's own, and the one you're on is never hidden, up or down a long list", async () => {
  for (let i = 0; i < 30; i++) s.store.create({ title: `Many ${i}`, status: i % 10 ? "Todo" : "In Progress", project: "Home" }, "Robin");
  await visit(); await until(() => js("document.fonts.ready.then((f) => [...f].map((x) => x.family + ' ' + x.status))"), ["Paper Mono loaded"]);
  const seen = () => js("(() => { const r = document.querySelector('.now').getBoundingClientRect(); return [r.top + 6, r.bottom - 6].every((y) => document.elementFromPoint(r.left + 400, y)?.closest('.now')); })()");
  const all = await js("document.querySelectorAll('.row').length");
  for (const key of ["j", "k"]) for (let i = 1; i < all; i++) { await press(key); if (!await seen()) await until(async () => [await now(), await seen()], [await now(), true]); }
});
