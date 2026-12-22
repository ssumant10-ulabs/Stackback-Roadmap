"use client";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactElement } from "react";
import { useStore } from "@/lib/store";
import { useAuth } from "../AuthGate";
import { firebaseEnabled } from "@/lib/firebase";
import {
  CYCLE, DEFAULT_TEMPLATE, ENV, ENVL, FLABEL, STATUS,
  buildMain, daysOf, defaultSprint, dm, effective, getConn, iso, joinWho, readAllTabs, saveSheet,
  normalizeUrl, setConn, setConnUser, sprintsOf, subscribeSheet, toCSV, today, validUrl,
  type Day, type Env, type Focus, type Prio, type Row, type RowEdit, type SheetDoc, type SheetRow,
  type Status, type Weekday,
} from "@/lib/sprintSheet";

/** The Sprint tab: the sprint tabs of the "Stackback - Tickets & Sprint" sheet, read one way
 *  (sheet to dashboard), with the team's own layer on top: who started what, where it is
 *  (Local / Stage / Production), who is on it, which day, and each week's focus split
 *  (Mon-Tue issues, Wed-Fri roadmap by default). See lib/sprintSheet.ts for the rules. */

const PALETTE = ["#2560C4", "#B23A82", "#C4551A", "#4F7A00", "#6B7266", "#8A5A00", "#00727A", "#7A3DB8"];
const colorOf = (n: string) => { let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
const SCHED_KEY = "sb-sprint-pull-sched";
const HOUR = 60 * 60 * 1000;
const isStarted = (r: Row) => r.status === "Ongoing" || r.status === "Review";

type Lens = "sheet" | "week";
type Group = "none" | "assignee" | "module" | "kind" | "env";
type Change = Partial<Pick<Row, "who" | "status" | "env" | "day" | "prio" | "started" | "done">>;

/** Firestore's merge:true, for the no-Firestore fallback: maps merge, everything else replaces. */
function deepMerge<T>(a: T, b: unknown): T {
  if (!b || typeof b !== "object" || Array.isArray(b) || !a || typeof a !== "object" || Array.isArray(a)) return b as T;
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries(b)) out[k] = deepMerge(out[k], v);
  return out as T;
}

/** The overlay after a change. An overlay the sheet has since overruled is dropped first, so
 *  moving a card to another day cannot bring back an assignee the sheet has replaced. */
function nextEdit(prev: RowEdit | undefined, s: SheetRow, ch: Change): RowEdit {
  const e: RowEdit = { ...(prev || {}) };
  if (e.who != null && e.baseWho !== s.who) e.who = null;
  if (e.status != null && e.baseStatus !== s.status) { e.status = null; e.env = null; }
  if ("who" in ch) { e.who = ch.who!; e.baseWho = s.who; }
  if ("status" in ch || "env" in ch) { e.status = ch.status!; e.env = ch.env ?? ""; e.baseStatus = s.status; }
  if ("day" in ch) e.day = ch.day ?? null;
  if ("prio" in ch) e.prio = ch.prio!;
  if ("started" in ch) e.started = ch.started || null;
  if ("done" in ch) e.done = ch.done || null;
  const out: RowEdit = {};
  for (const k of ["who", "status", "env", "day", "prio", "started", "done", "baseWho", "baseStatus"] as const)
    (out as Record<string, unknown>)[k] = e[k] ?? null;
  return out;
}

export default function SheetSprint() {
  const st = useStore();
  const { user } = useAuth();
  /* Anyone signed in may connect: the sheet's TOKEN is the real gate, and the owner list
     holds one address, which hid the button from the person who set the sheet up. */
  const canSync = true;
  setConnUser(firebaseEnabled ? user?.email : "local");
  const [docd, setDocd] = useState<SheetDoc | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [lens, setLens] = useState<Lens>("sheet");
  const [group, setGroup] = useState<Group>("none");
  const [kindF, setKindF] = useState<"all" | "issue" | "roadmap">("all");
  const [whoF, setWhoF] = useState<string | null>(null);
  const [who, setWho] = useState<{ key: string; x: number; y: number } | null>(null);
  const [newName, setNewName] = useState("");
  const [settings, setSettings] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");
  const [flash, setFlash] = useState("");
  const [connected, setConnected] = useState(false);
  const [hourly, setHourly] = useState(true);
  const [err, setErr] = useState("");
  const docRef = useRef<SheetDoc | null>(null);
  const localMode = useRef(false);
  docRef.current = docd;

  useEffect(() => {
    localStorage.removeItem("sb-sprint-pull");   // pre-per-user key, never kept
    const un = subscribeSheet(setDocd);
    /* No Firestore (a local copy without keys): keep everything in this tab. */
    if (!un) { localMode.current = true; setDocd({}); }
    setConnected(!!getConn());
    setHourly(localStorage.getItem(SCHED_KEY) !== "0");
    return () => { un?.(); };
  }, []);

  /* ---- sync: sheet to dashboard only ---- */
  async function sync(auto = false) {
    const c = canSync ? getConn() : null;
    if (!c) { if (!auto && canSync) setSettings(true); return; }
    if (syncing) return;
    setSyncing(true);
    try {
      const { tabs, skipped } = await readAllTabs(c);
      if (!tabs.length && docRef.current?.tabs?.length) throw new Error("the sheet returned no sprint tabs, so the saved sprints were kept");
      await save({ tabs, syncedAt: new Date().toISOString(), syncedBy: user?.email?.split("@")[0] || "" });
      const n = tabs.reduce((a, t) => a + t.rows.length, 0);
      setSyncMsg(`${tabs.length} sprints, ${n} rows${skipped.length ? `. Skipped (no Sprint header): ${skipped.join(", ")}` : ""}`);
    } catch (e) {
      setSyncMsg("Sync failed: " + (e instanceof Error ? e.message : String(e)) + ". Nothing was changed.");
    } finally { setSyncing(false); }
  }
  const syncRef = useRef(sync); syncRef.current = sync;
  /* Hourly while the tab is open, and on open when the last sync is over an hour old. Only a
     browser holding the sheet link runs it; everyone else sees what it saved. */
  useEffect(() => {
    if (!connected || !hourly || !docd) return;
    const last = docRef.current?.syncedAt ? Date.parse(docRef.current.syncedAt) : 0;
    const first = setTimeout(() => syncRef.current(true), Math.max(0, last + HOUR - Date.now()));
    const every = setInterval(() => syncRef.current(true), HOUR);
    return () => { clearTimeout(first); clearInterval(every); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, hourly, docd === null]);

  /* ---- the sprint on screen ---- */
  const tabs = docd?.tabs || [];
  const sprints = useMemo(() => sprintsOf(tabs), [tabs]);
  const idx = Math.max(0, pick ? sprints.findIndex((s) => s.name === pick) : defaultSprint(sprints));
  const sp = sprints[idx];
  const tab = sp ? tabs.find((t) => t.name === sp.name)! : null;
  const edits = sp ? docd?.sprints?.[sp.name] : undefined;
  const rows = useMemo(() => (tab ? effective(tab, edits) : []), [tab, edits]);
  const DAYS: Day[] = useMemo(() => (sp ? daysOf(sp) : []), [sp]);
  const now = today();
  const TODAY = DAYS.find((d) => d.k === iso(now))?.k || null;
  const template = { ...DEFAULT_TEMPLATE, ...(docd?.template || {}) };
  const focus: Record<string, Focus> = Object.fromEntries(DAYS.map((d) => [d.k, edits?.focus?.[d.k] || template[d.wd]]));
  const tweaked = DAYS.some((d) => focus[d.k] !== template[d.wd]);
  const roster = useMemo(() => {
    const names = new Set<string>(Object.values(st.data.roster || {}).flat());
    rows.forEach((r) => r.who.forEach((n) => names.add(n)));
    return [...names];
  }, [st.data.roster, rows]);

  /* ---- writes ---- */
  const save = (patch: SheetDoc) => localMode.current
    ? Promise.resolve(setDocd((d) => deepMerge(d || {}, patch)))
    : saveSheet(patch).catch((e) => setErr("Not saved: " + (e?.message || e)));
  function change(r: Row, ch: Change) {
    if (!sp || !tab) return;
    const s = tab.rows.find((x) => x.key === r.key)!;
    save({ sprints: { [sp.name]: { rows: { [r.key]: nextEdit(edits?.rows?.[r.key], s, ch) } } } });
  }
  const todayLabel = dm(now);
  const start = (r: Row) => change(r, { status: "Ongoing", env: "local", started: r.started || todayLabel, day: r.day || TODAY });
  function setEnv(r: Row, env: Env | "") {
    let status: Status = r.status, done = r.done, started = r.started;
    if (env === "prod") { status = "Done"; done = done || todayLabel; }
    else if (status === "Done") { status = env === "stage" ? "Review" : "Ongoing"; done = ""; }
    if (env && status === "Not started") { status = "Ongoing"; started = started || todayLabel; }
    change(r, { env, status, done, started });
  }
  function setStatus(r: Row, s: Status) {
    if (s === "Not started") return change(r, { status: s, env: "", started: "", done: "" });
    change(r, { status: s, env: r.env || "local", started: r.started || todayLabel, done: s === "Done" ? todayLabel : "" });
  }
  const setFocus = (k: string) => sp && save({ sprints: { [sp.name]: { focus: { ...focus, [k]: CYCLE[(CYCLE.indexOf(focus[k]) + 1) % CYCLE.length] } } } });
  const resetFocus = () => sp && save({ sprints: { [sp.name]: { focus: Object.fromEntries(DAYS.map((d) => [d.k, template[d.wd]])) } } });
  const makeTemplate = () => save({ template: { ...template, ...Object.fromEntries(DAYS.map((d) => [d.wd, focus[d.k]])) } as Record<Weekday, Focus> });

  const offFocus = (r: Row) => {
    if (!r.day || r.prio === "P0" || r.status === "Done") return false;
    const f = focus[r.day];
    return (f === "issues" && r.kind === "roadmap") || (f === "roadmap" && r.kind === "issue") || f === "off";
  };
  const visible = rows.filter((r) => (kindF === "all" || r.kind === kindF) && (!whoF || r.who.includes(whoF)));

  /* ---- exports ---- */
  const done = (msg: string) => { setFlash(msg); setTimeout(() => setFlash(""), 1500); };
  async function copyForSheet() {
    const m = buildMain(rows);
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([m.html], { type: "text/html" }), "text/plain": new Blob([m.tsv], { type: "text/plain" }),
      })]);
    } catch { await navigator.clipboard?.writeText(m.tsv); }
    done(`Copied ${rows.length} rows`);
  }
  function exportCSV() {
    if (!sp) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCSV(rows, DAYS, focus)], { type: "text/csv" }));
    a.download = `StackBack_${sp.name.replace(/[^A-Za-z0-9-]+/g, "_")}.csv`; a.click(); URL.revokeObjectURL(a.href);
    done("Exported");
  }
  function copyUpdate() {
    if (!sp) return;
    const lines = [`*${sp.name}*` + (tweaked ? ` (focus tweaked: ${edits?.reason || "no reason given"})` : "")];
    for (const d of DAYS) {
      const n = rows.filter((r) => r.day === d.k); if (!n.length) continue;
      lines.push("", `*${d.d} · ${FLABEL[focus[d.k]]}*`);
      n.forEach((r) => lines.push(`${r.status === "Done" ? "✅" : r.status === "Not started" ? "⬜" : "🔄"} [${r.kind === "issue" ? "Issue" : "Roadmap"}] ${r.task}: ${joinWho(r.who)}${r.env ? ` (${ENVL[r.env]})` : ""}`));
    }
    navigator.clipboard?.writeText(lines.join("\n")); done("Update copied");
  }

  /* ---- bits ---- */
  const av = (n: string) => <span key={n} className="ss-av" style={{ background: colorOf(n) }} title={n}>{n[0]}</span>;
  const whoBtn = (r: Row, wide?: boolean) => (
    <button type="button" className={"ss-whob" + (wide ? " wide" : "")} aria-label="Assign people"
      onClick={(e) => { e.stopPropagation(); const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setWho({ key: r.key, x: Math.max(8, Math.min(b.left, innerWidth - 246)), y: b.bottom + 6 }); setNewName(""); }}>
      {r.who.length
        ? <><span className="ss-avs">{r.who.map(av)}</span>{wide && <span className="ss-whonames">{r.whoText ?? joinWho(r.who)}</span>}</>
        : <span className="ss-whoadd">+ Assign</span>}
    </button>
  );
  const envSel = (r: Row) => (
    <select className={"ss-env " + r.env} value={r.env} title="Where this task is" onChange={(e) => setEnv(r, e.target.value as Env | "")}>
      {!r.env && <option value="">Env</option>}
      {ENV.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
  const startBtn = (r: Row) => <button type="button" className="ss-start" onClick={() => start(r)}>Start</button>;
  const notStarted = (r: Row) => r.status === "Not started" && r.statusText == null;

  function card(r: Row) {
    const off = offFocus(r);
    const wrongDay = r.day && ((focus[r.day] === "roadmap" && r.kind === "issue") || (focus[r.day] === "issues" && r.kind === "roadmap"));
    const dates = [r.started && `Started ${r.started}`, r.done && `Done ${r.done}`].filter(Boolean).join(" · ");
    return (
      <article key={r.key} className={"ss-card" + (off ? " offfocus" : "") + (r.status === "Done" ? " done" : "") + (isStarted(r) ? " started" : "")}
        draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", r.key)}>
        <div className="ss-ctop">
          <span className={"ss-kind " + r.kind}>{r.kind === "issue" ? "Issue" : "Roadmap"}</span>
          {r.prio === "P0" && wrongDay && r.status !== "Done" ? <span className="ss-flag ov">P0 override</span> : off ? <span className="ss-flag">Off-focus</span> : null}
          <span className={"ss-prio " + r.prio}>{r.prio}</span>
        </div>
        <p className="ss-ctitle">{r.task || r.epic}</p>
        <p className="ss-cmeta">{r.mod} · {r.epic}</p>
        <div className="ss-cfoot">
          {whoBtn(r)}<span className="ss-grow" />
          {notStarted(r) ? startBtn(r) : <>{envSel(r)}<span className={"ss-st " + (r.statusText != null ? "" : r.status)}>{r.statusText ?? r.status}</span></>}
        </div>
        {dates && <div className="ss-dates">{dates}</div>}
      </article>
    );
  }
  function lanes(list: Row[]) {
    if (group === "none") return [{ label: "", items: list }];
    const k = (r: Row) => group === "assignee" ? (r.who[0] || "Unassigned") : group === "module" ? r.mod
      : group === "env" ? (ENVL[r.env] || "Not started") : (r.kind === "issue" ? "Issues" : "Roadmap");
    const m = new Map<string, Row[]>(); list.forEach((r) => { const x = k(r); if (!m.has(x)) m.set(x, []); m.get(x)!.push(r); });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, items]) => ({ label, items }));
  }
  const drop = (day: string | null) => (e: DragEvent) => {
    e.preventDefault(); (e.currentTarget as HTMLElement).classList.remove("over");
    const r = rows.find((x) => x.key === e.dataTransfer.getData("text/plain")); if (r && r.day !== day) change(r, { day });
  };

  /* ---- empty ---- */
  if (!docd) return <div className="ss"><p className="ss-empty">Loading the sprint…</p></div>;
  if (!sp) return (
    <div className="ss"><div className="ss-panel ss-emptybox">
      <b>No sprints yet.</b> The Sprint tab reads the &ldquo;Sprint ...&rdquo; tabs of the Tickets &amp; Sprint sheet.
      {canSync && <button className="ss-btn pri sm" onClick={() => setSettings(true)}>Connect the sheet</button>}
    </div>{settings && <Settings connected={connected} setConnected={setConnected} hourly={hourly} setHourly={setHourly} sync={() => sync()} close={() => setSettings(false)} />}</div>
  );

  const half = (f: Focus) => DAYS.filter((d) => focus[d.k] === f).length;
  const issueDays = half("issues") + half("mixed") * .5, roadDays = half("roadmap") + half("mixed") * .5, tot = issueDays + roadDays || 1;
  const placed = rows.filter((r) => r.day && r.status !== "Done"), onFocus = placed.filter((r) => !offFocus(r)).length;
  const iN = rows.filter((r) => r.kind === "issue").length;
  const hist = sprints.slice(Math.max(0, idx - 9), idx + 1).map((s) => {
    const f = docd.sprints?.[s.name]?.focus; return !f || daysOf(s).every((d) => !f[d.k] || f[d.k] === template[d.wd]);
  });
  const dayPill = TODAY ? `Day ${DAYS.findIndex((d) => d.k === TODAY) + 1} of ${DAYS.length}`
    : sp.end && sp.end < now ? "Past sprint" : sp.start && sp.start > now ? "Upcoming" : sp.start ? "" : "No dates in tab name";
  const synced = docd.syncedAt ? new Date(docd.syncedAt) : null;
  const syncedLabel = synced ? `Synced ${synced.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}${docd.syncedBy ? ` by ${docd.syncedBy}` : ""}` : "Not synced yet";
  const n = DAYS.length || 1;

  const whoRow = who ? rows.find((r) => r.key === who.key) : null;
  return (
    <div className="ss" style={{ ["--n" as string]: n }} onClick={() => setWho(null)}>
      <section className="ss-panel">
        <div className="ss-head">
          <button className="ss-nav" disabled={idx <= 0} onClick={() => setPick(sprints[idx - 1].name)} title="Previous sprint">&#8592;</button>
          <select className="ss-wksel" value={sp.name} onChange={(e) => setPick(e.target.value)} aria-label="Sprint">
            {sprints.map((s) => <option key={s.name} value={s.name}>{s.name}{s.start && s.end && now >= s.start && now <= s.end ? " (this week)" : ""}</option>)}
          </select>
          <button className="ss-nav" disabled={idx >= sprints.length - 1} onClick={() => setPick(sprints[idx + 1].name)} title="Next sprint">&#8594;</button>
          {dayPill && <span className="ss-pill">{dayPill}</span>}
          <span className={"ss-pill " + (tweaked ? "warn" : "ok")}>{tweaked ? "Tweaked this week" : "On template"}</span>
          <span className="ss-pill ok">{rows.filter((r) => r.env === "prod").length} of {rows.length} on production</span>
          <span className="ss-pill" title={syncMsg}>{syncedLabel}{connected && hourly ? " · hourly" : ""}</span>
          <span className="ss-grow" />
          {flash && <span className="ss-msg">{flash}</span>}
          {canSync && <><button className="ss-btn pri sm" disabled={syncing} onClick={() => sync()} title="Read the sprint tabs into the dashboard. Nothing is written to the sheet.">{syncing ? "Syncing…" : "Sync from sheet"}</button>
          <button className="ss-btn sm" onClick={() => setSettings(true)}><span className={"ss-syncdot" + (connected ? " ok" : "")} />Sheet settings</button></>}
          <button className="ss-btn sm" onClick={copyForSheet} title="Copy in the Sprint tab format: # | Module | Epic | Task | Roadmap / Issue | Assignee | Status">Copy for sheet</button>
          <button className="ss-btn sm" onClick={exportCSV}>Export CSV</button>
          <button className="ss-btn sm" onClick={copyUpdate}>Copy the update</button>
        </div>
        {(err || /failed/.test(syncMsg)) && <p className="ss-err">{err || syncMsg}</p>}
        <div className="ss-focus">
          <div className="ss-flbl"><b>Weekly focus</b>Default: Mon-Tue issues, Wed-Fri roadmap</div>
          {DAYS.map((d) => {
            const f = focus[d.k], list = rows.filter((r) => r.day === d.k);
            return (
              <button key={d.k} className={`ss-fday ${f}${d.k === TODAY ? " today" : ""}${f !== template[d.wd] ? " tweaked" : ""}`} onClick={() => setFocus(d.k)} title="Click to change">
                <span className="d">{d.d}{d.n && ` · ${d.n}`}</span><span className="m">{FLABEL[f]}</span>
                <span className="c">{list.filter((r) => r.kind === "issue").length} issues · {list.filter((r) => r.kind === "roadmap").length} roadmap</span>
              </button>
            );
          })}
          <div className="ss-fside">
            <div>Days: <b style={{ color: "var(--ss-iss)" }}>{Math.round(issueDays / tot * 100)}% issues</b> / <b style={{ color: "var(--ss-rdm)" }}>{Math.round(roadDays / tot * 100)}% roadmap</b></div>
            <div className="ss-split"><i className="si" style={{ width: `${issueDays / tot * 100}%` }} /><i className="sr" style={{ width: `${roadDays / tot * 100}%` }} /></div>
            <div>Cards: {iN} issues · {rows.length - iN} roadmap · <b>{onFocus}/{placed.length}</b> open ones on their focus day</div>
            <div className="ss-dots" title="Recent sprints: green kept the template, amber was tweaked">{hist.map((x, i) => <i key={i} className={x ? "" : "x"} />)}<span>template kept {hist.filter(Boolean).length} of {hist.length}</span></div>
          </div>
        </div>
        {tweaked && (
          <div className="ss-reason">
            <b>Focus changed this week.</b>
            <input defaultValue={edits?.reason || ""} key={sp.name} placeholder="Why? e.g. P0 on autopay, issues ran into Wednesday"
              onBlur={(e) => save({ sprints: { [sp.name]: { reason: e.target.value.slice(0, 200) } } })} />
            <button className="ss-btn sm" onClick={resetFocus}>Reset to template</button>
            <button className="ss-btn sm" onClick={makeTemplate}>Make this the template</button>
          </div>
        )}
      </section>

      <div className="ss-bar">
        <div className="ss-seg">
          <button className={lens === "sheet" ? "on" : ""} onClick={() => setLens("sheet")}>Sheet</button>
          <button className={lens === "week" ? "on" : ""} onClick={() => setLens("week")}>Week</button>
        </div>
        {lens === "week" && <><span className="ss-blbl">Group</span>
          <div className="ss-seg">{(["none", "assignee", "module", "kind", "env"] as Group[]).map((g) =>
            <button key={g} className={group === g ? "on" : ""} onClick={() => setGroup(g)}>{{ none: "None", assignee: "Assignee", module: "Module", kind: "Roadmap / Issue", env: "Env" }[g]}</button>)}</div></>}
        <span className="ss-blbl">Show</span>
        <div className="ss-seg">{(["all", "issue", "roadmap"] as const).map((k) =>
          <button key={k} className={kindF === k ? "on" : ""} onClick={() => setKindF(k)}>{{ all: "All", issue: "Issues", roadmap: "Roadmap" }[k]}</button>)}</div>
        <span className="ss-grow" />
        {roster.filter((p) => rows.some((r) => r.who.includes(p))).map((p) =>
          <button key={p} className={"ss-chip" + (whoF === p ? " on" : "")} onClick={() => setWhoF(whoF === p ? null : p)}>{p}</button>)}
      </div>

      {lens === "week" ? (
        <div className="ss-grid">
          <div className="ss-gh" /><div className="ss-gh"><div className="h un">Not placed<em>{visible.filter((r) => !r.day).length}</em></div></div>
          {DAYS.map((d) => <div key={d.k} className="ss-gh"><div className={`h ${focus[d.k]}${d.k === TODAY ? " today" : ""}`}>{d.d} {d.n.split(" ")[0]} · {FLABEL[focus[d.k]]}<em>{visible.filter((r) => r.day === d.k).length}</em></div></div>)}
          {lanes(visible).map((ln) => (
            <LaneRow key={ln.label || "all"} label={ln.label} items={ln.items} days={DAYS} focus={focus} drop={drop} card={card} />
          ))}
        </div>
      ) : (
        <div className="ss-tablewrap"><table className="ss-table">
          <thead><tr>{["#", "Module", "Epic (L1)", "Task (L2)", "Roadmap / Issue", "Assignee", "Day", "Priority", "Env", "Status", "Started", "Completed"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {(() => {
              const list = visible.slice().sort((a, b) => a.ord - b.ord);
              return list.map((r, i) => {
                const first = i === 0 || list[i - 1].mod !== r.mod;
                let span = 1; if (first) while (i + span < list.length && list[i + span].mod === r.mod) span++;
                return (
                  <tr key={r.key} className={(offFocus(r) ? "offfocus" : "") + (isStarted(r) ? " started" : "")}>
                    <td className="num">{r.num}</td>
                    {first && <td className="mod" rowSpan={span}>{r.mod}</td>}
                    <td>{r.epic}</td><td className="task">{r.task}</td>
                    <td><span className={"ss-kind " + r.kind}>{r.kind === "issue" ? "Issue" : "Roadmap"}</span></td>
                    <td>{whoBtn(r, true)}</td>
                    <td><select value={r.day || ""} onChange={(e) => change(r, { day: e.target.value || null })}>
                      <option value="">Not placed</option>{DAYS.map((d) => <option key={d.k} value={d.k}>{d.d} · {FLABEL[focus[d.k]]}</option>)}</select></td>
                    <td><select value={r.prio} onChange={(e) => change(r, { prio: e.target.value as Prio })}>{["P0", "P1", "P2"].map((p) => <option key={p}>{p}</option>)}</select></td>
                    <td>{notStarted(r) ? startBtn(r) : envSel(r)}</td>
                    <td>{r.statusText != null ? <span className="ss-st" title="As written in the sheet">{r.statusText}</span> :
                      <select value={r.status} disabled={r.env === "prod"} title={r.env === "prod" ? "Done because it is on production" : undefined}
                        onChange={(e) => setStatus(r, e.target.value as Status)}>{STATUS.map((s) => <option key={s}>{s}</option>)}</select>}</td>
                    <td>{r.started}</td><td>{r.done}</td>
                  </tr>
                );
              });
            })()}
          </tbody>
        </table></div>
      )}

      <div className="ss-legend">
        <span><b>Green tint</b> = started (Ongoing or Review).</span>
        <span><b>Start</b> sets a task to Ongoing on Local and places it on today if unplaced.</span>
        <span><b>Env</b> Local → Stage → Production. <b>Production marks it Done</b> and stamps the date.</span>
        <span><b>Amber edge</b> = on the other focus day. <b>P0</b> overrides focus.</span>
      </div>

      {who && whoRow && (
        <div className="ss-apop" style={{ left: who.x, top: who.y }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Assign people">
          <b>Assign to</b>
          {roster.map((p) => (
            <label key={p}><input type="checkbox" checked={whoRow.who.includes(p)}
              onChange={(e) => change(whoRow, { who: roster.filter((x) => x === p ? e.target.checked : whoRow.who.includes(x)) })} />{av(p)} {p}</label>
          ))}
          <div className="ss-aprow">
            <input className="ss-in" maxLength={30} value={newName} placeholder="Add a team member" onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.currentTarget.nextSibling as HTMLButtonElement)?.click(); }} />
            <button type="button" className="ss-btn sm" onClick={() => {
              const nm = newName.trim().replace(/\s+/g, " ");
              if (!/^[A-Za-z][A-Za-z .'-]{0,29}$/.test(nm)) return;
              const hit = roster.find((x) => x.toLowerCase() === nm.toLowerCase()) || nm;
              if (!whoRow.who.includes(hit)) change(whoRow, { who: [...whoRow.who, hit] });
              setNewName("");
            }}>Add</button>
          </div>
          <div className="ss-apfoot"><span>{whoRow.who.length} assigned</span><button type="button" className="ss-btn pri sm" onClick={() => setWho(null)}>Done</button></div>
        </div>
      )}
      {settings && <Settings connected={connected} setConnected={setConnected} hourly={hourly} setHourly={setHourly} sync={() => sync()} close={() => setSettings(false)} />}
    </div>
  );
}

function LaneRow({ label, items, days, focus, drop, card }: {
  label: string; items: Row[]; days: Day[]; focus: Record<string, Focus>;
  drop: (day: string | null) => (e: DragEvent) => void; card: (r: Row) => ReactElement;
}) {
  const done = items.filter((r) => r.status === "Done").length;
  return (
    <>
      <div className="ss-lane">{label}{label && <span>{done}/{items.length} done</span>}</div>
      {[null, ...days.map((d) => d.k)].map((k) => (
        <div key={k ?? "un"} className={"ss-cell" + (k && focus[k] === "off" ? " off" : "")}
          onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add("over"); }}
          onDragLeave={(e) => e.currentTarget.classList.remove("over")} onDrop={drop(k)}>
          {items.filter((r) => r.day === k).map(card)}
        </div>
      ))}
    </>
  );
}

function Settings({ connected, setConnected, hourly, setHourly, sync, close }: {
connected: boolean; setConnected: (b: boolean) => void; hourly: boolean; setHourly: (b: boolean) => void;
sync: () => void; close: () => void;
}) {
  const [url, setUrl] = useState(getConn()?.url || "");
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  async function connect() {
    const u = normalizeUrl(url);
    if (!u) return setMsg("Paste the Web app URL first.");
    if (/\/dev$/.test(u)) return setMsg("That is the /dev test link. Use the /exec link from Deploy > Manage deployments.");
    if (!validUrl(u)) return setMsg("That is not an Apps Script web app URL. Copy it from Deploy > Manage deployments; it ends in /exec.");
    if (token.trim().length < 12) return setMsg("Paste the TOKEN you set in the script (the long random string, not the deployment ID).");
    setConn({ url: u, token: token.trim() }); setUrl(u);
    try { const { tabs: t } = await readAllTabs(getConn()!); setMsg(`Connected. ${t.length} sprint tabs found; syncing now.`); setConnected(true); sync(); }
    catch (e) { setConn(null); setConnected(false); setMsg("Could not connect: " + (e instanceof Error ? e.message : e)); }
  }
  return (
    <div className="ss-scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="ss-modal">
        <h2>Sync from sheet</h2>
        <p className="ss-sub"><b>One way only: sheet to dashboard.</b> Reads every tab named &ldquo;Sprint ...&rdquo; in <b>Stackback - Tickets &amp; Sprint</b>, old sprints included, ordered by the dates in the tab name. The script is read-only, so nothing here can change the sheet.<br /><br />
          The sheet&apos;s order, numbering, modules, epics and tasks always win. For Assignee and Status, a cell the sheet changed since an edit here wins; otherwise the edit made here stays. Day, Priority, dates and the weekly focus live only here.<br /><br />
          The link and token stay in this browser. This browser syncs every hour while the tab is open; everyone else sees what it saved.</p>
        <div className="ss-mrow"><span className={"ss-pill " + (connected ? "ok" : "warn")}>{connected ? "Connected" : "Not connected"}</span>
          <label className="ss-blbl"><input type="checkbox" checked={hourly} onChange={(e) => { setHourly(e.target.checked); localStorage.setItem(SCHED_KEY, e.target.checked ? "60" : "0"); }} /> Sync every hour</label></div>
        <div className="ss-mrow">
          <label className="ss-field" style={{ flex: 2 }}>Web app URL (or the deployment ID)
            <input className="ss-in" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/.../exec" autoFocus /></label>
          <label className="ss-field" style={{ flex: 1 }}>Token (the one set in the script)
            <input className="ss-in" value={token} onChange={(e) => setToken(e.target.value)} type="password" placeholder={connected ? "Saved" : "Paste the token"} /></label>
        </div>
        <div className="ss-mrow">
          <button className="ss-btn sm" onClick={connect}>Connect</button>
          <button className="ss-btn sm" onClick={() => { setConn(null); setConnected(false); setMsg("Disconnected."); }}>Disconnect</button>
          <span className="ss-grow" /><button className="ss-btn sm" onClick={() => close()}>Close</button>
        </div>
        <div className="ss-msg">{msg}</div>
      </div>
    </div>
  );
}
