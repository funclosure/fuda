import { describe, expect, test } from "bun:test";
import { check, format, parse, type Ticket } from "../src/ticket.ts";

const at = "2026-12-23T01:02:03.000Z";
const make = (more: object = {}): Ticket => check({ id: "FUN-1", title: "A", status: "Todo", by: "me", created: at, updated: at, ...more });
const read = (text: string) => parse(Buffer.from(text));
const again = (t: Ticket) => read(format(t));

describe("a ticket reads back exactly as it was", () => {
  const texts = {
    "Chinese": "修好書桌的燈：開關沒有反應。\n\n「引號」、全形，還有 emoji 🪔 和罕用字 𠮷",
    "lines that look like Fuda's own": "---\ntitle: \"no\"\n---\n\n## Comment · 2026-12-23T01:02:03.000Z · someone\n\n\\## Comment · x\n\\\\## Comment · y",
    "code": "    indented first line\n```sh\necho \"$HOME\" `x` \\n\n```\n\ttab",
    "odd separators": "a\u2028## Comment · b\u2029c\u0000d\u0085e",
  };
  for (const [name, body] of Object.entries(texts)) test(name, () => {
    const t = make({ title: body, body, labels: [body, "true", "null", "12"], project: body, comments: [{ at, by: "書僮 · x", body }, { at, by: "b", body: "" }] });
    expect(t.body).toBe(body);
    expect(again(t)).toEqual(t);
    expect(again(again(t))).toEqual(t);
  });
  test("fields Fuda doesn't know are kept", () => {
    const t = make({ due: "2027-01-01", more: { a: [1, null] } });
    expect(again(t)).toEqual(t);
    expect(again(t).more).toEqual({ a: [1, null] });
  });
});

test("whom a comment went to is kept in its heading, whatever the names", () => {
  for (const by of ["Alex", "書僮 · x", "a → b", 'x · {"to":'] ) for (const why of [undefined, 'it said "no" · {}\u2028## Comment · x', "}"]) {
    const t = make({ comments: [{ at, by, body: "a", told: { to: 'k "a" · {b}', state: why ? "not sent" : "sent", why } }, { at, by, body: "" }, { at, by, body: '{"to":"x"}' }] });
    expect(again(t)).toEqual(t);
    expect(t.comments.map((c) => !!c.told)).toEqual([true, false, false]);
  }
  expect(format(make({ comments: [{ at, by: "Alex", body: "Hi", told: { to: "desk", state: "sent" } }] }))).toContain(`\n## Comment · ${at} · Alex · {"to":"desk","state":"sent"}\n\nHi\n`);
  for (const told of ['{"to":"desk"}', '{"to":"desk","state":"lost"}', '{"to":"desk",}']) expect(() => read(format(make()) + `\n## Comment · ${at} · Alex · ${told}\n`)).toThrow();
});

test("a file someone wrote by hand is fine without quotes, with Windows line ends", () => {
  const t = read(`---\nid: FUN-1\ntitle: 修燈: now\nstatus: In Progress\nby: Alex\ncreated: ${at}\nupdated: ${at}\n---\nHello\n`.replaceAll("\n", "\r\n"));
  expect(t).toEqual(make({ title: "修燈: now", status: "In Progress", by: "Alex", body: "Hello" }));
});

describe("a file that can't be read says why", () => {
  const good = format(make({ body: "x", comments: [{ at, by: "b", body: "c" }] }));
  const cases: [string, string | Uint8Array, RegExp][] = [
    ["empty", "", /empty/],
    ["not text", new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x00]), /UTF-8/],
    ["cut off in the fields", good.slice(0, 60), /fields/],
    ["a broken field", good.replace('"A"', '"A'), /can't read this line: title/],
    ["a git conflict", good.replace("title", "<<<<<<< HEAD\ntitle"), /can't read this line: <<<<<<< HEAD/],
    ["a field twice", good.replace("title:", "status: \"Done\"\ntitle:"), /status twice/],
    ["a status that isn't one", good.replace("Todo", "Later"), /status must be one of/],
    ["a missing field", good.replace(/^by.*\n/m, ""), /by must be text/],
    ["a comment's heading", good.replace(`Comment · ${at}`, "Comment · yesterday"), /comments must be/],
  ];
  for (const [name, bytes, why] of cases) test(name, () => {
    expect(() => parse(Buffer.from(bytes as string))).toThrow(why);
  });
});
