import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { kindOf } from "../src/pictures.ts";
import { emptyFolder, png, run, scratch } from "./scratch.ts";

test("a ticket's life, in the command's own words", async () => {
  const s = scratch();
  expect(await s.fuda("new", "修好書桌的燈", "-p", "Home", "-l", "bug", "--priority", "high", "-b", "- a list\n- of things")).toBe("FUN-1  Backlog  High  Home  修好書桌的燈  [bug]\n");
  await s.fuda("new", "Second", "-p", "home", "-l", "BUG", "-s", "todo", "--by", "Robin");
  await s.fuda("move", "1", "in-progress");
  await s.fuda("comment", "fun-1", "- found it");
  await s.fuda("edit", "2", "-t", "Second one", "-l", "ui", "--unlabel", "bug");

  const one = await s.json("show", "1"), two = await s.json("show", "FUN-2");
  expect(one).toMatchObject({ id: "FUN-1", status: "In Progress", priority: "High", project: "Home", labels: ["bug"], by: "tester", body: "- a list\n- of things" });
  expect(one.comments).toMatchObject([{ by: "tester", body: "- found it" }]);
  expect(two).toMatchObject({ title: "Second one", status: "Todo", project: "Home", labels: ["ui"], by: "Robin" });
  expect(s.git("log", "--reverse", "--format=%an: %s").split("\n")).toEqual([
    "fuda: A place for tickets", "tester: FUN-1 new: 修好書桌的燈", "Robin: FUN-2 new: Second", "tester: FUN-1 Backlog → In Progress",
    "tester: FUN-1 comment", "tester: FUN-2 edit: title, label, unlabel"]);
});

test("ls: open ones first by what's under way, and its filters", async () => {
  const s = scratch();
  s.store.create({ title: "a", project: "Home", labels: ["bug", "ui"] }, "Robin");
  s.store.create({ title: "b", project: "Fuda", status: "Done" }, "Robin");
  s.store.create({ title: "c", project: "Home", status: "In Progress", priority: "Low" }, "Alex");
  s.store.create({ title: "d", status: "Backlog", priority: "Urgent" }, "Alex");
  const titles = async (...args: string[]) => (await s.json("ls", ...args)).map((t: any) => t.title).join("");
  expect(await titles()).toBe("cda");
  expect(await titles("--all")).toBe("cdab");
  expect(await titles("-s", "done", "-s", "in progress")).toBe("cb");
  expect(await titles("-p", "home")).toBe("ca");
  expect(await titles("-l", "UI", "-l", "bug")).toBe("a");
  expect(await titles("--by", "alex", "--priority", "urgent")).toBe("d");
  expect(await titles("-n", "1")).toBe("c");
  expect(await s.fuda("ls", "-p", "Fuda")).toBe("0 tickets; 1 more Done or Canceled (--all)\n");
  expect((await s.json("ls"))[0]).not.toHaveProperty("body");
});

test("search: every word, anywhere, in any case; Chinese too; title hits first", async () => {
  const s = scratch();
  s.store.create({ title: "Other", body: "one\nthe Desk lamp hums 書桌的燈會響\nthree" }, "a");
  s.store.create({ title: "Desk lamp", status: "Done" }, "a");
  s.store.create({ title: "Café", body: "x" }, "a");
  await s.fuda("comment", "3", "把開關換掉");
  const ids = async (...w: string[]) => (await s.json("search", ...w)).map((t: any) => t.id);
  expect(await ids("LAMP desk")).toEqual(["FUN-2", "FUN-1"]);
  expect(await ids("書桌", "hums")).toEqual(["FUN-1"]);
  expect(await ids("開關")).toEqual(["FUN-3"]);
  expect(await ids("cafe\u0301")).toEqual(["FUN-3"]);
  expect(await ids("lamp", "-s", "done")).toEqual(["FUN-2"]);
  expect(await ids("nothing")).toEqual([]);
  expect(await s.fuda("search", "響")).toContain("\n    the Desk lamp hums 書桌的燈會響\n1 ticket\n");
});

test("links: from either end, kept once, shown at both", async () => {
  const s = scratch();
  for (const title of ["a", "b", "c"]) s.store.create({ title }, "x");
  await s.fuda("link", "1", "blocks", "2");
  expect(await s.fuda("link", "2", "blocked-by", "1")).toBe("FUN-2 blocked-by FUN-1 already\n");
  await s.fuda("link", "3", "related", "1");
  await s.fuda("link", "1", "related", "3");
  await s.fuda("link", "1", "parent-of", "3");
  expect((await s.json("show", "1")).links).toEqual([{ kind: "blocks", id: "FUN-2" }, { kind: "related", id: "FUN-3" }]);
  expect((await s.json("show", "1")).backlinks).toEqual([{ kind: "parent-of", id: "FUN-3" }]);
  expect(await s.fuda("show", "2")).toContain("blocked-by FUN-1  a (Backlog)");
  await s.fuda("link", "2", "blocked-by", "1", "--remove");
  expect((await s.json("show", "2")).backlinks).toEqual([]);
  expect(await s.refused("link", "1", "blocks", "9")).toContain("there's no FUN-9");
  expect(await s.refused("link", "1", "blocks", "1")).toContain("itself");
  expect(await s.refused("link", "1", "eats", "2")).toContain("blocked-by");
});

test("a new description needs the rev of the one it replaces", async () => {
  const s = scratch();
  await s.fuda("new", "a");
  const { rev } = await s.json("edit", "1", "-b", "first");       // (there was none, so nothing to lose)
  expect(await s.refused("edit", "1", "-b", "mine")).toContain("--rev");
  await s.fuda("comment", "1", "a comment doesn't get in the way");
  await s.fuda("edit", "1", "-b", "second", "--rev", rev);
  expect(await s.refused("edit", "1", "-b", "third", "--rev", rev)).toContain("has changed since you read it");
  expect((await s.json("show", "1")).body).toBe("second");
});

test("text from stdin, whole; and nothing on stdin is a mistake", async () => {
  const s = scratch(), body = "`code` $HOME \"q\"\n\n書桌 " + "長".repeat(66_000);        // (just under the most a text may be)
  expect((await run(s.home, ["new", "a", "-b", "-"], { stdin: body + "\n" })).code).toBe(0);
  expect((await s.json("show", "1")).body).toBe(body);
  expect((await run(s.home, ["comment", "1", "-"], { stdin: "" })).err).toContain("nothing came on stdin");
  expect((await run(s.home, ["comment", "1", "-"], { stdin: new Uint8Array([0xff, 0xfe]) })).err).toContain("UTF-8");
  expect((await s.json("show", "1")).comments).toEqual([]);
});

test("mistakes: said plainly, exit 1, nothing changed", async () => {
  const s = scratch();
  await s.fuda("new", "a");
  const before = s.git("rev-parse", "HEAD");
  const said = async (...args: string[]) => (await s.refused(...args)).trim();
  expect(await said("nw", "x")).toContain(`there's no "nw"`);
  expect(await said("new")).toBe("fuda: it's: fuda new <title>");
  expect(await said("new", "two", "words")).toContain("quotes");
  expect(await said("new", " ")).toContain("title is empty");
  expect(await said("new", "x", "--colour", "red")).toContain("new has no --colour. It takes --body");
  expect(await said("new", "x", "-p")).toContain("--project needs a value");
  expect(await said("new", "x", "-p", "-l", "bug")).toContain("--project needs a value");
  expect(await said("new", "x", "-s", "todo", "-s", "done")).toContain("twice");
  expect(await said("move", "1", "later")).toContain("Backlog, Todo");
  expect(await said("show", "9")).toContain("there's no FUN-9");
  expect(await said("show", "../../etc")).toContain("isn't a ticket's number");
  expect(await said("edit", "1")).toContain("edit what?");
  expect(await said("comment", "1", " ")).toContain("empty");
  expect(await said("ls", "-n", "x")).toContain("--count");
  expect(s.git("rev-parse", "HEAD")).toBe(before);
  expect(s.git("status", "--porcelain")).toBe("");
});

test("moving a ticket to where it is says so, and leaves no trace", async () => {
  const s = scratch();
  await s.fuda("new", "a", "-s", "in progress");
  const before = s.git("rev-parse", "HEAD"), r = await run(s.home, ["move", "1", "In Progress"]);
  expect(r).toMatchObject({ code: 0, err: "fuda: no change: FUN-1 is In Progress already\n" });
  expect(s.git("rev-parse", "HEAD")).toBe(before);
});

test("only init starts a tracker, once, in an empty folder", async () => {
  const home = emptyFolder();
  expect((await run(home, ["new", "x"])).err).toContain("fuda init");
  expect(fs.existsSync(home)).toBe(false);
  expect((await run(home, ["init", "--prefix", "fun"])).code).toBe(1);
  expect((await run(home, ["init", "--prefix", "FUN"])).code).toBe(0);
  expect((await run(home, ["init", "--prefix", "FUN"])).err).toContain("already");
  const other = emptyFolder(); fs.mkdirSync(other); fs.writeFileSync(join(other, "mine"), "");
  expect((await run(other, ["init", "--prefix", "FUN"])).err).toContain("other things");
});

test("who wrote it: --by, else FUDA_BY, else the Claude session, else the user", async () => {
  const s = scratch(), env = { CLAUDE_CODE_SESSION_ID: "b4971dac-0b90-4d4c" };
  const by = async (args: string[], env?: Record<string, string>) => JSON.parse((await run(s.home, ["new", "x", "--json", ...args], { env })).out).by;
  expect(await by(["--by", "Kim"], { ...env, FUDA_BY: "Robin" })).toBe("Kim");
  expect(await by([], { ...env, FUDA_BY: "Robin" })).toBe("Robin");
  expect(await by([], env)).toBe("claude b4971dac");
  expect(await by([])).toBe("tester");
});

test("where it's run from can't reach it: a project's bunfig, .env, or git hook", async () => {
  const s = scratch(), project = emptyFolder(); fs.mkdirSync(project);
  fs.writeFileSync(join(project, "bunfig.toml"), `preload = ["./boom.ts"]\n`);
  fs.writeFileSync(join(project, "boom.ts"), `throw new Error("boom")`);
  fs.writeFileSync(join(project, ".env"), "FUDA_BY=wrong\n");
  Bun.spawnSync(["git", "init", "-q", project]);
  const r = await run(s.home, ["new", "x", "--json"], { cwd: project, env: { GIT_DIR: join(project, ".git"), GIT_INDEX_FILE: join(project, ".git/index"), GIT_AUTHOR_NAME: "wrong" } });
  expect(r).toMatchObject({ code: 0, err: "" });
  expect(JSON.parse(r.out).by).toBe("tester");
  expect(s.git("log", "-1", "--format=%an %s")).toBe("tester FUN-1 new: x");
  expect(fs.existsSync(join(project, ".git/index"))).toBe(false);
});

describe("export and import", () => {
  async function full() {
    const s = scratch();
    await s.fuda("new", "修燈", "-b", "## Comment · fake\n燈", "-p", "Home", "-l", "bug");
    await s.fuda("new", "b", "-s", "done"); await s.fuda("comment", "1", "說明"); await s.fuda("link", "1", "blocks", "2");
    return s;
  }
  test("all of it comes back the same, elsewhere; and numbers carry on after the highest", async () => {
    const from = await full(), to = scratch(), all = await from.fuda("export");
    const file = join(to.home, "../all.json"); fs.writeFileSync(file, all);
    expect(await to.fuda("import", file)).toBe("2 added\n");
    expect(await to.fuda("export")).toBe(all);
    expect(await to.fuda("import", file)).toBe("0 added, 2 here already\n");
    expect((await to.json("new", "next")).id).toBe("FUN-3");
    expect(fs.readFileSync(to.file("FUN-1"))).toEqual(fs.readFileSync(from.file("FUN-1")));
  });
  test("all or nothing: one bad ticket, or one that's different here, and nothing is written", async () => {
    const s = await full(), all = JSON.parse(await s.fuda("export")), before = s.git("rev-parse", "HEAD");
    const next = { ...all[1], id: "FUN-279" };
    const bring = (list: unknown) => run(s.home, ["import", "-"], { stdin: JSON.stringify(list) });
    expect((await bring([next, { ...all[0], title: "changed" }])).err).toContain("a different FUN-1 here already");
    expect((await bring([next, { ...next, id: "FUN-280", status: "Later" }])).err).toContain("FUN-280: status must be");
    expect((await bring([next, next])).err).toContain("twice");
    expect((await bring({})).err).toContain("a JSON list");
    expect((await run(s.home, ["import", "-"], { stdin: "[{" })).err).toContain("can't read stdin");
    expect(s.git("rev-parse", "HEAD")).toBe(before);
    expect(fs.readdirSync(join(s.home, "tickets")).length).toBe(2);
    expect((await bring([next])).out).toBe("1 added\n");
    expect((await s.json("new", "after")).id).toBe("FUN-280");
  });
});

test("closed: when it became Done or Canceled, and gone when it's opened again", async () => {
  const s = scratch();
  await s.fuda("new", "a");
  expect((await s.json("move", "1", "done")).closed).toBe((await s.json("show", "1")).updated);
  expect(await s.fuda("show", "1")).toContain(" · closed ");
  expect(await s.json("move", "1", "todo")).not.toHaveProperty("closed");
  expect((await s.json("new", "b", "-s", "canceled")).closed).toBeString();
});

test("a title, name or text that's far too long is refused, but a ticket that already has one still reads and moves", async () => {
  const s = scratch();
  expect(await s.refused("new", "a".repeat(501))).toContain("the title is 501 letters; the most is 500");
  await s.fuda("new", "燈".repeat(500));
  const big = await run(s.home, ["comment", "1", "-"], { stdin: "a".repeat(5_000_000) });
  expect([big.code, big.err]).toEqual([1, expect.stringContaining("the comment is 5000 KB; the most is 200 KB")]);
  expect(await s.refused("edit", "1", "-l", "b".repeat(501))).toContain("the label is 501 letters");
  s.store.import([{ id: "FUN-9", title: "c".repeat(600), status: "Todo", by: "x", created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z" }], "x");
  await s.fuda("move", "9", "done");
  expect((await s.json("show", "9")).status).toBe("Done");
});

test("pictures: kept beside the ticket in the same change, each under a name of its own, and only real ones", async () => {
  const s = scratch(), at = (name: string, bytes: Uint8Array) => { const file = join(emptyFolder(), name); fs.mkdirSync(dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
  const lamp = at("The [lamp] 燈.png", png()), other = at("the lamp.PNG", png(1)), jpg = at("photo.png", Buffer.from([0xff, 0xd8, 0xff, 1]));
  await s.fuda("new", "a", "-b", "Look:", "--picture", lamp);
  expect(s.store.read("FUN-1").body).toBe("Look:\n\n![The lamp 燈](files/FUN-1/the-lamp.png)");
  await s.fuda("comment", "1", "", "--picture", other, "--picture", lamp, "--picture", jpg);
  expect(s.store.read("FUN-1").comments[0]!.body).toBe("![the lamp](files/FUN-1/the-lamp-2.png)\n\n![The lamp 燈](files/FUN-1/the-lamp.png)\n\n![photo](files/FUN-1/photo.jpg)");
  expect(fs.readFileSync(join(s.home, "files/FUN-1/the-lamp-2.png"))).toEqual(png(1));
  expect(s.git("show", "--format=%s", "--name-only", "HEAD").split("\n")).toEqual(["FUN-1 comment", "", "files/FUN-1/photo.jpg", "files/FUN-1/the-lamp-2.png", "tickets/FUN-1.md"]);
  expect(s.git("status", "--porcelain")).toBe("");

  const before = s.git("rev-parse", "HEAD");
  expect(await s.refused("comment", "1", "x", "--picture", at("page.png", Buffer.from("<svg onload=alert(1)>")))).toContain('"page" isn\'t a picture Fuda can show');
  expect(await s.refused("new", "b", "--picture", at("big.png", Buffer.concat([png(), Buffer.alloc(10e6)])))).toContain('"big" is 10.0 MB; the most for a picture is 10');
  expect(await s.refused("comment", "1", "x", "--picture", "/nowhere.png")).toContain("I can't read /nowhere.png");
  expect(await s.refused("comment", "1", "")).toContain("the comment is empty");
  expect([s.git("rev-parse", "HEAD"), s.git("status", "--porcelain"), fs.readdirSync(join(s.home, "files"))]).toEqual([before, "", ["FUN-1"]]);
});
test("twelve sessions add a different picture of the same name at once: all twelve are kept", async () => {
  const s = scratch(), dir = emptyFolder(); s.store.create({ title: "a" }, "Robin");
  await Promise.all(Array.from({ length: 12 }, (_, n) => { fs.mkdirSync(join(dir, `${n}`), { recursive: true }); fs.writeFileSync(join(dir, `${n}/shot.png`), png(n + 1)); return s.fuda("comment", "1", `${n}`, "--picture", join(dir, `${n}/shot.png`)); }));
  const said = s.store.read("FUN-1").comments.map((c) => /^(\d+)\n\n!\[shot\]\((.+)\)$/.exec(c.body)!);
  expect(new Set(said.map((m) => m[2])).size).toBe(12);
  for (const [, n, file] of said) expect(fs.readFileSync(join(s.home, file!))).toEqual(png(Number(n) + 1));
});

describe("a project's icon", () => {
  const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${color}"/></svg>`;
  const at = (name: string, bytes: string | Uint8Array) => { const file = join(emptyFolder(), name); fs.mkdirSync(dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
  const wide = (file: string) => fs.readFileSync(file).readUInt32BE(16);                 // (a PNG says how wide it is there)

  test("any picture becomes a small PNG in the tracker's history, and can be changed and taken away", async () => {
    const s = scratch(), icon = join(s.home, "icons/Home.png");
    s.store.create({ title: "a", project: "Home" }, "Robin");
    expect(await s.fuda("icon", "home", at("logo.svg", svg("red")), "--by", "Robin")).toBe("Home has a new icon\n");
    expect([kindOf(fs.readFileSync(icon), ""), wide(icon)]).toEqual(["png", 128]);
    expect(s.git("show", "--format=%an: %s", "--name-only", "HEAD").split("\n")).toEqual(["Robin: Home: a new icon", "", "icons/Home.png"]);
    const first = fs.readFileSync(icon);
    await s.fuda("icon", "Home", at("logo.SVG", svg("blue")));
    expect(fs.readFileSync(icon).equals(first)).toBe(false);
    expect(await s.fuda("icon", "Home", "--remove")).toBe("Home has no icon\n");
    expect([fs.existsSync(icon), s.git("status", "--porcelain"), s.git("log", "-1", "--format=%s")]).toEqual([false, "", "Home: no icon"]);
  });
  test("what isn't a picture, or no project, is refused and leaves the icon alone", async () => {
    const s = scratch(); s.store.create({ title: "a", project: "Home" }, "Robin");
    await s.fuda("icon", "Home", at("a.svg", svg("red")));
    const before = s.git("rev-parse", "HEAD");
    expect(await s.refused("icon", "Home", at("notes.png", "only words"))).toContain('"notes.png" isn\'t a picture this Mac can read');
    expect(await s.refused("icon", "Home", "/nowhere.png")).toContain("I can't read /nowhere.png");
    expect(await s.refused("icon", "Hoem", at("a.svg", svg("blue")))).toContain('there\'s no project "Hoem". They are: Home');
    expect(await s.refused("icon", "Home")).toContain("it's: fuda icon <project> <file>");
    expect([s.git("rev-parse", "HEAD"), s.git("status", "--porcelain")]).toEqual([before, ""]);
  });
  test("whatever a project is called, its icon stays in its folder, under a name of its own", async () => {
    const s = scratch(), names = ["../../out", "a/b", "a-b", "..", "庭園", "庭".repeat(400), "庭".repeat(401), "100% \"it's\" <b>"], file = at("a.svg", svg("red"));
    s.store.import(names.map((project, i) => ({ id: `FUN-${i + 1}`, title: "a", project, status: "Todo", by: "x", created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z" })), "x");
    await Promise.all(names.map((n) => s.fuda("icon", n, file)));                              // (all at once)
    expect(fs.readdirSync(join(s.home, "icons")).filter((f) => f.endsWith(".png")).length).toBe(names.length);
    expect(s.git("status", "--porcelain")).toBe("");
  });
});
