// A ticket's pictures: which kinds there are, told by how the file itself starts, and what one is called when it's kept.
// And a project's icon.
import fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FudaError } from "./ticket.ts";

export const KINDS: Record<string, { type: string; starts: RegExp }> = {
  png: { type: "image/png", starts: /^\x89PNG\r\n\x1a\n/ }, jpg: { type: "image/jpeg", starts: /^\xff\xd8\xff/ },
  gif: { type: "image/gif", starts: /^GIF8[79]a/ }, webp: { type: "image/webp", starts: /^RIFF[^]{4}WEBP/ },
};
export const isKind = (kind: string, bytes: Uint8Array) => KINDS[kind]!.starts.test(Buffer.from(bytes.subarray(0, 16)).toString("latin1"));

/** its kind, which is also how its file's name ends. Refuses what isn't a picture, or is too big for the history */
export function kindOf(bytes: Uint8Array, name: string): string {
  if (bytes.length > 10e6) throw new FudaError(`"${name}" is ${(bytes.length / 1e6).toFixed(1)} MB; the most for a picture is 10`);
  const kind = Object.keys(KINDS).find((k) => isKind(k, bytes));
  if (!kind) throw new FudaError(`"${name}" isn't a picture Fuda can show: a PNG, JPEG, GIF or WebP`);
  return kind;
}

/** a file's name as the words that stand for the picture in the text */
export const wordsFor = (file: string) => basename(file).replace(/\.[^.]*$/, "").replace(/[[\]\\\s]+/g, " ").trim() || "picture";
/** the name to keep it under (one case: to a Mac, A.png is a.png) */
export const plainName = (words: string) => words.normalize("NFKD").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80).replace(/^-+|-+$/g, "").toLowerCase() || "picture";

/** any picture this Mac can read (an SVG or an app's .icns too), as a PNG small enough for a list: a project's icon */
export function iconFrom(bytes: Uint8Array, name: string): Uint8Array {
  const dir = fs.mkdtempSync(join(tmpdir(), "fuda-icon-")), from = join(dir, /\.svg$/i.test(name) ? "from.svg" : "from"), to = join(dir, "icon.png");     // (an SVG is only known by its name)
  try {
    fs.writeFileSync(from, bytes);
    Bun.spawnSync(["/usr/bin/sips", "-s", "format", "png", "-Z", "128", from, "--out", to], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 20_000 });
    if (!fs.existsSync(to)) throw new FudaError(`"${basename(name)}" isn't a picture this Mac can read`);
    return fs.readFileSync(to);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
