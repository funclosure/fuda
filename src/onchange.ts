// `fuda serve --on-change "<command>"`: runs a command of the user's after tickets change. The command is only ever the
// one the server was started with, and it isn't told what changed: it reads that itself, with fuda.

export type OnChange = ReturnType<typeof onChange>;

/** Many changes at once make one run: it waits until they've been quiet for `settle`, but not past `most`.
 *  One run at a time, stopped after `limit`. A run that fails is one line in the log, and the next change tries again. */
export function onChange(command: string, { settle = 1000, most = 5000, limit = 30_000, log = console.error as (line: string) => void } = {}) {
  let since = 0, soon: Timer | undefined, running: Bun.Subprocess | undefined, stopped = false;
  // (its whole group: what the command started goes with it)
  const kill = () => { try { process.kill(-running!.pid, "SIGKILL"); } catch {} };

  function changed() {
    since ||= Date.now();
    if (running || stopped) return;                 // (a run under way looks at `since` when it ends)
    clearTimeout(soon);
    soon = setTimeout(run, Math.max(0, Math.min(settle, since + most - Date.now())));
  }
  async function run() {
    since = 0;
    let said = "", late = false, why = "";
    try {
      const p = running = Bun.spawn(["/bin/sh", "-c", command], { stdin: "ignore", stdout: "ignore", stderr: "pipe", detached: true });
      const timer = setTimeout(() => { late = true; kill(); }, limit);
      const heard = (async () => { const d = new TextDecoder(); for await (const c of p.stderr) said = (said + d.decode(c, { stream: true })).slice(-2000); })().catch(() => {});
      const code = await p.exited;
      clearTimeout(timer);
      await Promise.race([heard, Bun.sleep(200)]);  // (something it left running may hold stderr open for ever)
      if (late) why = `took longer than ${limit / 1000} s and was stopped`;
      else if (code) why = `failed (${p.signalCode ?? `exit ${code}`})`;
    } catch (e: any) { why = `couldn't start: ${e.message}`; }
    running = undefined;
    if (stopped) return;
    const last = said.trim().split(/[\r\n]+/).pop()!.slice(-300);
    if (why) log(`${new Date().toLocaleString("sv")} --on-change ${why}${last && `: ${last}`}`);
    if (since) changed();
  }
  return { changed, stop() { stopped = true; clearTimeout(soon); if (running) kill(); } };
}
