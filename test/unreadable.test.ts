import { expect, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { run, scratch } from "./scratch.ts";

const s = scratch();
for (const title of ["fine", "damaged", "locked away", "empty"]) s.store.create({ title, body: "lamp" }, "me");
const damaged = Buffer.concat([fs.readFileSync(s.file("FUN-2")).subarray(0, 90), Buffer.from([0xff, 0x00])]);
fs.writeFileSync(s.file("FUN-2"), damaged);
fs.chmodSync(s.file("FUN-3"), 0);
fs.writeFileSync(s.file("FUN-4"), "");

test("the others still list and search, and each one left out is named", async () => {
  for (const args of [["ls", "--json"], ["search", "lamp", "--json"]]) {
    const r = await run(s.home, args);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).map((t: any) => t.id)).toEqual(["FUN-1"]);
    for (const id of ["FUN-2", "FUN-3", "FUN-4"]) expect(r.err).toContain(s.file(id));
  }
});

test("no change is made to one, and its file stays as it was", async () => {
  for (const args of [["move", "2", "done"], ["comment", "2", "x"], ["edit", "2", "-t", "x"], ["link", "2", "blocks", "1"], ["link", "1", "blocks", "2"], ["show", "2"]]) {
    expect(await s.refused(...args)).toContain("I can't read FUN-2");
  }
  expect(await s.refused("comment", "3", "x")).toContain("I can't read FUN-3");
  expect(await s.refused("comment", "4", "x")).toContain("it's empty");
  expect(fs.readFileSync(s.file("FUN-2"))).toEqual(damaged);
  expect(fs.readFileSync(s.file("FUN-4")).length).toBe(0);
  expect(fs.statSync(s.file("FUN-3")).size).toBeGreaterThan(0);
});

test("its number is still taken, and an import won't write over it", async () => {
  const r = await run(s.home, ["new", "next", "--json"]);
  expect(JSON.parse(r.out).id).toBe("FUN-5");
  const { rev, ...t } = { ...JSON.parse(r.out), id: "FUN-2" };
  expect((await run(s.home, ["import", "-"], { stdin: JSON.stringify([t]) })).err).toContain("I can't read FUN-2");
  expect(fs.readFileSync(s.file("FUN-2"))).toEqual(damaged);
});

test("export stops instead of leaving it out", async () => {
  const r = await run(s.home, ["export"]);
  expect(r).toMatchObject({ code: 1, out: "" });
  expect(r.err).toContain("FUN-2.md");
});

test("a file that isn't a ticket's, and one with another's number, are named too", async () => {
  const s = scratch();
  s.store.create({ title: "a" }, "me");
  fs.copyFileSync(s.file("FUN-1"), join(s.home, "tickets/FUN-1 copy.md"));
  fs.copyFileSync(s.file("FUN-1"), s.file("FUN-7"));
  const r = await run(s.home, ["ls", "--json"]);
  expect(JSON.parse(r.out).length).toBe(1);
  expect(r.err).toContain("FUN-1 copy.md: its name isn't a ticket's");
  expect(r.err).toContain("it says it's FUN-1");
});

test("settings that can't be read: reading works, and new stops without touching them", async () => {
  const s = scratch(), file = join(s.home, "fuda.json");
  s.store.create({ title: "a" }, "me");
  fs.writeFileSync(file, "{ broken");
  expect(JSON.parse((await run(s.home, ["ls", "--json"])).out).length).toBe(1);
  expect(await s.refused("new", "x")).toContain("fuda.json");
  expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
});
