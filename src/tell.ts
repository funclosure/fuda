// `fuda serve --tell "<command>"`: what's commented on the page goes to whoever works on the ticket. Who that is, and how
// to reach them, only the command knows: docs/tell.md is what it's asked and what it answers.
import { start } from "./command.ts";
import { FudaError, oneLine, type Told } from "./ticket.ts";

export type Teller = ReturnType<typeof teller>;

export function teller(command: string, { ask = 5000, send = 200_000 } = {}) {
  const running = new Set<() => void>(), last = new Map<string, Promise<unknown>>();
  let stopped = false;
  /** runs it with this on stdin, and gives what it says, each JSON object on its own line */
  async function run(q: object, limit: number, hear: (said: any) => void) {
    const c = start(command, { limit, input: JSON.stringify(q) + "\n", line(text) { try { const o = JSON.parse(text); if (o && typeof o === "object") hear(o); } catch {} } });
    running.add(c.kill);
    try { return await c.done; } finally { running.delete(c.kill); }
  }
  const name = (v: unknown) => typeof v === "string" ? oneLine(v).slice(0, 200) : "";

  return {
    /** who'd get a comment on this ticket (null: nobody), and who else could */
    async who(ticket: object): Promise<{ to: string | null; others: string[] }> {
      let said: any;
      const end = await run({ do: "who", ticket }, ask, (o) => { said = o; });
      if (end.why || !said) throw new FudaError(end.late ? `no answer in ${ask / 1000} s` : end.said || end.why || "the command didn't say");
      const to = name(said.to) || null;
      return { to, others: [...new Set<string>((Array.isArray(said.others) ? said.others : []).map(name))].filter((n) => n && n !== to) };
    },
    /** passes one on, after the ones before it to the same name. `now` hears what's becoming of it, and the end is given back;
     *  nothing, if the server stops first */
    async send(to: string, q: () => object, now: (told: Told) => void): Promise<Told | undefined> {
      const before = last.get(to), mine = (async (): Promise<Told | undefined> => {
        await before;
        if (stopped) return;
        let state = "", at = to;
        const end = await run({ do: "send", to, ...q() }, send, (o) => { state = o.state; at = name(o.to) || at; if (state === "waking") now({ to: at, state }); });
        if (stopped) return;
        if (!end.why && state === "sent") return { to: at, state };
        return { to, state: "not sent", why: end.late ? `no answer in ${send / 1000} s` : oneLine(end.said || end.why || "the command didn't say that it was").replace(/\.$/, "") };
      })();
      const done = mine.catch(() => {});                 // (one that goes wrong doesn't hold up the next)
      last.set(to, done);
      try { return await mine; } finally { if (last.get(to) === done) last.delete(to); }
    },
    stop() { stopped = true; running.forEach((kill) => kill()); },
  };
}
