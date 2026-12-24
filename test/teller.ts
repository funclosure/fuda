// A stand-in for the command of `fuda serve --tell`. It writes down what it was asked, and does what the comment says.
import fs from "node:fs";
import { join } from "node:path";
const dir = process.argv[2]!, q = JSON.parse(await Bun.stdin.text()), say = (o: object) => console.log(JSON.stringify(o)), fail = (why: string) => { console.error(`Traceback, or whatever\n${why}`); process.exit(3); };
const file = (name: string) => join(dir, name), until = async (name: string) => { while (!fs.existsSync(file(name))) await Bun.sleep(10); };
fs.appendFileSync(file("asked"), JSON.stringify({ args: process.argv.slice(3), ...q }) + "\n");
if (q.do === "who") {
  if (fs.existsSync(file("who-fails"))) fail("The room isn't open.");
  if (fs.existsSync(file("who-hangs"))) await Bun.sleep(60_000);
  console.log("a line that isn't JSON");
  say({ to: "desk", others: ["hall", "desk", "fuda", 7, "hall"] });
} else {
  const b: string = q.comment.body;
  if (b.includes("wake")) { say({ state: "waking" }); await until("awake"); }
  if (b.includes("refuse") && !fs.existsSync(file("mended"))) fail("desk didn't wake up.");
  if (b.includes("hang")) { say({ state: "waking" }); fs.writeFileSync(file("pid"), String(process.pid)); await Bun.sleep(60_000); }
  if (!b.includes("silent")) say({ state: "sent", ...(b.includes("elsewhere") ? { to: "hall" } : {}) });
  fs.appendFileSync(file("sent"), b + "\n");
}
