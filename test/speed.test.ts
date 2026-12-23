import { expect, test } from "bun:test";
import { run, scratch } from "./scratch.ts";

// Real processes, start to finish. The limits are several times what it takes here, so a busy Mac doesn't fail them.
test("5,000 tickets", async () => {
  const s = scratch(), at = new Date().toISOString();
  const statuses = ["Backlog", "Todo", "In Progress", "In Review", "Done", "Canceled"];
  const list = Array.from({ length: 5000 }, (_, i) => ({
    id: `FUN-${i + 1}`, title: `修好第 ${i + 1} 件事 and a few words`, status: statuses[i % 6], project: `Project ${i % 12}`, labels: [`l${i % 7}`],
    links: i ? [{ kind: "related", id: `FUN-${i}` }] : [], by: "me", created: at, updated: at, body: "Some words about the thing. 這是一段說明。\n".repeat(35) + `needle${i}`,
    comments: [{ at, by: "me", body: "說了一些話" }, { at, by: "you", body: "and an answer" }],
  }));
  const times: string[] = [];
  const time = async (limit: number, args: string[], stdin?: string) => {
    const start = performance.now(), r = await run(s.home, args, { stdin }), took = performance.now() - start;
    expect(r).toMatchObject({ code: 0, err: "" });
    times.push(`${args.slice(0, 2).join(" ").padEnd(20)} ${took.toFixed(0).padStart(5)} ms`);
    expect(took).toBeLessThan(limit);
    return r.out;
  };
  await time(30_000, ["import", "-"], JSON.stringify(list));
  expect((await time(1500, ["ls"])).split("\n").length).toBeGreaterThan(3000);
  expect(JSON.parse(await time(1500, ["search", "needle4321", "--json"])).map((t: any) => t.id)).toEqual(["FUN-4322"]);
  await time(1500, ["show", "2500"]);
  await time(1500, ["new", "One more"]);
  await time(1500, ["new", "One more", "-p", "project 3"]);
  await time(1500, ["move", "2500", "done"]);
  await time(1500, ["comment", "2500", "x"]);
  await time(3000, ["export"]);
  console.log(times.join("\n"));
}, 60_000);
