// `fuda serve --tell`: comments from the page, passed on by a stand-in command (test/teller.ts), on a scratch tracker.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { serve } from "../src/serve.ts";
import { Store } from "../src/store.ts";
import { emptyFolder, scratch } from "./scratch.ts";

setDefaultTimeout(40_000);
const stops: (() => unknown)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });
const lines = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
/** waits until it gives what's expected; if it never does, fails showing what it gave */
async function until(what: () => unknown, wanted: unknown) {
  let got: unknown;
  for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(20)) if (Bun.deepEquals(got = await what(), wanted)) return;
  expect(got).toEqual(wanted);
}
async function page(limits = {}, o: { s?: ReturnType<typeof scratch>; tell?: string } = {}) {
  const s = o.s ?? scratch(), dir = emptyFolder();
  fs.mkdirSync(dir);
  const server = await serve(s.store, { port: 0, by: "Alex", tell: "tell" in o ? o.tell : `'${process.execPath}' '${join(import.meta.dir, "teller.ts")}' '${dir}'`, limits });
  stops.push(() => server.stop());
  const send = async (path: string, q?: object) => { const r = await fetch(server.url + path, q && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(q) }); return { status: r.status, ...await r.json() as any }; };
  return { ...s, server, send, do: (name: string, text = "") => fs.writeFileSync(join(dir, name), text), undo: (name: string) => fs.rmSync(join(dir, name)), asked: () => lines(join(dir, "asked")).map((l) => JSON.parse(l)), sent: () => lines(join(dir, "sent")), pid: () => Number(lines(join(dir, "pid"))[0] ?? 0),
    comment: async (body: string, to?: string) => (await send("/api/comment", { id: "FUN-1", body, to })).ticket?.comments.at(-1), told: async (n = -1) => (await send("/api/ticket/FUN-1")).comments.at(n)?.told, kept: (n = -1) => s.store.read("FUN-1").comments.at(n)?.told };
}

test("who'd get a comment: asked with the ticket, who worked on it and where its files are", async () => {
  const p = await page({ ask: 1500 });
  p.store.create({ title: "One", body: "Hello" }, "Robin");
  p.store.create({ title: "Two", body: "" }, "Max");
  for (const by of ["desk", "Alex", "hall", "desk"]) p.store.change("FUN-1", by, (t) => { t.status = t.status === "Todo" ? "In Progress" : "Todo"; return "x"; });
  expect(await p.send("/api/who/FUN-1")).toEqual({ status: 200, to: "desk", others: ["hall", "fuda"] });
  const ticket = await p.json("show", "1");
  expect(p.asked()).toEqual([{ args: [], do: "who", ticket: { ...ticket, people: ["desk", "hall", "Robin"], folder: p.home } }]);
  p.do("who-fails");
  expect(await p.send("/api/who/FUN-1")).toEqual({ status: 400, error: "The room isn't open." });
  fs.rmSync(join(p.home, ".git"), { recursive: true });
  p.do("who-hangs"); p.undo("who-fails");
  expect(await p.send("/api/who/FUN-1")).toEqual({ status: 400, error: "no answer in 1.5 s" });
  expect(p.asked().at(-1).ticket.people).toEqual([]);                      // (no history to be read: the rest still goes)
});

test("a comment is passed on once, whole, and what became of it is kept with it", async () => {
  const p = await page();
  p.store.create({ title: "One", body: "" }, "desk");
  const body = "Make it `wake` \"$(touch /tmp/no)\" 修好書桌的燈\n\n## Comment · not one", c = await p.comment(body, "desk");
  expect(c).toMatchObject({ by: "Alex", told: { to: "desk", state: "sending" } });
  expect(p.kept()).toEqual({ to: "desk", state: "sending" });
  await until(() => p.told(), { to: "desk", state: "waking" });
  p.do("awake");
  await until(() => p.told(), { to: "desk", state: "sent" });
  const [q, ...more] = p.asked();
  expect([q.args, q.do, q.to, q.id, q.comment, more]).toEqual([[], "send", "desk", `FUN-1/${c.at}`, { at: c.at, by: "Alex", body }, []]);
  expect([q.ticket.id, q.ticket.comments.at(-1).body, q.ticket.people]).toEqual(["FUN-1", body, ["desk"]]);
  expect(p.kept()).toEqual({ to: "desk", state: "sent" });
  expect(p.git("log", "-2", "--format=%an %s")).toBe("Alex FUN-1 comment sent to desk\nAlex FUN-1 comment");
  expect(await p.fuda("show", "1")).toContain(", sent to desk\n");
  await p.comment("elsewhere", "desk");
  await until(() => p.kept(), { to: "hall", state: "sent" });
  expect(await p.send("/api/tell", { id: "FUN-1", at: c.at })).toMatchObject({ status: 200 });     // (sent already: not again)
  await Bun.sleep(300);
  expect(p.asked().length).toBe(2);
});

test("only a comment from the page is ever passed on, and only if it's for someone", async () => {
  const p = await page();
  p.store.create({ title: "One", body: "" }, "desk");
  await p.fuda("comment", "1", "From the command", "--by", "Alex");
  p.store.change("FUN-1", "Alex", (t) => { t.body = "By hand"; return "x"; });
  expect((await p.comment("Just a note")).told).toBeUndefined();
  expect((await p.comment("Nobody", "")).told).toBeUndefined();
  for (const c of p.store.read("FUN-1").comments) expect(await p.send("/api/tell", { id: "FUN-1", at: c.at })).toEqual({ status: 400, error: "That comment isn't one to send." });
  expect(await p.send("/api/comment", { id: "FUN-1", body: "x", to: 7 })).toEqual({ status: 400, error: "to must be text" });
  await Bun.sleep(400);
  expect(p.asked()).toEqual([]);

  const without = await page({}, { s: p, tell: undefined });
  expect([(await without.send("/api/tickets")).tells, (await without.send("/api/who/FUN-1")).status, (await p.send("/api/tickets")).tells]).toEqual([false, 404, true]);
  const n = p.store.read("FUN-1").comments.length;
  expect((await without.send("/api/comment", { id: "FUN-1", body: "x", to: "desk" })).error).toContain("--tell");
  expect(p.store.read("FUN-1").comments.length).toBe(n);
});

test("one that isn't sent says why, and trying again sends the same one", async () => {
  const p = await page();
  p.store.create({ title: "One", body: "" }, "desk");
  const { at } = await p.comment("refuse", "desk");
  await until(() => p.kept(), { to: "desk", state: "not sent", why: "desk didn't wake up" });
  expect(await p.fuda("show", "1")).toContain(", not sent to desk\n");
  p.do("mended");
  await Promise.all([1, 2, 3].map(() => p.send("/api/tell", { id: "FUN-1", at })));                // (pressed three times)
  await until(() => p.kept(), { to: "desk", state: "sent" });
  await Bun.sleep(500);                                                                            // (a second one would go after the first)
  expect(p.asked().map((q) => q.id)).toEqual([`FUN-1/${at}`, `FUN-1/${at}`]);
  await p.comment("silent", "desk");
  await until(() => p.kept(), { to: "desk", state: "not sent", why: "the command didn't say that it was" });

  const none = await page({}, { s: p, tell: "/nowhere/at-all" });
  await none.comment("x", "desk");
  await until(() => none.kept()?.state, "not sent");
  expect(none.kept()!.why).toContain("/nowhere/at-all");
});

test("a command that never ends is stopped at the limit, and the next comment still goes", async () => {
  const p = await page({ send: 2500 });
  p.store.create({ title: "One", body: "" }, "desk");
  await p.comment("hang", "desk"); await p.comment("after it", "desk"); await p.comment("to someone else", "hall");
  await until(() => p.sent()[0], "to someone else");                                               // (that one doesn't wait)
  await until(() => p.kept(-3), { to: "desk", state: "not sent", why: "no answer in 2.5 s" });
  expect(() => process.kill(p.pid(), 0)).toThrow();
  await until(() => p.sent(), ["to someone else", "after it"]);
  await until(() => p.kept(-2), { to: "desk", state: "sent" });
});

test("a server that stops midway leaves it as not sent, for the next one to try again", async () => {
  const p = await page();
  p.store.create({ title: "One", body: "" }, "desk");
  const { at } = await p.comment("wake me", "desk");
  await until(() => p.told(), { to: "desk", state: "waking" });
  await p.server.stop();
  await Bun.sleep(300);
  expect(p.kept()).toEqual({ to: "desk", state: "sending" });
  const next = await page({}, { s: p });
  expect(await next.told()).toEqual({ to: "desk", state: "not sent", why: "Fuda was stopped before it was" });
  next.do("awake");
  await next.send("/api/tell", { id: "FUN-1", at });
  await until(() => next.kept(), { to: "desk", state: "sent" });
  expect(Store.open(p.home).read("FUN-1").comments.length).toBe(1);
});
