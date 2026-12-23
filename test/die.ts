// Run by crash.test.ts: changes a ticket in the folder given, and is killed (as by kill -9) at the moment given.
import fs from "node:fs";
import { Store, type Put } from "../src/store.ts";

const [home, moment, what] = process.argv.slice(2);
const die = () => { process.kill(process.pid, "SIGKILL"); Bun.sleepSync(1000); };
const ticket = (path: unknown) => String(path).endsWith(".md");
const { writeFileSync, renameSync } = fs, { spawnSync } = Bun;

if (moment === "half written") fs.writeFileSync = ((fd: number, text: string) => {
  if (typeof text !== "string" || !text.startsWith("---")) return writeFileSync(fd, text);
  writeFileSync(fd, text.slice(0, text.length / 2)); die();
}) as typeof fs.writeFileSync;
if (moment === "before the rename") fs.renameSync = (from, to) => { if (ticket(to)) die(); renameSync(from, to); };
if (moment === "before the commit") fs.renameSync = (from, to) => { renameSync(from, to); if (ticket(to)) die(); };
if (moment === "while git commits") Bun.spawnSync = ((cmd: string[], o: any) => {
  if (cmd[1] !== "commit") return spawnSync(cmd, o);
  Bun.spawn(cmd, { cwd: o.cwd, env: o.env, stdin: "ignore", stdout: "ignore", stderr: "ignore" }); die();      // (git goes on without us)
}) as typeof Bun.spawnSync;

const store = Store.open(home);
const picture = (put: Put) => `![shot](${put("shot", Buffer.from("GIF89a"))})`;
if (what === "new") store.create({ title: "new" }, "victim", (t, put) => { t.body = picture(put); });
else store.change("FUN-1", "victim", (t, put) => { t.title = "after"; t.comments.push({ at: t.created, by: "victim", body: picture(put) }); return "edit"; });
