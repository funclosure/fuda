// A tracker in a scratch folder for each test, and the real command run on it. Never the person's own tickets.
import { afterAll } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";

export const FUDA = join(import.meta.dir, "../bin/fuda");
const root = fs.mkdtempSync(join(tmpdir(), "fuda-test-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** the smallest PNG there is, in as many different ones as you like */
export const png = (n = 0) => Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.from(n ? String(n) : "")]);

let count = 0;
export const emptyFolder = () => join(root, `${++count}`);

/** runs the real command there, as its own process */
export async function run(home: string, args: string[], o: { stdin?: string | Uint8Array; env?: Record<string, string>; cwd?: string } = {}) {
  const p = Bun.spawn([FUDA, ...args], {
    cwd: o.cwd, env: { PATH: process.env.PATH!, USER: "tester", FUDA_HOME: home, ...o.env },
    stdin: o.stdin === undefined ? "ignore" : Buffer.from(o.stdin as string), stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

export function scratch() {
  const home = emptyFolder(), store = Store.init(home, "FUN");
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", home, ...args]).stdout.toString().trim();
  return {
    home, store, git,
    file: (id: string) => join(home, "tickets", `${id}.md`),
    /** runs it and expects it to work: gives what it printed */
    async fuda(...args: string[]) {
      const r = await run(home, args);
      if (r.code) throw new Error(`fuda ${args.join(" ")}: ${r.err}`);
      return r.out;
    },
    async json(...args: string[]) { return JSON.parse(await this.fuda(...args, "--json")); },
    /** runs it and expects it to refuse: gives what it said */
    async refused(...args: string[]) {
      const r = await run(home, args);
      if (!r.code) throw new Error(`fuda ${args.join(" ")} should have failed, and said: ${r.out}`);
      return r.err;
    },
  };
}
