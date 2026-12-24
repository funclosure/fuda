// A ticket's Markdown as HTML that's safe to put in the page: tickets are written by agents, and quote anything.
// Raw HTML is shown as text, links go only to web and mail addresses, and pictures only come from the tracker's files/.
import { ADDRESS } from "./named.ts";

const OPTIONS = { noHtmlBlocks: true, noHtmlSpans: true, tables: true, strikethrough: true, tasklists: true, autolinks: true };
const FILE = /^\/?(files\/[A-Z][A-Z0-9]*-\d+\/[A-Za-z0-9_-][\w.-]*)$/;

const markdown = (text: string): string => (Bun as any).markdown.html(text, OPTIONS);
const safe = (html: string) => new HTMLRewriter()
  .on("a", { element(a) {
    const to = a.getAttribute("href") ?? "", file = FILE.exec(to)?.[1];
    if (file) a.setAttribute("href", `/${file}`);
    else if (!/^(https?:\/\/|mailto:)/i.test(to)) { a.removeAttribute("href"); if (ADDRESS.test(to)) a.setAttribute("data-file", to); return; }      // (a file of this Mac: named.ts)
    a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer");
  } })
  .on("img", { element(img) {
    const from = img.getAttribute("src") ?? "", file = FILE.exec(from)?.[1];
    if (file) { img.setAttribute("src", `/${file}`); img.setAttribute("loading", "lazy"); return; }
    // (elsewhere: a link, so that opening a ticket never asks another server for anything)
    const name = attr(img.getAttribute("alt") || "picture");
    img.replace(/^https?:\/\//i.test(from) ? `<a href="${attr(from)}" target="_blank" rel="noopener noreferrer">${name}</a>` : `<span${ADDRESS.test(from) ? ` data-file="${attr(from)}"` : ""}>${name}</span>`, { html: true });
  } })
  .transform(html);
const attr = (s: string) => s.replace(/&(?!(amp|lt|gt|quot|#\d+);)/g, "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** folded sections, as Linear writes them (">>> Agent notes" … ">>>", or with +++), and everything around them */
export function render(text: string): string {
  const out: string[] = [];
  let part: string[] = [], fold: string | null = null, mark = "", fence = "";
  const flush = () => { const html = safe(markdown(part.join("\n"))); part = []; return html; };
  for (const line of text.split("\n")) {
    const ticks = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (ticks) { if (!fence) fence = ticks; else if (ticks.startsWith(fence)) fence = ""; }
    const open: RegExpExecArray | false | null = !fence && fold === null && /^(>>>|\+\+\+) +(\S.*)$/.exec(line);
    if (open) { out.push(flush()); fold = open[2]!; mark = open[1]!; }
    else if (!fence && fold !== null && line.trim() === mark) { out.push(`<details><summary>${Bun.escapeHTML(fold)}</summary>${flush()}</details>`); fold = null; }
    else part.push(line);
  }
  if (fold !== null) part.unshift(`${mark} ${fold}`);     // (never closed: as it's written)
  out.push(flush());
  return out.join("");
}
