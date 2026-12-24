// `fuda serve --on-change "<command>"`: runs a command of the user's after tickets change. The command is only ever the
// one the server was started with, and it isn't told what changed: it reads that itself, with fuda.
import { start } from "./command.ts";

export type OnChange = ReturnType<typeof onChange>;

/** Many changes at once make one run: it waits until they've been quiet for `settle`, but not past `most`.
 *  One run at a time, stopped after `limit`. A run that fails is one line in the log, and the next change tries again. */
export function onChange(command: string, { settle = 1000, most = 5000, limit = 30_000, log = console.error as (line: string) => void } = {}) {
  let since = 0, soon: Timer | undefined, running: ReturnType<typeof start> | undefined, stopped = false;

  function changed() {
    since ||= Date.now();
    if (running || stopped) return;                 // (a run under way looks at `since` when it ends)
    clearTimeout(soon);
    soon = setTimeout(run, Math.max(0, Math.min(settle, since + most - Date.now())));
  }
  async function run() {
    since = 0;
    running = start(command, { limit });
    const { why, said } = await running.done;
    running = undefined;
    if (stopped) return;
    if (why) log(`${new Date().toLocaleString("sv")} --on-change ${why}${said && `: ${said}`}`);
    if (since) changed();
  }
  return { changed, stop() { stopped = true; clearTimeout(soon); running?.kill(); } };
}
