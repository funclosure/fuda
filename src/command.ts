// Runs a command of the user's: only ever one the server was started with (--on-change, --tell), never anything from a ticket.

/** `why` it went wrong, if it did; `said`: the last line it wrote to stderr; `late`: it was stopped at the limit */
export interface Ended { why?: string; said: string; late?: boolean }

/** `input` goes to its stdin, `line` hears each line of its stdout */
export function start(command: string, { limit, input, line }: { limit: number; input?: string; line?: (text: string) => void }) {
  let p: Bun.Subprocess | undefined, late = false, err = "", out = "";
  // (its whole group: what the command started goes with it)
  const kill = () => { try { if (p) process.kill(-p.pid, "SIGKILL"); } catch {} };
  const hear = async (from: unknown, take: (text: string) => void) => { const d = new TextDecoder(); for await (const c of from as AsyncIterable<Uint8Array>) take(d.decode(c, { stream: true })); };
  const done = (async (): Promise<Ended> => {
    try {
      p = Bun.spawn(["/bin/sh", "-c", command], { stdin: input === undefined ? "ignore" : Buffer.from(input), stdout: line ? "pipe" : "ignore", stderr: "pipe", detached: true });
      const timer = setTimeout(() => { late = true; kill(); }, limit);
      const heard = Promise.allSettled([hear(p.stderr, (s) => { err = (err + s).slice(-2000); }),
        ...(line ? [hear(p.stdout, (s) => { const lines = (out + s).split("\n"); out = lines.pop()!.slice(-1e6); lines.forEach(line); })] : [])]);
      const code = await p.exited;
      clearTimeout(timer);
      await Promise.race([heard, Bun.sleep(1000)]);      // (something it left running may hold them open for ever)
      if (out) line!(out);
      const said = err.trim().split(/[\r\n]+/).pop()!.slice(-300);
      return late ? { late, said, why: `took longer than ${limit / 1000} s and was stopped` } : code ? { said, why: `failed (${p.signalCode ?? `exit ${code}`})` } : { said };
    } catch (e: any) { return { said: "", why: `couldn't start: ${e.message}` }; }
  })();
  return { done, kill };
}
