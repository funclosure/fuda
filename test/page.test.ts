// The page itself, in the WebKit that comes with macOS: real keys, and then what the files say.
// Each step waits for what it expects, up to a limit, so a busy Mac only makes it slower.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { serve } from "../src/serve.ts";
import { scratch } from "./scratch.ts";

setDefaultTimeout(60_000);
const s = scratch();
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
  server = await serve(s.store, { port: 0, by: "Alex", guard: async (r) => {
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
