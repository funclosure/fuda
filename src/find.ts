// Search, for the command and the page: every word must be there, in any case, in the title, labels, description or comments.
import { fold, type Ticket } from "./ticket.ts";

export interface Hit { t: Ticket; inTitle: boolean; match: string }     // (match: the line it was found on, unless it's the title)

export function find(tickets: Ticket[], query: string): Hit[] {
  const wanted = fold(query).split(/\s+/).filter(Boolean);
  return tickets.flatMap((t): Hit[] => {
    const said = [t.body, ...t.comments.map((c) => c.body)].join("\n");
    const title = fold(`${t.id} ${t.title} ${t.labels.join(" ")}`), everything = `${title}\n${fold(said)}`;
    if (!wanted.every((w) => everything.includes(w))) return [];
    const inTitle = wanted.every((w) => title.includes(w));
    const line = inTitle ? "" : said.split("\n").find((l) => wanted.some((w) => fold(l).includes(w)))?.trim() ?? "";
    return [{ t, inTitle, match: line.length > 120 ? around(line, wanted) : line }];
  }).sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || (a.t.updated < b.t.updated ? 1 : -1));
}

/** the part of a long line around the first word found */
function around(line: string, wanted: string[]): string {
  const at = Math.max(0, Math.min(...wanted.map((w) => fold(line).indexOf(w)).filter((i) => i >= 0)) - 40);
  return `${at ? "…" : ""}${line.slice(at, at + 120).toWellFormed()}…`;
}
