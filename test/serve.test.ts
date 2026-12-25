import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import { join } from "node:path";
import { makeGuard, servedNames } from "../src/guard.ts";
import { render } from "../src/markdown.ts";
import { look, named } from "../src/named.ts";
import { kindOf } from "../src/pictures.ts";
import { serve } from "../src/serve.ts";
import { emptyFolder, png, run, scratch } from "./scratch.ts";

const stops: (() => unknown)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });
async function page() {
  const s = scratch(), folder = emptyFolder(); fs.mkdirSync(folder);          // (the person's home folder)
  const server = await serve(s.store, { port: 0, by: "Alex", home: folder });
  stops.push(() => server.stop());
  const at = `http://127.0.0.1:${server.port}`;
  return { ...s, server, at, folder,
    get: async (path: string) => (await fetch(at + path)).json(),
    post: async (path: string, body: object, headers = {}) => {
      const r = await fetch(at + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
      return { status: r.status, ...(await r.json()) };
    } };
}

describe("the guard", () => {
  const ask = async (headers: Record<string, string>, o: { method?: string; path?: string; extra?: string[] } = {}) =>
    (await makeGuard(5290, o.extra ?? [], null)(new Request(`http://localhost:5290${o.path ?? "/api/tickets"}`, { method: o.method ?? "GET", headers })))?.status ?? 200;
  const json = { host: "localhost:5290", "content-type": "application/json" };

  test("answers this Mac's own names on its port, and no other name", async () => {
    for (const host of ["localhost:5290", "127.0.0.1:5290", "[::1]:5290", "LOCALHOST:5290"]) expect(await ask({ host })).toBe(200);
    for (const host of ["evil.example", "evil.example:5290", "localhost", "localhost:80", "localhost:5290.evil.example", "127.0.0.1.nip.io:5290", ""]) expect(await ask({ host })).toBe(403);
    expect(await ask({ host: "mac.example.ts.net" }, { extra: ["mac.example.ts.net"] })).toBe(200);
  });
  test("refuses another site's page, whatever it sends", async () => {
    for (const origin of ["https://evil.example", "http://localhost:3000", "http://127.0.0.1:5290", "null", "file://", "http://localhost:5290.evil.example"])
      expect(await ask({ ...json, origin }, { method: "POST", path: "/api/change" })).toBe(403);
    expect(await ask({ ...json, origin: "http://localhost:5290" }, { method: "POST", path: "/api/change" })).toBe(200);
    for (const site of ["cross-site", "same-site"]) {
      const visit = { host: "localhost:5290", "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      expect(await ask(visit, { path: "/" })).toBe(200);                                   // (a link to the page, followed)
      expect(await ask(visit)).toBe(403);
      expect(await ask({ ...visit, "sec-fetch-dest": "iframe" }, { path: "/" })).toBe(403);
      expect(await ask({ ...visit, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }, { path: "/files/FUN-1/a.png" })).toBe(403);
    }
  });
  test("only JSON changes anything, and only by POST", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", ""]) expect(await ask({ ...json, "content-type": type }, { method: "POST" })).toBe(415);
    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS"]) expect(await ask(json, { method })).toBe(405);
  });
  test("knows the Tailscale names that lead to its port, and only those", () => {
    const status = { Web: { "mac.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:5290" } } }, "mac.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4480" } } }, "x.ts.net:443": { Handlers: { "/": { Proxy: "http://10.0.0.1:5290" } } } } };
    expect(servedNames(status, 5290)).toEqual(["mac.example.ts.net:443"]);
    expect(servedNames({}, 5290)).toEqual([]);
  });
});

describe("the server", () => {
  test("listens on this Mac only, and guards every path", async () => {
    const { at, server } = await page();
    const listening = Bun.spawnSync(["/usr/sbin/lsof", "-nP", `-iTCP:${server.port}`, "-sTCP:LISTEN", "-Fn"]).stdout.toString().split("\n").filter((l) => l.startsWith("n"));
    expect(listening).toEqual([`n127.0.0.1:${server.port}`]);
    for (const path of ["/", "/app.js", "/style.css", "/PaperMono.woff2", "/icon.svg", "/manifest.json", "/icon-512.png", "/api/tickets", "/api/search?q=a", "/api/ticket/FUN-1", "/api/events", "/files/FUN-1/a.png", "/pasted/0123456789abcdef.png", "/named/FUN-1/0/0", "/nowhere"]) {
      const r = await fetch(at + path, { headers: { host: "evil.example" } });
      expect([path, r.status]).toEqual([path, 403]);
      expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
  });
  test("installs as an app: its name and icons, and nothing more let in for them", async () => {
    const { at } = await page(), html = await (await fetch(at)).text(), linked = (rel: string) => new RegExp(`<link rel="${rel}" href="([^"]+)">`).exec(html)![1]!;
    const r = await fetch(at + linked("manifest")), app: any = await r.json();
    expect(r.headers.get("content-type")).toBe("application/manifest+json");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    expect(app).toMatchObject({ name: "Fuda", start_url: "/", display: "standalone" });
    for (const [src, sizes] of [[linked("apple-touch-icon"), "180x180"], ...app.icons.map((i: any) => [i.src, i.sizes])]) {
      const icon = await fetch(at + src), png = Buffer.from(await icon.arrayBuffer());
      expect([icon.headers.get("content-type"), `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`]).toEqual(["image/png", sizes]);
      expect((await fetch(at + src, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    }
  });
  test("gives the page, the list, a ticket, and what a search finds", async () => {
    const p = await page();
    p.store.create({ title: "修好書桌的燈", project: "Home", body: "It *flickers*." }, "Robin");
    p.store.create({ title: "Other", body: "the 燈 again" }, "Robin");
    p.store.link("FUN-1", "blocks", "FUN-2", "Robin");
    expect(await (await fetch(p.at)).text()).toContain("<title>Fuda</title>");
    await Bun.sleep(150);
    const all = await p.get("/api/tickets");
    expect(all.tickets.map((t: any) => [t.id, t.title, t.project])).toEqual([["FUN-1", "修好書桌的燈", "Home"], ["FUN-2", "Other", ""]]);
    expect(await p.get("/api/ticket/FUN-2")).toMatchObject({ id: "FUN-2", html: "<p>the 燈 again</p>\n", backlinks: [{ kind: "blocked-by", id: "FUN-1" }] });
    expect(await p.get(`/api/search?q=${encodeURIComponent("燈")}`)).toEqual([{ id: "FUN-1", match: "" }, { id: "FUN-2", match: "the 燈 again" }]);
    expect((await fetch(p.at + "/api/ticket/FUN-9")).status).toBe(400);
  });
  test("tells an open page about a change made by the command, and names a file it can't read", async () => {
    const p = await page();
    p.store.create({ title: "One" }, "Robin");
    await Bun.sleep(150);
    const reader = (await fetch(p.at + "/api/events")).body!.pipeThrough(new TextDecoderStream()).getReader();
    let heard = "";
    const until = async (what: string) => { while (!heard.includes(what)) heard += (await reader.read()).value ?? ""; };
    await run(p.home, ["move", "1", "done", "--by", "Max"]);
    await until('"status":"Done"');
    fs.writeFileSync(p.file("FUN-2"), "not a ticket");
    await until("FUN-2.md");
    expect((await p.get("/api/tickets")).tickets.map((t: any) => t.id)).toEqual(["FUN-1"]);
    await reader.cancel();
  });
  test("changes land in the files under the page's name, and a stale description is refused", async () => {
    const p = await page();
    expect((await p.post("/api/new", { title: "One", body: "first" })).ticket.id).toBe("FUN-1");
    const { rev } = await p.get("/api/ticket/FUN-1");
    expect((await p.post("/api/change", { id: "FUN-1", status: "Todo", priority: "High" })).row).toMatchObject({ status: "Todo", priority: "High" });
    p.store.change("FUN-1", "Max", (t) => { t.body = "second"; return "edit"; });
    expect((await p.post("/api/change", { id: "FUN-1", body: "mine", rev })).status).toBe(409);
    expect(p.store.read("FUN-1").body).toBe("second");
    expect((await p.post("/api/comment", { id: "FUN-1", body: "好" })).ticket.comments[0]).toMatchObject({ by: "Alex", html: "<p>好</p>\n" });
    expect(await p.post("/api/change", { id: "FUN-1", status: "Nope" })).toMatchObject({ status: 400, error: expect.stringContaining("status must be") });
    expect((await p.post("/api/change", { id: "FUN-1", status: "Done" }, { origin: "https://evil.example" })).status).toBe(403);
    expect(p.git("log", "-1", "--format=%an")).toBe("Alex");
  });
  test("a field someone else changed is refused when the page says what it expected", async () => {
    const p = await page();
    p.store.create({ title: "One" }, "Robin");
    p.store.change("FUN-1", "Max", (t) => { t.title = "Max's"; t.status = "Done"; return "x"; });
    for (const [to, was] of [[{ title: "Mine" }, { title: "One" }], [{ status: "Backlog" }, { status: "Todo" }]]) expect((await p.post("/api/change", { id: "FUN-1", ...to, was })).status).toBe(409);
    expect(p.store.read("FUN-1")).toMatchObject({ title: "Max's", status: "Done" });
    expect((await p.post("/api/change", { id: "FUN-1", title: "Mine", was: { title: "Max's" } })).status).toBe(200);
  });
  test("refuses what's far too long, and writes nothing of it", async () => {
    const p = await page();
    p.store.create({ title: "One" }, "Robin");
    const commits = () => p.git("rev-list", "--count", "HEAD"), before = commits();
    expect(await p.post("/api/change", { id: "FUN-1", title: "a".repeat(501) })).toMatchObject({ status: 400, error: expect.stringContaining("the most is 500") });
    expect(await p.post("/api/comment", { id: "FUN-1", body: "燈".repeat(70_000) })).toMatchObject({ status: 400, error: expect.stringContaining("the most is 200 KB") });
    expect((await fetch(p.at + "/api/comment", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "FUN-1", body: "a".repeat(5_000_000) }) })).status).toBe(413);
    expect(commits()).toBe(before);
  });
  test("a picture waits outside the tracker, and is kept with the text that names it", async () => {
    const p = await page(), data = png(7).toString("base64"), commits = () => Number(p.git("rev-list", "--count", "HEAD"));
    p.store.create({ title: "One" }, "Robin");
    const before = commits(), { path } = await p.post("/api/picture", { name: "a.png", data });
    expect(path).toMatch(/^pasted\/[0-9a-f]{16}\.png$/);
    const seen = await fetch(`${p.at}/${path}`);
    expect([seen.headers.get("content-type"), seen.headers.get("content-security-policy")?.slice(0, 18), Buffer.from(await seen.arrayBuffer())]).toEqual(["image/png", "default-src 'none'", png(7)]);
    expect([commits(), fs.existsSync(join(p.home, "files")), p.git("status", "--porcelain")]).toEqual([before, false, ""]);

    await p.post("/api/comment", { id: "FUN-1", body: `See ![the lamp](${path}) and ![](${path}), not https://x.example/${path}` });
    expect(p.store.read("FUN-1").comments[0]!.body).toBe(`See ![the lamp](files/FUN-1/the-lamp.png) and ![](files/FUN-1/picture.png), not https://x.example/${path}`);
    expect(await p.post("/api/new", { title: "Two", body: `![new](${path})` })).toMatchObject({ status: 200, ticket: { body: "![new](files/FUN-2/new.png)", html: expect.stringContaining('src="/files/FUN-2/new.png"') } });
    const { rev } = await p.get("/api/ticket/FUN-2");
    expect((await p.post("/api/change", { id: "FUN-2", body: `Again ![new](${path})`, rev: "old" })).status).toBe(409);
    expect((await p.post("/api/change", { id: "FUN-2", body: `Again ![new](${path})`, rev })).ticket.body).toBe("Again ![new](files/FUN-2/new.png)");
    expect([commits(), p.git("status", "--porcelain")]).toEqual([before + 3, ""]);
  });
  test("a project's icon: set, told to open pages, handed out under an address of its own, and taken away", async () => {
    const p = await page(), data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="red"/></svg>').toString("base64");
    p.store.create({ title: "One", project: "庭 / Garden" }, "Robin");
    while (!(await p.get("/api/tickets")).tickets.length) await Bun.sleep(20);
    expect((await p.get("/api/tickets")).icons).toEqual({});
    const events = (await fetch(`${p.at}/api/events`)).body!.getReader(), heard = async () => { for (let all = ""; ;) { all += new TextDecoder().decode((await events.read()).value); const m = /"icons":(\{[^}]*\})/.exec(all); if (m) return JSON.parse(m[1]!); } };

    const { status, icons } = await p.post("/api/icon", { project: "庭 / Garden", name: "logo.svg", data }), src = icons["庭 / Garden"];
    expect([status, src]).toEqual([200, expect.stringMatching(/^\/icons\/%E5%BA%AD%20%2F%20Garden\.png\?\d+$/)]);
    expect(await heard()).toEqual(icons);
    const seen = await fetch(p.at + src);
    expect([seen.status, seen.headers.get("content-type"), seen.headers.get("content-security-policy")?.slice(0, 18), Buffer.from(await seen.arrayBuffer()).subarray(1, 4).toString()]).toEqual([200, "image/png", "default-src 'none'", "PNG"]);
    expect(p.git("log", "-1", "--format=%an: %s")).toBe("Alex: 庭 / Garden: a new icon");

    for (const path of ["/icons/", "/icons/Home.png", "/icons/..%2Ffuda.json", "/icons/%2e%2e%2ffuda.json"]) expect((await fetch(p.at + path)).status).toBe(404);
    expect(await p.post("/api/icon", { project: "庭 / Garden", name: "a.png", data: Buffer.from("words").toString("base64") })).toMatchObject({ status: 400, error: expect.stringContaining("isn't a picture") });
    expect(await p.post("/api/icon", { project: "Home", data })).toMatchObject({ status: 400, error: "There's no project “Home”." });
    expect((await p.get("/api/tickets")).icons).toEqual(icons);

    expect(await p.post("/api/icon", { project: "庭 / Garden" })).toMatchObject({ status: 200, icons: {} });
    expect((await fetch(p.at + src)).status).toBe(404);
    await events.cancel();
  });
  test("refuses a file that isn't a picture, one that's too big, and a text whose picture isn't waiting any more", async () => {
    const p = await page(); p.store.create({ title: "One" }, "Robin");
    const send = (bytes: Uint8Array, name = "x.png") => p.post("/api/picture", { name, data: Buffer.from(bytes).toString("base64") });
    for (const fake of ["<svg onload=alert(1)>", "<!DOCTYPE html>", "", "%PDF-1.7", " \x89PNG\r\n\x1a\n"]) expect(await send(Buffer.from(fake, "latin1"))).toMatchObject({ status: 400, error: expect.stringContaining("isn't a picture") });
    expect(await send(Buffer.concat([png(), Buffer.alloc(10e6)]))).toMatchObject({ status: 400, error: expect.stringContaining("the most for a picture is 10") });
    expect((await p.post("/api/picture", { name: "x" })).status).toBe(400);
    expect(await p.post("/api/comment", { id: "FUN-1", body: "![lamp](pasted/0000000000000000.png)" })).toMatchObject({ status: 400, error: expect.stringContaining("“lamp” isn't waiting here any more") });
    expect(p.store.read("FUN-1").comments).toEqual([]);
    for (const path of ["/pasted/0000000000000000.png", "/pasted/..%2f..%2fetc%2fpasswd", "/pasted/x.png", "/pasted/"]) expect((await fetch(p.at + path)).status).toBe(404);
  });
  test("says from Linear for what Linear signed with its one account, and leaves the files alone", async () => {
    const p = await page();
    const at = "2026-12-01T00:00:00.000Z", old = { title: "Old", status: "Done", by: "The Account", created: at, updated: at, linear: { url: "https://linear.app/x" }, comments: [{ at, by: "The Account", body: "Built" }, { at, by: "Max", body: "Seen" }] };
    p.store.import([{ ...old, id: "FUN-1" }], "Max");
    p.store.create({ title: "New" }, "Robin");
    await Bun.sleep(150);
    const t = await p.get("/api/ticket/FUN-1");
    expect([t.by, ...t.comments.map((c: any) => c.by), (await p.get("/api/ticket/FUN-2")).by]).toEqual(["from Linear", "from Linear", "Max", "Robin"]);
    expect(p.store.read("FUN-1").by).toBe("The Account");
  });
  test("serves a ticket's own files, and nothing else on the disk", async () => {
    const p = await page();
    fs.mkdirSync(join(p.home, "files/FUN-1"), { recursive: true });
    for (const [name, text] of [["a.png", "png"], ["b.html", "<script>1</script>"], ["c.svg", "<svg/>"]] as const) fs.writeFileSync(join(p.home, "files/FUN-1", name), text);
    fs.symlinkSync("/etc/hosts", join(p.home, "files/FUN-1/d.png"));
    const got = async (path: string) => { const r = await fetch(p.at + path); return [r.status, r.headers.get("content-type"), r.headers.get("content-disposition")]; };
    expect(await got("/files/FUN-1/a.png")).toEqual([200, "image/png", null]);
    for (const f of ["b.html", "c.svg"]) expect(await got(`/files/FUN-1/${f}`)).toEqual([200, "application/octet-stream", "attachment"]);
    for (const f of ["/files/FUN-1/d.png", "/files/FUN-1/..%2f..%2ffuda.json", "/files/../fuda.json", "/files/FUN-1/.git", "/fuda.json", "/tickets/FUN-1.md"]) expect((await got(f))[0]).toBe(404);
  });
});

describe("the pictures and videos a ticket names by path", () => {
  const CLIP = fs.readFileSync(join(import.meta.dir, "clip.mp4"));
  test("are found however a ticket writes them, each once, and nothing else is", () => {
    const H = "/people/robin", of = (text: string) => named(text, H);
    expect(of(`**To look at:** \`~/Movies/trip.mp4\` on the Mac. See (\`${H}/a/b.png\`), "~/c.JPG", *~/d.webm*, 圖片「~/圖/e.png」 and ~/f_g-1.2.gif. Then \`~/f_g-1.2.gif\` again`))
      .toEqual(["~/Movies/trip.mp4", `${H}/a/b.png`, "~/c.JPG", "~/d.webm", "~/圖/e.png", "~/f_g-1.2.gif"]);
    expect(of("`~/My Movies/the trip.mov` ![x](~/a%20b.png) [y](<~/c d.mp4>) ![z](~/e.png \"title\")")).toEqual(["~/My Movies/the trip.mov", "~/a b.png", "~/c d.mp4", "~/e.png"]);
    for (const none of ["https://x.example/~/a.png", "https://x.example/people/robin/a.png", "files/FUN-1/a.png", "/api/a.png", "/people/max/a.png", "/people/robina/a.png", "/tmp/a.png", "~max/a.png", "a~/b.png", "~/a.png.bak", "~/a.png/b", "~/.ssh/id_ed25519", "~/notes.md", "```\nopen ~/a.png\n```", "~~~\n~/a.mp4\n~~~"])
      expect([none, of(none)]).toEqual([none, []]);
  });
  test("are handed out only if they're real ones, by how they start, and really in the home folder", async () => {
    const home = emptyFolder(), out = emptyFolder(), put = (name: string, bytes: string | Uint8Array, to = home) => { fs.mkdirSync(to, { recursive: true }); fs.writeFileSync(join(to, name), bytes); }, box = (brand: string) => Buffer.from(`\0\0\0\x1cftyp${brand}\0\0\0\x01`, "latin1");
    const say = async (name: string) => { const r = await look(`~/${name}`, home); return "why" in r ? r.why : r.type; };
    put("a.png", png()); put("clip.mp4", CLIP); put("really a clip.png", CLIP); put("phone.mov", box("qt  ")); put("w.webm", "\x1a\x45\xdf\xa3....webm");
    fs.writeFileSync(join(home, "w.webm"), Buffer.from("\x1a\x45\xdf\xa3\x9fB\x82\x84webm", "latin1"));
    expect(await Promise.all(["a.png", "clip.mp4", "really a clip.png", "phone.mov", "w.webm"].map(say))).toEqual(["image/png", "video/mp4", "video/mp4", "video/quicktime", "video/webm"]);
    put("key.png", "a secret, in plain words"); put("page.mp4", "<!DOCTYPE html><script>"); put("draw.png", "<svg onload=alert(1)>"); put("photo.mp4", box("heic")); put("song.mp4", box("M4A ")); put("empty.png", "");
    for (const no of ["key.png", "page.mp4", "draw.png", "photo.mp4", "song.mp4", "empty.png"]) expect([no, await say(no)]).toEqual([no, "isn't a picture or a video that Fuda can show"]);
    put("secret.png", png(), out); put("secret.png", png(), `${home}-too`);
    fs.symlinkSync(join(out, "secret.png"), join(home, "link.png")); fs.symlinkSync(out, join(home, "folder")); fs.symlinkSync(join(home, "a.png"), join(home, "inside.png")); fs.mkdirSync(join(home, "dir.png")); fs.symlinkSync(join(home, "loop.png"), join(home, "loop.png"));
    for (const no of ["link.png", "folder/secret.png", "../" + out.split("/").pop() + "/secret.png", "../" + home.split("/").pop() + "-too/secret.png"]) expect([no, await say(no)]).toEqual([no, "is really outside the home folder, so it isn't shown"]);
    expect([await say("inside.png"), await say("dir.png"), await say("gone.png"), await say("loop.png")]).toEqual(["image/png", "isn't a file", "isn't there any more", "can't be read"]);
  });
  test("come by ticket and place, in any piece that's asked for, and only while the ticket names them", async () => {
    const p = await page(), get = (path: string, headers = {}) => fetch(p.at + path, { headers });
    fs.writeFileSync(join(p.folder, "clip.mp4"), CLIP); fs.writeFileSync(join(p.folder, "a.png"), png());
    p.store.create({ title: "One", body: "See `~/clip.mp4` and `~/gone.png`." }, "Robin");
    await p.post("/api/comment", { id: "FUN-1", body: "![now](~/a.png)" });
    const t = await p.get("/api/ticket/FUN-1");
    expect(t.files).toEqual([{ path: "~/clip.mp4", src: "/named/FUN-1/0/0", video: true, still: expect.stringMatching(/^\/named\/FUN-1\/0\/0\/still\?\d+$/) }, { path: "~/gone.png", why: "isn't there any more" }]);
    expect(t.comments[0]).toMatchObject({ files: [{ path: "~/a.png", src: "/named/FUN-1/1/0", video: false }], html: '<p><span data-file="~/a.png">now</span></p>\n' });

    const whole = await get("/named/FUN-1/0/0");
    expect([whole.status, whole.headers.get("content-type"), whole.headers.get("accept-ranges"), whole.headers.get("x-content-type-options")]).toEqual([200, "video/mp4", "bytes", "nosniff"]);
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(CLIP);
    const n = CLIP.length;
    for (const [range, from, to] of [["bytes=0-1", 0, 1], ["bytes=100-", 100, n - 1], ["bytes=-50", n - 50, n - 1], [`bytes=${n - 5}-${n + 99}`, n - 5, n - 1]] as const) {
      const r = await get("/named/FUN-1/0/0", { range });
      expect([range, r.status, r.headers.get("content-range"), r.headers.get("content-type")]).toEqual([range, 206, `bytes ${from}-${to}/${n}`, "video/mp4"]);
      expect(Buffer.from(await r.arrayBuffer())).toEqual(CLIP.subarray(from, to + 1));
    }
    expect((await get("/named/FUN-1/0/0", { range: `bytes=${n}-` })).status).toBe(416);

    expect(await (await get("/named/FUN-1/0/1")).json()).toEqual({ error: "~/gone.png isn't there any more." });
    for (const none of ["/named/FUN-1/0/2", "/named/FUN-1/2/0", "/named/FUN-1/0/-1", "/named/FUN-1/0", "/named/FUN-1/0/~%2fa.png", "/named/~/a.png", "/named/FUN-1/0/0/../../../../a.png"]) expect([none, (await get(none)).status]).toEqual([none, 404]);
    expect((await get("/named/FUN-1/0/0", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    p.store.change("FUN-1", "Robin", (t) => { t.body = "Nothing to see."; return "edit"; });
    expect((await get("/named/FUN-1/0/0")).status).toBe(404);
    expect([fs.existsSync(join(p.home, "files")), p.git("status", "--porcelain")]).toEqual([false, ""]);        // (nothing was copied into the tracker)
  });
  test("a video has a small still, a new one when it changes; one that macOS can't read has none, and holds nothing up", async () => {
    const p = await page(), at = join(p.folder, "clip.mp4"), still = async () => (await p.get("/api/ticket/FUN-1")).files.map((f: any) => f.still), get = (path: string) => fetch(p.at + path);
    fs.writeFileSync(at, CLIP); fs.writeFileSync(join(p.folder, "cut.mp4"), CLIP.subarray(0, 300)); fs.writeFileSync(join(p.folder, "a.png"), png());
    fs.writeFileSync(join(p.folder, "w.webm"), Buffer.from("\x1a\x45\xdf\xa3\x9fB\x82\x84webm", "latin1"));
    p.store.create({ title: "One", body: "`~/clip.mp4` `~/cut.mp4` `~/w.webm` `~/a.png`" }, "Robin");
    const [clip, cut, ...none] = await still();
    expect(none).toEqual([undefined, undefined]);
    const start = performance.now(), slow = get(cut).then((r) => [r.status, performance.now() - start > 1000]);              // (given up after a few seconds)
    const r = await get(clip), bytes = Buffer.from(await r.arrayBuffer());
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control"), kindOf(bytes, "")]).toEqual([200, "image/jpeg", "private, max-age=31536000, immutable", "jpg"]);
    expect(performance.now() - start).toBeLessThan(4000);
    expect(await slow).toEqual([404, true]);
    const again = performance.now(); expect((await get(cut)).status).toBe(404); expect(performance.now() - again).toBeLessThan(1000);       // (it isn't tried again)
    for (const no of ["/named/FUN-1/0/3/still", "/named/FUN-1/0/4/still", "/named/FUN-1/0/0/stills"]) expect([no, (await get(no)).status]).toEqual([no, 404]);
    fs.utimesSync(at, new Date(), new Date(Date.now() + 5000));
    expect((await still())[0]).not.toBe(clip);
  }, 20_000);
});

describe("a ticket's Markdown", () => {
  test("can't run anything or load anything from elsewhere", () => {
    const html = render(`<script>alert(1)</script> <img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](JaVaScRiPt:alert(1)) [c](data:text/html,x) [d](//evil.example)
![e"><img src=x onerror=alert(1)>](https://evil.example/x.png) ![f](files/FUN-1/../../fuda.json) ![g](/api/tickets)

>>> <img src=x onerror=alert(1)>

in

>>>`);
    const tags: string[] = [], links: string[] = [];
    new HTMLRewriter().on("*", { element(e) { tags.push(e.tagName); for (const [k, v] of e.attributes) { expect(k).toBeOneOf(["href", "target", "rel", "alt"]); if (k === "href") links.push(v); } } }).transform(html);
    expect(tags).not.toContain("script");
    expect(tags).not.toContain("img");
    expect(links).toEqual(["https://evil.example/x.png"]);
  });
  test("shows its own pictures, and folds what Linear folded", () => {
    expect(render("![lamp](files/FUN-1/a.png)")).toContain('<img src="/files/FUN-1/a.png" alt="lamp"');
    expect(render(">>> Agent notes\n\n- a\n\n>>>\n\nafter")).toBe("<details><summary>Agent notes</summary><ul>\n<li>a</li>\n</ul>\n</details><p>after</p>\n");
    expect(render("```\n>>> not a fold\n```")).toContain("&gt;&gt;&gt; not a fold");
    expect(render(">>> never closed\n\ntext")).toContain("text");
  });
});
