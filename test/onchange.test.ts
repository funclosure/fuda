// `fuda serve --on-change`: a stand-in command, on a scratch tracker. It writes a line to a file each time it runs.
import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { onChange } from "../src/onchange.ts";
import { serve } from "../src/serve.ts";
import { FUDA, run, scratch } from "./scratch.ts";

const stops: (() => unknown)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });
/** waits for it, however busy the Mac is */
async function until(what: string, is: () => unknown) {
  for (const end = Date.now() + 20_000; !(await is()); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`never came: ${what}`);
}
const lines = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** a hook with short waits, and what it logged */
function hook(command: string, times = {}) {
  const logged: string[] = [], h = onChange(command, { settle: 50, most: 60_000, limit: 20_000, log: (l) => logged.push(l), ...times });
  stops.push(h.stop);
  return { ...h, logged };
}

test("one run for a burst, only for the project's tickets, whoever changed them", async () => {
  const s = scratch(), ran = join(s.home, "ran.txt"), settle = 200;
  const of = (title: string, project: string) => s.store.create({ title, body: "", status: "Todo", priority: "None", project, labels: [] }, "A");
  for (let i = 1; i <= 6; i++) of(`Wall ${i}`, "Home");
  of("Elsewhere", "Shop");
  const server = await serve(s.store, { port: 0, by: "Alex", onChange: `echo ran >> '${ran}'`, project: "home", times: { settle, most: 60_000 } });
  stops.push(() => server.stop());
  let n = 0;
  const once = async (what: string) => { await until(what, () => lines(ran).length > n); await Bun.sleep(settle * 2); expect([what, lines(ran).length]).toEqual([what, ++n]); };
  const none = async (what: string) => { await Bun.sleep(settle * 3); expect([what, lines(ran).length]).toEqual([what, n]); };
  await once("the server started");

  for (let i = 1; i <= 6; i++) s.store.change(`FUN-${i}`, "B", (t) => { t.status = "Done"; return "Todo → Done"; });
  await once("six changes at once");
  await s.fuda("move", "1", "in-progress");
  await once("the command, in its own process");
  await fetch(`${server.url}/api/change`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"id":"FUN-2","status":"Todo"}' });
  await once("the page");
  fs.writeFileSync(s.file("FUN-3"), fs.readFileSync(s.file("FUN-3"), "utf8").replace("Wall 3", "Wall three"));
  await once("a file changed by hand, or by git");

  await s.fuda("move", "7", "done");
  await none("another project's ticket");
  await s.fuda("show", "1"); await s.fuda("export");
  await none("only reading");

  await s.fuda("edit", "4", "-p", "Shop");
  await once("a ticket that left the project");
  await s.fuda("edit", "7", "-p", "Home");
  await once("a ticket that came to it");
  fs.rmSync(s.file("FUN-5"));
  await once("a ticket that's gone");
}, 60_000);

test("changes one after another make one run, once they stop", async () => {
  const s = scratch(), ran = join(s.home, "ran.txt"), h = hook(`echo ran >> '${ran}'`, { settle: 1500 });
  for (let i = 0; i < 10; i++) { h.changed(); await Bun.sleep(20); }
  await until("the run", () => lines(ran).length);
  await Bun.sleep(300);
  expect(lines(ran).length).toBe(1);
}, 30_000);

test("changes that never stop still get a run, and two never run at once", async () => {
  const s = scratch(), ran = join(s.home, "ran.txt"), busy = join(s.home, "busy");
  const h = hook(`[ -e '${busy}' ] && echo overlap >> '${ran}'; touch '${busy}'; sleep 0.3; rm '${busy}'; echo ran >> '${ran}'`, { settle: 200, most: 400 });
  await until("three runs", async () => { h.changed(); return lines(ran).length >= 3; });
  expect(lines(ran)).not.toContain("overlap");
  expect(h.logged).toEqual([]);
}, 30_000);

test("a change during a run gets a run of its own afterwards", async () => {
  const s = scratch(), ran = join(s.home, "ran.txt");
  const h = hook(`echo start >> '${ran}'; sleep 0.4; echo end >> '${ran}'`);
  h.changed();
  await until("the first run", () => lines(ran).length === 1);
  h.changed(); h.changed();
  await until("the second", () => lines(ran).length === 4);
  await Bun.sleep(300);
  expect(lines(ran)).toEqual(["start", "end", "start", "end"]);
}, 30_000);

test("a failure is one line in the log, and the next change tries again", async () => {
  const s = scratch(), ok = join(s.home, "ok"), h = hook(`[ -e '${ok}' ] && echo fine > '${ok}' && exit 0; echo trying >&2; echo 'the board is off' >&2; exit 3`);
  h.changed();
  await until("the line", () => h.logged.length);
  expect(h.logged[0]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d --on-change failed \(exit 3\): the board is off$/);
  await Bun.sleep(200);
  expect(h.logged.length).toBe(1);                  // (not again and again by itself)
  fs.writeFileSync(ok, "");
  h.changed();
  await until("it to work", () => lines(ok)[0] === "fine");
  expect(h.logged.length).toBe(1);
}, 30_000);

test("one that takes too long is stopped, with all it started, and the next still runs", async () => {
  const s = scratch(), pids = join(s.home, "pids"), h = hook(`sleep 300 & echo $! >> '${pids}'; sleep 300`, { limit: 400 });
  h.changed();
  await until("the line", () => h.logged.length === 1);
  expect(h.logged[0]).toContain("took longer than 0.4 s and was stopped");
  await until("its child to end", () => !alive(Number(lines(pids)[0])));
  h.changed();
  await until("the next one", () => h.logged.length === 2);
}, 30_000);

test("something left running in the background doesn't hold up the next run", async () => {
  const s = scratch(), ran = join(s.home, "ran.txt"), h = hook(`sleep 300 & echo $! >> '${ran}'`);
  h.changed(); await until("the first", () => lines(ran).length === 1);
  await until("the second", async () => { h.changed(); await Bun.sleep(100); return lines(ran).length >= 2; });
  for (const pid of lines(ran)) process.kill(Number(pid));
}, 30_000);

test("the command is told nothing of a ticket, and a ticket's words are never run", async () => {
  const s = scratch(), seen = join(s.home, "seen.txt"), bad = join(s.home, "bad");
  const server = await serve(s.store, { port: 0, by: "Alex", onChange: `(echo "$0 $@"; env) > '${seen}.new' && mv '${seen}.new' '${seen}'`, times: { settle: 50 } });
  stops.push(() => server.stop());
  await until("the run at the start", () => fs.existsSync(seen));
  fs.rmSync(seen);
  await s.fuda("new", `zebra $(touch ${bad}) \`touch ${bad}\` '; touch ${bad}; '`, "-b", "zebra", "-p", "zebra", "-l", "zebra");
  await until("the run", () => fs.existsSync(seen));
  expect(fs.readFileSync(seen, "utf8")).not.toMatch(/zebra|FUN-1/);
  expect(fs.existsSync(bad)).toBe(false);
}, 30_000);

test("the command's own server: its flags, and a run under way ends with it", async () => {
  const s = scratch(), pids = join(s.home, "pids");
  expect((await run(s.home, ["serve", "--project", "Home"])).err).toContain("--project goes with --on-change");
  const p = Bun.spawn([FUDA, "serve", "--port", String(20_000 + Math.floor(Math.random() * 20_000)), "--on-change", `echo $$ > '${pids}'; sleep 300; true`, "-p", "Home"],
    { env: { PATH: process.env.PATH!, USER: "tester", FUDA_HOME: s.home }, stdout: "ignore", stderr: "ignore" });
  stops.push(() => p.kill("SIGKILL"));
  await until("the run", () => lines(pids).length);
  p.kill("SIGTERM");
  expect(await p.exited).toBe(0);
  await until("the command to end", () => !alive(Number(lines(pids)[0])));
}, 30_000);
