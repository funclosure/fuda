import { expect, test } from "bun:test";
import { run, scratch } from "./scratch.ts";

const SESSIONS = 20, ROUNDS = 3;

test.concurrent(`${SESSIONS} processes at once: every ticket, comment and label lands, no number twice, and readers never see half`, async () => {
  const s = scratch();
  await s.fuda("new", "shared");
  let done = false, reads = 0;
  const reader = (async () => {
    while (!done) { expect(s.store.all().unreadable).toEqual([]); reads++; await Bun.sleep(3); }
  })();

  const made = (await Promise.all(Array.from({ length: SESSIONS }, async (_, n) => {
    const ids: string[] = [], by = `session ${n}`;
    const fuda = async (...args: string[]) => {
      const r = await run(s.home, [...args, "--by", by, "--json"]);
      expect(r).toMatchObject({ code: 0, err: "" });
      return JSON.parse(r.out);
    };
    for (let i = 0; i < ROUNDS; i++) {
      const { id } = await fuda("new", `從 ${n} 的第 ${i} 張`);
      ids.push(id);
      await fuda("comment", "1", `${n}/${i}`);
      await fuda("move", id, "todo");
    }
    await fuda("edit", "1", "-l", `label-${n}`);
    return ids;
  }))).flat();
  done = true; await reader;

  const { tickets, unreadable } = s.store.all(), shared = tickets[0]!, total = SESSIONS * ROUNDS;
  expect(unreadable).toEqual([]);
  expect(new Set(made).size).toBe(total);
  expect(tickets.map((t) => t.id)).toEqual(Array.from({ length: total + 1 }, (_, i) => `FUN-${i + 1}`));
  expect(tickets.slice(1).every((t) => t.status === "Todo")).toBe(true);
  expect(shared.comments.map((c) => c.body).sort()).toEqual(Array.from({ length: total }, (_, i) => `${i % SESSIONS}/${Math.floor(i / SESSIONS)}`).sort());
  expect(shared.labels.length).toBe(SESSIONS);
  // One commit for each change, under the name of whoever made it (and the folder's own, and the first ticket's).
  expect(Number(s.git("rev-list", "--count", "HEAD"))).toBe(2 + SESSIONS * (ROUNDS * 3 + 1));
  expect(s.git("log", "--format=%an").split("\n").filter((a) => a === "session 7").length).toBe(ROUNDS * 3 + 1);
  expect(s.git("status", "--porcelain")).toBe("");
  expect(reads).toBeGreaterThan(10);
}, 60_000);

test.concurrent(`${SESSIONS} rewrite the same description at once: one does, and the others are told`, async () => {
  const s = scratch();
  await s.fuda("new", "shared", "-b", "the first");
  const { rev } = await s.json("show", "1");
  const all = await Promise.all(Array.from({ length: SESSIONS }, (_, n) => run(s.home, ["edit", "1", "-b", `from ${n}`, "--rev", rev])));
  const won = all.findIndex((r) => r.code === 0);
  expect(all.filter((r) => r.code === 0).length).toBe(1);
  expect(all.filter((r) => r.err.includes("has changed since you read it")).length).toBe(SESSIONS - 1);
  expect(s.store.read("FUN-1").body).toBe(`from ${won}`);
}, 30_000);
