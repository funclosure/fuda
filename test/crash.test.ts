import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { FUDA, run, scratch } from "./scratch.ts";

describe("killed in the middle of a change", () => {
  const moments = { "half written": "before", "before the rename": "before", "before the commit": "after", "while git commits": "after" };
  for (const [moment, title] of Object.entries(moments)) test.concurrent(moment, async () => {
    const s = scratch();
    s.store.create({ title: "before", body: "燈".repeat(1000) }, "me");
    const die = async (what: string) => {
      const p = Bun.spawn(["bun", join(import.meta.dir, "die.ts"), s.home, moment, what], { stdout: "inherit", stderr: "inherit" });
      await p.exited;
      expect(p.signalCode).toBe("SIGKILL");
    };
    await die("edit");
    expect(s.store.read("FUN-1").title).toBe(title);             // (the old one whole, or the new one whole)
    await die("new");
    expect(s.store.all().unreadable).toEqual([]);
    for (const t of s.store.all().tickets) for (const [file] of (t.body + t.comments.map((c) => c.body)).matchAll(/files\/[^)]+/g)) expect(fs.existsSync(join(s.home, file))).toBe(true);     // (no ticket names a picture that isn't there)

    const start = performance.now(), next = s.store.create({ title: "next" }, "me");
    expect(performance.now() - start).toBeLessThan(3000);        // (the lock went with the one who held it)
    expect(next.id).toBe("FUN-3");                               // (FUN-2 was the victim's, whether or not it got there)
    expect(s.store.warnings).toEqual([]);
    expect(s.git("status", "--porcelain")).toBe("");             // (what it left behind is in the history)
    expect(s.git("log", "-1", "--format=%an %s")).toBe("me FUN-3 new: next");
  }, 20_000);
});

test.concurrent("killed at any moment, 60 times, with others writing: whatever was answered is there, and all of it can be read", async () => {
  const s = scratch();
  s.store.create({ title: "shared" }, "me");
  const answered: string[] = [];
  let killed = 0;
  await Promise.all(Array.from({ length: 10 }, async (_, n) => {
    for (let i = 0; i < 6; i++) {
      const word = `${n}/${i}`;
      const p = Bun.spawn([FUDA, "comment", "1", word], { env: { PATH: process.env.PATH!, USER: "victim", FUDA_HOME: s.home }, stdout: "ignore", stderr: "ignore" });
      const timer = setTimeout(() => p.kill("SIGKILL"), 20 + Math.random() * 400);
      if (await p.exited === 0) answered.push(word); else killed++;
      clearTimeout(timer);
    }
  }));
  expect(killed).toBeGreaterThan(5);
  const next = s.store.create({ title: "next" }, "me");
  expect(next.id).toBe("FUN-2");
  expect(s.store.warnings).toEqual([]);
  const { tickets, unreadable } = s.store.all(), said = tickets[0]!.comments.map((c) => c.body);
  expect(unreadable).toEqual([]);
  expect(answered.filter((w) => !said.includes(w))).toEqual([]);
  expect(new Set(said).size).toBe(said.length);
  expect(s.git("status", "--porcelain")).toBe("");
  expect(Bun.spawnSync(["git", "-C", s.home, "fsck", "--strict"]).exitCode).toBe(0);
}, 60_000);

test.concurrent("killed in the middle of an import: run it again, and the rest comes in", async () => {
  const from = scratch(), to = scratch();
  const at = new Date().toISOString();
  const list = Array.from({ length: 2000 }, (_, i) => ({ id: `FUN-${i + 1}`, title: `t${i}`, status: "Todo", by: "me", created: at, updated: at, body: "燈".repeat(500) }));
  const file = join(from.home, "../list.json"); fs.writeFileSync(file, JSON.stringify(list));
  const p = Bun.spawn([FUDA, "import", file], { env: { PATH: process.env.PATH!, FUDA_HOME: to.home }, stdout: "ignore", stderr: "ignore" });
  const count = () => fs.readdirSync(join(to.home, "tickets")).length;
  while (count() < 100) await Bun.sleep(1);
  p.kill("SIGKILL"); await p.exited;
  const some = count();
  expect(some).toBeLessThan(2000);
  expect(to.store.all().unreadable).toEqual([]);
  const r = await run(to.home, ["import", file]);
  expect(r).toMatchObject({ code: 0, err: "", out: `${2000 - some} added, ${some} here already\n` });
  expect(to.git("status", "--porcelain")).toBe("");
}, 30_000);

describe("when git can't", () => {
  test.concurrent("a lock another git holds: the ticket is saved, it says so, and the next change catches up", async () => {
    const s = scratch(), lock = join(s.home, ".git/index.lock");
    fs.writeFileSync(lock, "");
    const r = await run(s.home, ["new", "a"]);
    expect(r).toMatchObject({ code: 0, out: "FUN-1  Backlog  -  -  a\n" });
    expect(r.err).toContain("the change is saved, but git couldn't");
    // (over a minute old, it was left by a git that was killed)
    fs.utimesSync(lock, new Date(Date.now() - 61_000), new Date(Date.now() - 61_000));
    expect(await run(s.home, ["new", "b"])).toMatchObject({ code: 0, err: "" });
    expect(s.git("status", "--porcelain")).toBe("");
    expect(s.git("log", "-2", "--format=%an %s")).toBe("tester FUN-2 new: b\nunknown Changes found here: made by hand, or saved without a commit");
  }, 20_000);
  test.concurrent("no repository at all: tickets still work, and nothing is committed anywhere else", async () => {
    const s = scratch();
    fs.renameSync(join(s.home, ".git"), join(s.home, "../moved-git"));
    const r = await run(s.home, ["new", "a"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("git couldn't");
    expect(s.store.read("FUN-1").title).toBe("a");
  });
});
