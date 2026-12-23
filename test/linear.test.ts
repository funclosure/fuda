// Bringing tickets in from Linear, with made-up ones in the shape Linear gives them.
import { expect, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { bring, joinPages } from "../tools/linear.ts";
import { scratch } from "./scratch.ts";

const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T01:02:03.000Z`;
const comment = (n: number, body: string) => ({ id: `c${n}`, createdAt: day(n), updatedAt: day(n), author: { name: "Sam" }, body, url: "u", replies: [] });
const issue = (n: number, more: object = {}) => ({
  id: `uuid${n}`, identifier: `FUN-${n}`, title: `t${n}`, status: "Todo", statusType: "unstarted", priority: "No priority", project: { name: "Home" }, labels: [], relations: [],
  parentIssue: null, creator: { name: "Sam" }, createdAt: day(1), updatedAt: day(1), completedAt: null, canceledAt: null, startedAt: null, archivedAt: null, assignee: null,
  projectMilestone: null, description: "", comments: [], attachments: [], url: `https://linear.app/x/issue/FUN-${n}`, estimate: null, stateHistory: [1], ...more,
});
const picture = (signature: string) => `<linear-image quality="preview">{"type":"image","attrs":{"src":"https://uploads.linear.app/a/b?signature=${signature}","alt":"the lamp.png"}}</linear-image>`;

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
const answer = (bytes: Uint8Array, type = "image/png", status = 200) => async () => new Response(bytes as Uint8Array<ArrayBuffer>, { status, headers: { "content-type": type } });

test("the first time: everything has its place, and what hasn't is named", async () => {
  const { store } = scratch();
  const r = await bring(store, [
    issue(1, {
      title: "修燈", status: "Done", priority: "High", labels: [{ name: "ui" }, { name: "Bug" }], completedAt: day(5), estimate: "3", projectMilestone: { name: "First" },
      description: `See <issue id="x" label="FUN-2" href="h" />, <pull-request id="x" label="a/b#2" href="https://pr" /> and \`<id>\`.\n\n${picture("abc")}\n\n<linear-embed node-type="video">{"src":"https://uploads.linear.app/v","title":null}</linear-embed>`,
      relations: [{ relationType: "related", direction: "outbound", issue: { identifier: "FUN-2" } }, { relationType: "blocks", direction: "outbound", issue: { identifier: "FUN-2" } }],
      comments: [comment(3, "later"), comment(2, "<issue id=\"x\" label=\"FUN-2\" href=\"h\" />")], attachments: [{ id: "a", title: "PR", url: "https://pr" }],
    }),
    issue(2, {
      creator: null, project: null, status: "Canceled", canceledAt: day(4), archivedAt: day(6), parentIssue: { identifier: "FUN-1" },
      relations: [{ relationType: "related", direction: "inbound", issue: { identifier: "FUN-1" } }, { relationType: "blockedBy", direction: "inbound", issue: { identifier: "FUN-1" } }],
    }),
  ], answer(png, "image/png", 401));
  expect(r).toMatchObject({ added: ["FUN-1", "FUN-2"], saved: [], not: ["FUN-1: the lamp.png: Linear answered 401"], changed: [], left: [], onlyInTheExport: { estimate: 1, stateHistory: 2 } });
  expect(store.read("FUN-1")).toEqual({
    id: "FUN-1", title: "修燈", status: "Done", priority: "High", project: "Home", labels: ["Bug", "ui"], links: [{ kind: "blocks", id: "FUN-2" }, { kind: "related", id: "FUN-2" }],
    by: "Sam", created: day(1), updated: day(1), closed: day(5),
    body: "See FUN-2, [a/b#2](https://pr) and `<id>`.\n\n![the lamp.png](https://uploads.linear.app/a/b)\n\n[video](https://uploads.linear.app/v)",
    comments: [{ at: day(2), by: "Sam", body: "FUN-2" }, { at: day(3), by: "Sam", body: "later" }],
    linear: { url: "https://linear.app/x/issue/FUN-1", milestone: "First", attachments: [{ title: "PR", url: "https://pr" }] },
  });
  expect(store.read("FUN-2")).toMatchObject({ by: "Linear", project: "", closed: day(4), links: [{ kind: "child-of", id: "FUN-1" }], linear: { archived: day(6) } });
  expect(store.create({ title: "next" }, "me").id).toBe("FUN-3");
});

test("again: Linear's changes come in, Fuda's stay, and where both changed Fuda's is kept and named", async () => {
  const s = scratch(), { store } = s;
  const first = [
    issue(1, { description: picture("one"), comments: [comment(2, "a"), comment(3, "b")] }), issue(2), issue(3, { labels: [{ name: "old" }] }), issue(4), issue(5)];
  await bring(store, first, answer(png));
  const commits = () => Number(s.git("rev-list", "--count", "HEAD")), before = commits();
  expect(await bring(store, first)).toMatchObject({ added: [], changed: [], left: [], clash: [] });
  // (a new signature on the same picture isn't a change)
  expect(await bring(store, first.with(0, issue(1, { description: picture("two"), comments: first[0]!.comments })))).toMatchObject({ changed: [] });
  expect(commits()).toBe(before);

  store.change("FUN-1", "me", (t) => { t.comments.push({ at: day(9), by: "me", body: "mine" }); return "comment"; });
  store.change("FUN-2", "me", (t) => { t.title = "mine"; t.status = "In Progress"; return "edit"; });
  store.change("FUN-3", "me", (t) => { t.labels.push("mine"); return "edit"; });
  expect(store.create({ title: "Fuda's own" }, "me").id).toBe("FUN-6");
  const r = await bring(store, [
    issue(1, { description: "rewritten", updatedAt: day(10), comments: [comment(2, "a"), comment(3, "b, edited"), comment(8, "c")] }),
    issue(2, { title: "Linear's", priority: "Low", updatedAt: day(10) }),
    issue(3, { labels: [{ name: "new" }], status: "Done", completedAt: day(10), updatedAt: day(10) }),
    issue(4, { updatedAt: day(10) }),
    issue(6), issue(7),
  ]);
  expect(r).toMatchObject({
    added: ["FUN-7"], clash: ["FUN-6"], gone: ["FUN-5"], left: ["FUN-2: title"],
    changed: ["FUN-1: body, an edited comment, a comment", "FUN-2: priority", "FUN-3: status, labels", "FUN-4: dates"],
  });
  expect(store.read("FUN-1").body).toBe("rewritten");
  expect(store.read("FUN-1").comments.map((c) => c.body)).toEqual(["a", "b, edited", "c", "mine"]);
  expect(store.read("FUN-2")).toMatchObject({ title: "mine", status: "In Progress", priority: "Low" });
  expect(store.read("FUN-3")).toMatchObject({ labels: ["mine", "new"], status: "Done", closed: day(10) });
  expect(store.read("FUN-4").updated).toBe(day(10));
  expect(store.read("FUN-6").title).toBe("Fuda's own");
  expect(store.create({ title: "next" }, "me").id).toBe("FUN-8");
});

test("pictures: saved beside the tickets under a plain name, once, and no signed link is written anywhere", async () => {
  const s = scratch(), { store } = s, two = picture("key1").replace("/a/b", "/a/c").replace("the lamp.png", "../../The lamp!.PNG");
  const sample = picture("").replace("?signature=", "").replace("/a/b", "/sample");
  const list = (k: string) => [issue(14, { description: `${picture(k)} and ${two}\n${sample}`, comments: [comment(2, `[a.pdf](https://uploads.linear.app/pdf?signature=${k})`)] })];
  const other = Buffer.concat([png, Buffer.from("other")]);
  const r = await bring(store, list("key1"), (url) => answer(url.includes("/a/c") ? other : png)());
  expect(r.saved).toEqual(["files/FUN-14/the-lamp.png  0 KB", "files/FUN-14/the-lamp-2.png  0 KB"]);
  expect(r.not).toEqual(["FUN-14: 1 files that aren't pictures"]);
  expect(store.read("FUN-14").body).toBe("![the lamp.png](files/FUN-14/the-lamp.png) and ![../../The lamp!.PNG](files/FUN-14/the-lamp-2.png)\n![the lamp.png](https://uploads.linear.app/sample)");
  expect(fs.readFileSync(join(s.home, "files/FUN-14/the-lamp.png"))).toEqual(png);
  expect(fs.readFileSync(join(s.home, "files/FUN-14/the-lamp-2.png"))).toEqual(other);
  expect(await bring(store, list("key2"), async () => { throw new Error("asked again"); })).toMatchObject({ saved: [], changed: [] });
  expect(Bun.spawnSync(["grep", "-rlE", "signature|key[12]", s.home]).stdout.toString()).toBe("");
  expect(s.git("log", "-p", "--all")).not.toMatch(/signature|key[12]/);
});

test("a picture that isn't what it says, or too much of them, isn't saved", async () => {
  const { store } = scratch(), list = [issue(1, { description: picture("k") })];
  expect((await bring(store, list, answer(Buffer.from("<html>")))).not[0]).toContain("isn't the png it says it is");
  expect((await bring(store, list, answer(png, "text/html"))).not[0]).toContain("sent as text/html");
  expect(store.read("FUN-1").body).toContain("(https://uploads.linear.app/a/b)");
  // (and a later run that gets it puts it in its place)
  const other = scratch().store;
  await bring(other, list, answer(png, "image/png", 401));
  expect(await bring(other, list, answer(png))).toMatchObject({ saved: ["files/FUN-1/the-lamp.png  0 KB"], changed: ["FUN-1: body"] });
  expect(other.read("FUN-1").body).toBe("![the lamp.png](files/FUN-1/the-lamp.png)");
  await expect(bring(store, list, answer(Buffer.concat([png, Buffer.alloc(21e6)])))).rejects.toThrow("21.0 MB");
});

test("a page that's missing or overlaps stops it", () => {
  const page = (offset: number, hasMore: boolean, ...n: number[]) => ({ page: { offset, hasMore }, issues: n.map((i) => issue(i)) });
  expect(joinPages([page(2, false, 3), page(0, true, 1, 2)]).length).toBe(3);
  expect(() => joinPages([page(0, true, 1, 2)])).toThrow("last page is missing");
  expect(() => joinPages([page(0, true, 1, 2), page(4, false, 5)])).toThrow("don't join up");
  expect(() => joinPages([page(0, true, 1, 2), page(2, false, 2)])).toThrow("twice");
});
