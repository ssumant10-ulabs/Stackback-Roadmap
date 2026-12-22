import { doc, onSnapshot, setDoc, type Unsubscribe } from "firebase/firestore";
import { fbDb } from "./firebase";

/** The Sprint tab, read from the "Stackback - Tickets & Sprint" Google Sheet.
 *
 *  One way only: the sheet is the source and nothing here writes to it. Every tab named
 *  "Sprint ..." is a sprint, dated from its name. What the team does on the dashboard (start,
 *  env, assignees, day, priority, weekly focus) is an overlay kept in `app/sprintSheet`, so a
 *  sync never wipes it. For Assignee and Status an overlay only stands while the sheet cell
 *  still says what it said when the edit was made: once the sheet changes that cell, the
 *  sheet wins. */

export type Kind = "issue" | "roadmap";
export type Env = "local" | "stage" | "prod";
export type Status = "Not started" | "Ongoing" | "Review" | "Done";
export type Prio = "P0" | "P1" | "P2";
export type Focus = "issues" | "roadmap" | "mixed" | "off";
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri";

export const STATUS: Status[] = ["Not started", "Ongoing", "Review", "Done"];
export const ENV: [Env, string][] = [["local", "Local"], ["stage", "Stage"], ["prod", "Production"]];
export const ENVL: Record<string, string> = Object.fromEntries(ENV);
export const CYCLE: Focus[] = ["issues", "roadmap", "mixed", "off"];
export const FLABEL: Record<Focus, string> = { issues: "Issues", roadmap: "Roadmap", mixed: "Mixed", off: "Off" };
export const DEFAULT_TEMPLATE: Record<Weekday, Focus> = { mon: "issues", tue: "issues", wed: "roadmap", thu: "roadmap", fri: "roadmap" };
export const MAIN = ["#", "Module", "Epic (L1)", "Task (L2)", "Roadmap / Issue", "Assignee", "Status"];

/** A row exactly as the sheet holds it, merged cells carried down. */
export interface SheetRow {
  key: string; num: string; mod: string; epic: string; task: string;
  kindText: string; who: string; status: string;
}
export interface SheetTab { name: string; rows: SheetRow[] }

/** What the dashboard changed on a row. `baseWho` / `baseStatus` are the sheet cells as they
 *  were when the edit was made. */
export interface RowEdit {
  who?: string[] | null; status?: Status | null; env?: Env | "" | null;
  day?: string | null; prio?: Prio | null; started?: string | null; done?: string | null;
  baseWho?: string | null; baseStatus?: string | null;
}
export interface SprintEdits { focus?: Record<string, Focus>; reason?: string; rows?: Record<string, RowEdit> }
export interface SheetDoc {
  tabs?: SheetTab[]; syncedAt?: string; syncedBy?: string;
  template?: Record<Weekday, Focus>;
  sprints?: Record<string, SprintEdits>;
}

/** A row as the Sprint tab shows it: sheet values with the overlay applied. */
export interface Row {
  key: string; num: string; ord: number; mod: string; epic: string; task: string;
  kind: Kind; kindText: string; who: string[]; whoText: string | null;
  status: Status; statusText: string | null; env: Env | "";
  prio: Prio; day: string | null; started: string; done: string;
}

/* ---- dates --------------------------------------------------------------------------- */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WDK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const dm = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export function today(): Date { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }

export interface Sprint { name: string; start: Date | null; end: Date | null }
export interface Day { k: string; wd: Weekday; d: string; n: string }

/** "Sprint 17-20 Nov", "Sprint 30-4 Dec" (crosses a month), "Sprint 28 Nov-2 Dec". A tab
 *  whose end date would be more than two months ahead is read as last year's. */
export function parseTab(name: string, now = today()): { start: Date; end: Date } | null {
  const m = String(name).match(/^Sprint\s+(\d{1,2})(?:\s*([A-Za-z]{3,}))?\s*[-\u2013]\s*(\d{1,2})\s*([A-Za-z]{3,})/i);
  if (!m) return null;
  const em = MONTHS.indexOf(m[4].slice(0, 3).toLowerCase()); if (em < 0) return null;
  const sd = +m[1], ed = +m[3];
  let sm = m[2] ? MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) : em; if (sm < 0) sm = em;
  if (!m[2] && sd > ed) sm = (em + 11) % 12;
  let end = new Date(now.getFullYear(), em, ed);
  if (+end - +now > 60 * 864e5) end = new Date(now.getFullYear() - 1, em, ed);
  const start = new Date(end.getFullYear() - (sm > em ? 1 : 0), sm, sd);
  return end >= start && +end - +start <= 31 * 864e5 ? { start, end } : null;
}
/** Working days of a sprint; a tab with no readable dates gets a plain Mon-Fri. */
export function daysOf(sp: Sprint): Day[] {
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
  if (!sp.start || !sp.end) return (["mon", "tue", "wed", "thu", "fri"] as Weekday[]).map((w) => ({ k: "day-" + w, wd: w, d: cap(w), n: "" }));
  const out: Day[] = [];
  for (const d = new Date(sp.start); d <= sp.end; d.setDate(d.getDate() + 1)) {
    const w = d.getDay(); if (w > 0 && w < 6) out.push({ k: iso(d), wd: WDK[w] as Weekday, d: cap(WDK[w]), n: dm(d) });
  }
  return out;
}
export function sprintsOf(tabs: SheetTab[]): Sprint[] {
  return tabs.map((t) => ({ name: t.name, ...(parseTab(t.name) || { start: null, end: null }) }))
    .sort((a, b) => (a.start ? +a.start : -1) - (b.start ? +b.start : -1));
}
/** This week's sprint if there is one, else the latest that has started. */
export function defaultSprint(sps: Sprint[], now = today()): number {
  const i = sps.findIndex((s) => s.start && s.end && now >= s.start && now <= s.end); if (i >= 0) return i;
  let k = -1; sps.forEach((s, j) => { if (!s.start || s.start <= now) k = j; }); return Math.max(0, k);
}

/* ---- reading a tab ------------------------------------------------------------------- */
const norm = (x: unknown) => String(x ?? "").trim();
export const rowKey = (mod: string, epic: string, task: string) => `${mod}|${epic}|${task}`.toLowerCase().replace(/\s+/g, " ");

/** A grid of display values, row 1 the Sprint header. Merged cells read blank: Module carries
 *  down; Epic carries down only onto a row with its own task and no epic. Throws when row 1
 *  is not the Sprint header, so a tab that is not a sprint is skipped. */
export function parseGrid(grid: string[][]): SheetRow[] {
  if (!grid.length) throw new Error("empty");
  const head = grid[0].map(norm);
  if (!head.includes("Task (L2)")) throw new Error("not a sprint tab");
  const ix = (h: string) => head.indexOf(h);
  const out: SheetRow[] = []; const seen = new Set<string>();
  let mod = "", epic = "";
  for (const c of grid.slice(1)) {
    const g = (h: string) => (ix(h) >= 0 ? norm(c[ix(h)]) : "");
    const m = g("Module"), e = g("Epic (L1)"), task = g("Task (L2)");
    if (m) { mod = m; epic = ""; }
    if (e) epic = e; else if (!task) continue;
    let key = rowKey(mod, epic, task); while (seen.has(key)) key += "+"; seen.add(key);
    out.push({ key, num: g("#"), mod, epic, task, kindText: g("Roadmap / Issue"), who: g("Assignee"), status: g("Status") });
  }
  return out;
}
/** Names in an Assignee cell. Only plain names count, so a cell cannot smuggle markup in. */
export const splitWho = (s: string) => s.split(/,|&|\band\b/).map(norm).filter((n) => /^[A-Za-z][A-Za-z .'-]{0,29}$/.test(n));
export const joinWho = (a: string[]) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " & " + a[a.length - 1]);

/** "Ongoing (Stage)" → Ongoing on stage. A status the app does not know is kept word for word. */
export function readStatus(raw: string): { status: Status; env: Env | ""; statusText: string | null } {
  if (!raw) return { status: "Not started", env: "", statusText: null };
  const sm = raw.match(/^(.*?)\s*(?:\((local|stage|production)\))?$/i)!;
  const ENVS: Record<string, Env> = { local: "local", stage: "stage", production: "prod" };
  const env: Env | "" = sm[2] ? ENVS[sm[2].toLowerCase()] : "";
  const st = STATUS.find((x) => x.toLowerCase() === norm(sm[1]).toLowerCase());
  if (!st) return { status: "Not started", env, statusText: raw };
  if (st === "Not started") return { status: st, env: "", statusText: null };
  return { status: env === "prod" ? "Done" : st, env, statusText: null };
}
export const statusCell = (r: Row) => r.statusText != null ? r.statusText : r.status === "Not started" ? "" : r.status + (r.env ? ` (${ENVL[r.env]})` : "");

export function effective(tab: SheetTab, edits: SprintEdits | undefined): Row[] {
  return tab.rows.map((s, ord) => {
    const e = edits?.rows?.[s.key] || {};
    const whoMine = e.who != null && e.baseWho === s.who;
    const stMine = e.status != null && e.baseStatus === s.status;
    const sheetSt = readStatus(s.status);
    const who = whoMine ? e.who! : splitWho(s.who);
    return {
      key: s.key, num: s.num, ord, mod: s.mod, epic: s.epic, task: s.task,
      kind: /issue/i.test(s.kindText) ? "issue" : "roadmap", kindText: s.kindText,
      who, whoText: whoMine ? null : s.who || null,
      status: stMine ? e.status! : sheetSt.status, statusText: stMine ? null : sheetSt.statusText,
      env: stMine ? (e.env || "") : sheetSt.env,
      prio: e.prio || "P2", day: e.day ?? null, started: e.started || "", done: e.done || "",
    };
  });
}
/** The overlay for a row after a dashboard edit: the row's current values, pinned to what
 *  the sheet says now. */
export function editOf(r: Row, s: SheetRow): RowEdit {
  return {
    who: r.who, status: r.status, env: r.env, day: r.day, prio: r.prio,
    started: r.started || null, done: r.done || null, baseWho: s.who, baseStatus: s.status,
  };
}

/* ---- Firestore ----------------------------------------------------------------------- */
const ref = () => { const db = fbDb(); return db ? doc(db, "app", "sprintSheet") : null; };
export function subscribeSheet(on: (d: SheetDoc) => void): Unsubscribe | null {
  const r = ref(); if (!r) return null;
  return onSnapshot(r, (snap) => on((snap.data() as SheetDoc) || {}));
}
export async function saveSheet(patch: SheetDoc): Promise<void> {
  const r = ref(); if (!r) throw new Error("Firestore is not configured");
  await setDoc(r, patch, { merge: true });
}

/* ---- the Apps Script web app (read-only) ---------------------------------------------- */
/* Kept per signed-in user, so another account on the same browser does not inherit it. */
let who = "";
export const setConnUser = (email: string | null | undefined) => { who = (email || "").toLowerCase(); };
const connKey = () => "sb-sprint-pull:" + who;
export interface Conn { url: string; token: string }
export function getConn(): Conn | null {
  if (!who) return null;
  try { return JSON.parse(localStorage.getItem(connKey()) || "null"); } catch { return null; }
}
export function setConn(c: Conn | null) { if (!who) return; if (c) localStorage.setItem(connKey(), JSON.stringify(c)); else localStorage.removeItem(connKey()); }
/** What people paste: the /exec link, the same with ?query or a trailing slash, or just the
 *  deployment ID (AKfycb...). */
export function normalizeUrl(raw: string): string {
  let u = raw.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (/^AKfy[\w-]{20,}$/.test(u)) u = `https://script.google.com/macros/s/${u}/exec`;
  return u;
}
/* Personal accounts get /macros/s/ID/exec; Workspace accounts often /a/macros/DOMAIN/s/ID/exec. */
export const validUrl = (u: string) => /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(u);

async function call<T>(c: Conn, body: Record<string, unknown>): Promise<T> {
  /* text/plain keeps it a simple request, which Apps Script answers without a preflight. */
  const res = await fetch(c.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...body, token: c.token }) });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || "The sheet refused the request");
  return j as T;
}
/** Read every "Sprint ..." tab. Tabs whose row 1 is not the Sprint header are skipped. */
export async function readAllTabs(c: Conn): Promise<{ tabs: SheetTab[]; skipped: string[] }> {
  const { tabs } = await call<{ tabs: string[] }>(c, { action: "tabs" });
  const out: SheetTab[] = [], skipped: string[] = [];
  for (let i = 0; i < tabs.length; i += 5) {
    const part = await Promise.all(tabs.slice(i, i + 5).map((t) =>
      call<{ values: string[][] }>(c, { action: "read", tab: t }).then((j) => ({ t, values: j.values }))));
    /* A failed read throws above and aborts the whole sync, so a network blip can never
       save a partial list over the team's sprints. Only a tab that was read but is not a
       sprint (no Sprint header) is skipped. */
    for (const { t, values } of part) {
      try { out.push({ name: t, rows: parseGrid(values) }); } catch { skipped.push(t); }
    }
  }
  return { tabs: out, skipped };
}

/* ---- the 7-column format, for Copy for sheet and CSV --------------------------------- */
/** A cell starting with = + - @ would run as a formula when pasted or opened in a
 *  spreadsheet; a leading apostrophe makes Sheets and Excel keep it as text. */
export const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? "'" + v : v);
export const mainRow = (r: Row) => [r.num, r.mod, r.epic, r.task, r.kindText || (r.kind === "issue" ? "Issue" : "Roadmap"), r.whoText != null ? r.whoText : joinWho(r.who), statusCell(r)];
const escH = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
/** An HTML table whose rowspans paste into Sheets as merged Module / Epic cells, plus TSV. */
export function buildMain(rows: Row[]): { html: string; tsv: string } {
  const list = rows.slice().sort((a, b) => a.ord - b.ord);
  const span = (i: number, key: (r: Row) => string) => { let n = 1; while (i + n < list.length && key(list[i + n]) === key(list[i])) n++; return n; };
  const modKey = (r: Row) => r.mod, epKey = (r: Row) => r.mod + "\u0001" + r.epic;
  const cell = (v: string) => escH(v).replace(/\n/g, "<br>");
  const values: string[][] = [MAIN.slice()];
  let html = `<table><thead><tr>${MAIN.map((h) => `<th><b>${h}</b></th>`).join("")}</tr></thead><tbody>`;
  list.forEach((r, i) => {
    const v = mainRow(r).map((x) => safeCell(String(x ?? "")));
    const ms = i === 0 || modKey(list[i - 1]) !== modKey(r) ? span(i, modKey) : 0;
    const es = i === 0 || epKey(list[i - 1]) !== epKey(r) ? span(i, epKey) : 0;
    html += `<tr><td>${cell(v[0])}</td>` + (ms ? `<td rowspan="${ms}" style="vertical-align:middle">${cell(v[1])}</td>` : "")
      + (es ? `<td rowspan="${es}" style="vertical-align:middle">${cell(v[2])}</td>` : "")
      + v.slice(3).map((x) => `<td>${cell(x)}</td>`).join("") + `</tr>`;
    values.push([v[0], ms ? v[1] : "", es ? v[2] : "", ...v.slice(3)]);
  });
  html += `</tbody></table>`;
  const q = (v: string) => (/[\t\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return { html, tsv: values.map((r) => r.map(q).join("\t")).join("\n") };
}
export function toCSV(rows: Row[], days: Day[], focus: Record<string, Focus>): string {
  const head = [...MAIN, "Env", "Priority", "Day", "Day focus", "Started", "Completed"];
  const q = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const body = rows.slice().sort((a, b) => a.ord - b.ord).map((r) => {
    const d = days.find((x) => x.k === r.day);
    return [...mainRow(r), ENVL[r.env] || "", r.prio, d ? `${d.d} ${d.n}`.trim() : "", d ? FLABEL[focus[d.k]] : "", r.started, r.done];
  });
  return "\ufeff" + [head, ...body].map((r) => r.map((v, i) => q(i === 0 && r === head ? String(v) : safeCell(String(v ?? "")))).join(",")).join("\n");
}
