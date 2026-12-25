// The pictures and videos on this Mac that a ticket names by path, so the page can show them from wherever it's open.
// They stay where they are. Naming one is what makes it viewable: the page asks by ticket and place, never by path, and
// each time it's asked, the file is looked for in the ticket's text again and looked at again.
import fs from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isKind, KINDS } from "./pictures.ts";

export const HOME = homedir();
const END = "\\.(?:png|jpe?g|gif|webp|mp4|m4v|mov|webm)";
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** a link's address that is such a file */
export const ADDRESS = new RegExp(`^(?:~|/[^/]).*${END}$`, "i");
const unescaped = (s: string) => { try { return decodeURI(s); } catch { return s; } };

/** the files a text names, each once, in order: `in code, spaces and all`, as a picture's or a link's address, or as a word */
export function named(text: string, home = HOME): string[] {
  const from = `(?:~|${literal(home)})/`, found = new Set<string>();
  const every = new RegExp(`\`\\s*(${from}[^\`\\n]*${END})\\s*\``
    + `|\\]\\(\\s*(?:<(${from}[^<>\\n]*${END})>|(${from}[^\\s()]*${END}))(?=[\\s)])`
    + `|(?<![^\\s("'“‘「*_])(${from}[^\\s\`"'<>|()]*${END})(?![\\w/-]|\\.\\w)`, "gi");
  let fence = "";                                     // (a block of code quotes commands and logs; it isn't there to be looked at)
  for (const line of text.split("\n")) {
    const ticks = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (ticks) { if (!fence) fence = ticks; else if (ticks.startsWith(fence)) fence = ""; continue; }
    if (!fence) for (const m of line.matchAll(every)) found.add(m[1] ?? m[4] ?? unescaped(m[2] ?? m[3]!));
  }
  return [...found];
}

/** what a video's file says it is, in its first bytes. (Photos and sound start with "ftyp" too, under other names) */
function videoType(head: Uint8Array): string | undefined {
  const s = Buffer.from(head).toString("latin1"), brand = s.slice(4, 8) === "ftyp" && s.slice(8, 12);
  if (brand) return brand === "qt  " ? "video/quicktime" : /^(hei|hev|mif|msf|avi|M4A|M4B|M4P|crx)/.test(brand) ? undefined : "video/mp4";
  return s.startsWith("\x1a\x45\xdf\xa3") && s.includes("webm") ? "video/webm" : undefined;
}

export type Looked = { file: string; type: string; changed: number } | { why: string };
/** the file itself, if it may be handed out: a real picture or video, and really inside the home folder */
export const look = (path: string, home = HOME): Promise<Looked> => Promise.race([check(path, home),
  Bun.sleep(3000).then(() => ({ why: "can't be read just now" }))]);              // (a file macOS asks about, or fetches from iCloud, can take for ever)
async function check(path: string, home: string): Promise<Looked> {
  try {
    const file = await fs.realpath(path.replace(/^~/, home));
    if (!file.startsWith(await fs.realpath(home) + "/")) return { why: "is really outside the home folder, so it isn't shown" };
    const stat = await fs.stat(file);
    if (!stat.isFile()) return { why: "isn't a file" };
    const head = await Bun.file(file).slice(0, 64).bytes(), kind = Object.keys(KINDS).find((k) => isKind(k, head)), type = kind ? KINDS[kind]!.type : videoType(head);
    return type ? { file, type, changed: Math.round(stat.mtimeMs) } : { why: "isn't a picture or a video that Fuda can show" };
  } catch (e: any) { return { why: ["ENOENT", "ENOTDIR"].includes(e.code) ? "isn't there any more" : "can't be read" }; }
}

/** a still from a video, as a small JPEG, made by macOS; null if it can't. (It never comes back from a video it can't read, so it gets a few seconds) */
export async function stillOf(video: string, stop: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  const dir = await fs.mkdtemp(join(tmpdir(), "fuda-still-")), to = join(dir, "still.jpg");
  const run = (...command: string[]) => Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 5000, signal: stop }).exited;
  try {
    await run("/usr/bin/qlmanage", "-t", "-s", "852", "-o", dir, video);
    await run("/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", "70", join(dir, `${basename(video)}.png`), "--out", to);
    return await fs.readFile(to).catch(() => null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
