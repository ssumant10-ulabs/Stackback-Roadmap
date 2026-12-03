"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useStore } from "@/lib/store";

/** The old per-browser column choice. Read once as the starting draft before the first team save. */
const COLS_KEY = "stackback_pilot_cols_v1";
import { DEFAULT_ORDER, DEFAULT_STATUSES, DEFAULT_VISIBLE, POCS, STATUS_META, allColumns, cellValue, isCustomKey, paymentStatusCol, toCsv, type PilotCol } from "@/lib/pilotColumns";
import { daysSince, fmtShort, parseLoose } from "@/lib/pilotDates";
import type { PilotStore } from "@/lib/types";
import { IcCaretDown, IcCaretUp, IcPlus, IcTrash } from "../icons";


/** The tones a status may be given. Token names rather than hex, so each one flips with the
 *  theme; every colour here is already defined for both. */
/** A status is free text, so it cannot go into a class name as it stands: "Final Updates"
 *  emitted `g-Final Updates`, which is two classes, and a status called "row" would have
 *  emitted a class the table already styles. */
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "none";

const TONES: { id: string; label: string }[] = [
  { id: "ok", label: "Lime" }, { id: "info", label: "Blue" }, { id: "pink", label: "Pink" },
  { id: "orange", label: "Orange" }, { id: "gold", label: "Gold" }, { id: "red", label: "Red" },
  { id: "dash", label: "Grey" },
];


/** Same initials chip the roadmap uses for owners, so a person reads as a person in both
 *  places rather than as a name here and an avatar there. */
function Who({ name }: { name: string }) {
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return <span className="pl-who" style={{ background: `hsl(${h} 45% 30%)`, color: `hsl(${h} 80% 85%)` }}>{initials}</span>;
}

function Cell({ p, col }: { p: PilotStore; col: PilotCol }) {
  const s = useStore();
  const key = col.key as string;
  const value = cellValue(p, key);

  if (col.kind === "readonly") {
    return (
      <span className="pl-store">
        {p.url
          ? <a href={p.url.startsWith("http") ? p.url : `https://${p.url}`} target="_blank" rel="noreferrer">{p.name}</a>
          : p.name}
      </span>
    );
  }
  if (col.kind === "date") {
    // Real date input, so the native picker opens and every entry lands in one format.
    // Anything the migration could not read stays visible as text rather than vanishing.
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
    const age = col.key === "lastTouch" ? daysSince(iso) : null;
    if (!iso && value) {
      return (
        <span className="pl-unparsed" title="Not recognised as a date. Pick one to replace it.">
          {value}
          <input type="date" onChange={(e) => s.setPilotField(p.id, col.key, e.target.value)} />
        </span>
      );
    }
    return (
      <span className="pl-datewrap">
        <input className={`pl-in pl-date${iso ? "" : " empty"}`} type="date" value={iso || ""}
          title={iso ? fmtShort(iso) : "Pick a date"}
          onChange={(e) => s.setPilotField(p.id, col.key, e.target.value)} />
        {age !== null && age > 14 && <span className="pl-stale2" title={`Last touched ${age} days ago`}>{age}d</span>}
      </span>
    );
  }
  if (col.kind === "select") {
    const base = s.optionsFor(key, col.options || []);
    // Free-typed values already in the data must not vanish from their own dropdown.
    const opts = value && !base.includes(value) ? [value, ...base] : base;
    return (
      <div className="pl-selwrap">
        {col.key === "poc" && value && <Who name={value} />}
        <select className={`pl-sel${value ? "" : " empty"}`} value={value}
          onChange={(e) => s.setPilotField(p.id, key, e.target.value)}>
          <option value="">—</option>
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {col.key === "activationStatus" && <span className={`pl-dot t-${s.colColor("activationStatus", value) || STATUS_META[value]?.tone || "dash"}`} />}
      </div>
    );
  }
  return <TextCell p={p} col={col} value={value} />;
}

/** Controlled by state, not by the DOM. It used to use defaultValue, which meant the box kept
 *  showing what was typed even after a save was dropped or a teammate's edit arrived, so the
 *  screen and the record disagreed with nothing to show it. Local draft while focused, so
 *  typing is never fought by a re-render. */
function TextCell({ p, col, value }: { p: PilotStore; col: PilotCol; value: string }) {
  const s = useStore();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft === null ? value : draft;
  const save = () => {
    if (draft !== null && draft !== value) s.setPilotField(p.id, col.key as string, draft);
    setDraft(null);
  };
  /* Notes are sentences, so they wrap. A single-line input clipped them and left the whole
     note readable only through a native tooltip that covered the next row. Two lines at rest,
     the full note on hover or focus. */
  if (col.kind === "long") {
    return (
      <textarea className="pl-in long" value={shown} rows={2} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Escape") { setDraft(null); (e.target as HTMLTextAreaElement).blur(); }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.target as HTMLTextAreaElement).blur();
        }} />
    );
  }
  return (
    <input className="pl-in" value={shown} title={shown}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") { setDraft(null); (e.target as HTMLInputElement).blur(); }
      }} />
  );
}

/** Manage what each dropdown is allowed to contain. Kept out of the cells on purpose: adding
 *  an option from inside a row also set that row, which is how two stores ended up under a
 *  brand-new status. Here, adding a value changes no store at all. */
/** The list a dropdown offers, in the order it will offer it. Was a dot-joined string, which
 *  said what the values were and gave no way to change which came first or to take one out.
 *
 *  A value some store already holds is not removable. Dropping it from the list would not
 *  drop it from the rows carrying it, and those cells would then show a value their own
 *  dropdown denies, so the count is shown instead and the control is disabled. */
function OptionRows({ col }: { col: PilotCol }) {
  const s = useStore();
  const [palette, setPalette] = useState<string | null>(null);
  const key = col.key as string;
  const base = col.options || [];
  const list = s.optionsFor(key, base);
  /* Colour is offered only where the table shows one. Status drives the group heading, the
     row edge and the dot; the other dropdowns have nowhere to put it yet. */
  const colourable = key === "activationStatus";
  if (!list.length) return <span className="pl-optlist">none yet</span>;
  return (
    <span className="pl-optrows">
      {list.map((v, i) => {
        const uses = s.colOptionUses(key, v);
        const tone = s.colColor(key, v) || STATUS_META[v]?.tone || "dash";
        return (
          <Fragment key={v}>
          <span className="pl-optrow">
            <span className="pl-optmv">
              <button type="button" disabled={i === 0} aria-label={`Move ${v} up`} title="Move up"
                onClick={() => s.moveColOption(key, base, v, "up")}><IcCaretUp /></button>
              <button type="button" disabled={i === list.length - 1} aria-label={`Move ${v} down`} title="Move down"
                onClick={() => s.moveColOption(key, base, v, "down")}><IcCaretDown /></button>
            </span>
            <span className="pl-optname">{v}</span>
            {uses > 0 && <span className="pl-optuse" title={`${uses} store${uses === 1 ? "" : "s"} set to this`}>{uses}</span>}
            {colourable && (
              <button type="button" className={`pl-optswatch t-${tone}`}
                aria-label={`Colour for ${v}`} aria-expanded={palette === v} title="Colour"
                onClick={() => setPalette(palette === v ? null : v)}><i /></button>
            )}
            <button type="button" className="pl-optdel" disabled={uses > 0}
              aria-label={`Remove ${v}`}
              title={uses > 0
                ? `${uses} store${uses === 1 ? " is" : "s are"} set to this, so it cannot be removed`
                : `Remove ${v}`}
              onClick={() => s.removeColOption(key, v)}><IcTrash /></button>
          </span>
          {colourable && palette === v && (
            <span className="pl-optpalette" role="group" aria-label={`Colour for ${v}`}>
              {TONES.map((t) => (
                <button type="button" key={t.id} className={`t-${t.id}`} title={t.label}
                  aria-label={t.label} aria-pressed={tone === t.id}
                  onClick={() => { s.setColColor(key, v, t.id); setPalette(null); }} />
              ))}
              <button type="button" className="pl-optclear" title="Back to the default colour"
                onClick={() => { s.setColColor(key, v, ""); setPalette(null); }}>Default</button>
            </span>
          )}
          </Fragment>
        );
      })}
    </span>
  );
}

function OptionEditor({ cols }: { cols: PilotCol[] }) {
  const s = useStore();
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const selects = cols.filter((c) => c.kind === "select");
  if (!selects.length) return null;
  const openCol = selects.find((c) => (c.key as string) === open) || null;
  return (
    <div className="pl-opts">
      <span className="pl-opts-hd">Dropdown values</span>
      <span className="pl-optpills">
        {selects.map((c) => {
          const key = c.key as string;
          const n = s.optionsFor(key, c.options || []).length;
          return (
            <span key={key} className={`pl-optgrp${open === key ? " open" : ""}`}>
              <button type="button" onClick={() => { setOpen(open === key ? null : key); setDraft(""); }}>
                {c.label} <em>{n}</em>
              </button>
            </span>
          );
        })}
      </span>
      {openCol && (
        <span className="pl-optbody">
          <OptionRows col={openCol} />
          <input placeholder={`New ${openCol.label.toLowerCase()} value…`} value={draft} autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (s.addColOption(openCol.key as string, draft)) setDraft("");
            }} />
          <button type="button"
            onClick={() => { if (s.addColOption(openCol.key as string, draft)) setDraft(""); }}>Add</button>
        </span>
      )}
    </div>
  );
}

type Filters = { status: string; poc: string; category: string; pay: string };
const NO_FILTERS: Filters = { status: "", poc: "", category: "", pay: "" };
const asFilters = (f?: Record<string, string>): Filters => ({ ...NO_FILTERS, ...(f || {}) });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const when = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) + ", " + d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
};

export function PilotsLog() {
  const s = useStore();
  const version = s.getSnapshot();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState("");

  /* The layout (ticked columns, their order, the filters) is the team's, saved in the shared
     record by the Save button. Changes here are a draft until then, so trying a layout never
     moves anyone else's table. Before the first team save, this browser's old per-person
     choice is the starting draft, so nobody's setup is lost in the switch. */
  const shared = s.pilotView;
  const legacy = (): { order: string[]; visible: string[] } | null => {
    try {
      const p = JSON.parse(localStorage.getItem(COLS_KEY) || "null");
      return p && Array.isArray(p.order) && p.order.length && Array.isArray(p.visible) ? p : null;
    } catch { return null; }
  };
  const start = () => {
    const l = shared ? null : legacy();
    return {
      order: shared?.order?.length ? shared.order : l?.order || DEFAULT_ORDER,
      visible: shared?.visible || l?.visible || DEFAULT_VISIBLE,
      filters: asFilters(shared?.filters),
    };
  };
  const [order, setOrder] = useState<string[]>(() => start().order);
  const [visible, setVisible] = useState<string[]>(() => start().visible);
  const [filters, setFilters] = useState<Filters>(() => start().filters);
  const setF = (k: keyof Filters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  /* A teammate's save arrives live. Take it, unless this screen had changes not yet saved
     (judged against the layout it was last in step with): those stay, and Discard brings the
     team's layout in. */
  const prev = useRef(shared);
  useEffect(() => {
    const was = prev.current;
    if (shared?.at === was?.at) return;
    prev.current = shared;
    if (!shared) return;
    const local = was && (!same(mine, norm(was.order, was.visible)) || !same(filters, asFilters(was.filters)));
    if (!local) { setOrder(shared.order); setVisible(shared.visible); setFilters(asFilters(shared.filters)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared?.at]);
  const discard = () => { const v = start(); setOrder(shared ? v.order : DEFAULT_ORDER); setVisible(shared ? v.visible : DEFAULT_VISIBLE); setFilters(v.filters); };

  const [picker, setPicker] = useState(false);
  const [dragCol, setDragCol] = useState<string | null>(null);

  const [newCol, setNewCol] = useState("");
  const [newColKind, setNewColKind] = useState<"text" | "select" | "long" | "date">("text");
  const every = allColumns(s.customCols);
  const byKey = (k: string) => every.find((c) => (c.key as string) === k);
  // A column added since the layout was saved would otherwise never appear.
  const added = every.map((c) => c.key as string).filter((k) => !order.includes(k));
  const fullOrder = [...order.filter((k) => byKey(k)), ...added];
  // A column nobody has made a choice about yet shows: a column nobody can see is not a column.
  const shown = (k: string) => visible.includes(k) || added.includes(k);
  const cols = fullOrder.filter(shown).map(byKey).filter(Boolean) as PilotCol[];

  /* Compared as drawn: columns since deleted drop out and new ones join, on both sides, so a
     column added after the save does not read as an unsaved change. */
  const norm = (o: string[], v: string[]) => {
    const extra = every.map((c) => c.key as string).filter((k) => !o.includes(k));
    const fo = [...o.filter((k) => byKey(k)), ...extra];
    return { o: fo, v: fo.filter((k) => v.includes(k) || extra.includes(k)) };
  };
  const mine = { o: fullOrder, v: fullOrder.filter(shown) };
  const saved = shared ? norm(shared.order?.length ? shared.order : DEFAULT_ORDER, shared.visible || DEFAULT_VISIBLE) : null;
  const dirty = !saved || !same(mine, saved) || !same(filters, asFilters(shared?.filters));
  const saveView = () => {
    setOrder(mine.o); setVisible(mine.v);
    s.savePilotView({ order: mine.o, visible: mine.v, filters });
  };

  const payCol = paymentStatusCol(s.customCols);
  const payKey = payCol?.key || "";
  const payOpts = payCol ? [...new Set([...s.optionsFor(payKey, payCol.options || []),
    ...s.pilots.map((p) => cellValue(p, payKey)).filter(Boolean)])] : [];

  const { status, poc, category, pay } = filters;
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return s.pilots.filter((p) => {
      if (status && (p.activationStatus || "") !== status) return false;
      if (poc && (p.poc || "") !== poc) return false;
      if (category && (p.category || "") !== category) return false;
      if (pay && payKey && (pay === "__none" ? cellValue(p, payKey) !== "" : cellValue(p, payKey) !== pay)) return false;
      if (!t) return true;
      return [p.name, p.url, p.category, p.poc, p.activationNotes, p.onboardingNotes, p.email, p.themeNotes]
        .some((v) => (v || "").toLowerCase().includes(t));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.pilots, q, status, poc, category, pay, payKey, version]);

  /* Every row must land in a group. The four in GROUPS are the ones with a meaning worth
     spelling out; a status the team adds gets a group of its own rather than falling through
     the gaps. Group order follows the dropdown, so reordering a status in the values panel
     moves its rows here too. */
  const buckets = useMemo(() => s.statusBuckets(rows).filter((b) => b.n > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, s, version]);

  const grouped = useMemo(() => buckets.map((b) => ({
    g: {
      id: b.value,
      label: b.label,
      tone: b.tone,
      blurb: STATUS_META[b.value]?.blurb || "Added by the team",
    },
    items: rows.filter((p) => (p.activationStatus || "") === b.value),
  })), [buckets, rows]);

  const stats = useMemo(() => ({
    shown: rows.length,
    all: s.pilots.length,
    noOwner: rows.filter((p) => !p.poc).length,
    noNext: rows.filter((p) => !p.activationNotes).length,
  }), [rows, s.pilots.length]);

  /* Moves within the full order, hidden columns included, so a column dropped next to one that
     is not on screen still lands where it was dropped. */
  const moveCol = (from: string, to: string) => {
    if (from === to) return;
    const next = fullOrder.filter((k) => k !== from);
    next.splice(next.indexOf(to), 0, from);
    setOrder(next);
  };
  const dragProps = (k: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = "move"; setDragCol(k); },
    onDragEnd: () => setDragCol(null),
    onDragOver: (e: DragEvent) => { if (dragCol) e.preventDefault(); },
    onDrop: (e: DragEvent) => { e.preventDefault(); if (dragCol) moveCol(dragCol, k); setDragCol(null); },
  });

  /** A new column starts visible: the team just asked for it, so hiding it would be perverse. */
  const addCol = () => {
    const key = s.addCustomCol(newCol, newColKind);
    if (!key) return;
    setVisible([...visible, key]);
    setOrder([...fullOrder, key]);
    setNewCol("");
  };
  const exportCsv = () => {
    const csv = toCsv(rows, fullOrder.filter(shown), s.customCols);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "stackback-pilot-stores.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const nFilters = Object.values(filters).filter(Boolean).length;

  return (
    <div className="pl-log">
      <div className="pl-statbar">
        <span><b>{stats.shown}</b>{stats.shown !== stats.all && <em> of {stats.all}</em>} stores</span>
        {buckets.map((b) => (
          <span key={b.value || "none"} className={`st t-${b.tone}`}><b>{b.n}</b> {b.label.toLowerCase()}</span>
        ))}
        <span className={stats.noOwner ? "warn" : "dim"}><b>{stats.noOwner}</b> no owner</span>
        <span className={stats.noNext ? "warn" : "dim"}><b>{stats.noNext}</b> no next step</span>
      </div>

      <div className="pl-tools">
        <input className="pl-search" placeholder="Search stores, owners, notes…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="pl-filters">
          <select className={`pl-sel big${status ? " set" : ""}`} value={status} onChange={(e) => setF("status", e.target.value)} aria-label="Status">
            <option value="">All statuses</option>
            {s.optionsFor("activationStatus", DEFAULT_STATUSES).map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <select className={`pl-sel big${poc ? " set" : ""}`} value={poc} onChange={(e) => setF("poc", e.target.value)} aria-label="Owner">
            <option value="">All owners</option>
            {POCS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <select className={`pl-sel big${category ? " set" : ""}`} value={category} onChange={(e) => setF("category", e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {[...new Set(s.pilots.map((p) => p.category).filter(Boolean))].map((a) => <option key={a as string} value={a as string}>{a}</option>)}
          </select>
          {payCol && (
            <select className={`pl-sel big${pay ? " set" : ""}`} value={pay} onChange={(e) => setF("pay", e.target.value)} aria-label={payCol.label}>
              <option value="">All payment statuses</option>
              {payOpts.map((a) => <option key={a} value={a}>{a}</option>)}
              <option value="__none">Not set</option>
            </select>
          )}
          {nFilters > 0 && <button type="button" className="pl-clear" onClick={() => setFilters(NO_FILTERS)}>Clear</button>}
        </div>
        <div className="pl-right">
          <button type="button" className={`btn ghost sm${picker ? " on" : ""}`} aria-expanded={picker} onClick={() => setPicker(!picker)}>Columns</button>
          <button type="button" className="btn ghost sm" onClick={exportCsv}>Export CSV</button>
          <div className="pl-add">
            <input placeholder="Add a store…" value={adding} onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (s.addPilot(adding)) setAdding(""); } }} />
            <button type="button" aria-label="Add store" onClick={() => { if (s.addPilot(adding)) setAdding(""); }}><IcPlus /></button>
          </div>
        </div>
      </div>

      <div className={`pl-viewbar${dirty ? " dirty" : ""}`} role="status">
        {dirty ? (<>
          <span className="pl-viewdot" />
          <span>{shared ? "Layout or filters changed. Only you see this until you save." : "This layout is not saved for the team yet."}</span>
          <span className="pl-viewact">
            {shared && <button type="button" className="btn ghost sm" onClick={discard}>Discard</button>}
            <button type="button" className="btn primary sm" onClick={saveView}>Save for everyone</button>
          </span>
        </>) : (
          <span>Team layout{shared?.at ? `, saved ${when(shared.at)}` : ""}{shared?.by ? ` by ${shared.by}` : ""}. Drag a heading or a column below to move it.</span>
        )}
      </div>

      {picker && (
        <div className="pl-panel">
          <div className="pl-panel-hd">
            <b>Columns</b>
            <span>Tick to show, drag to move. Saved for everyone with the Save button.</span>
            <button type="button" className="pl-linkbtn" onClick={() => { setVisible(DEFAULT_VISIBLE); setOrder(DEFAULT_ORDER); }}>Back to defaults</button>
          </div>
          <div className="pl-picker">
            {fullOrder.map((k) => {
              const c = byKey(k);
              if (!c || c.kind === "readonly") return null;
              const on = shown(k);
              return (
                <label key={k} className={`${on ? "on" : ""}${dragCol === k ? " dragging" : ""}`} {...dragProps(k)} title="Drag to move">
                  <span className="pl-grip" aria-hidden="true">⋮⋮</span>
                  <input type="checkbox" checked={on}
                    onChange={() => setVisible(on ? fullOrder.filter((x) => x !== k && shown(x)) : [...fullOrder.filter(shown), k])} />
                  {c.label}
                  {isCustomKey(k) && (
                    <button type="button" className="pl-colx" title={`Delete the ${c.label} column and its values`}
                      onClick={(e) => {
                        e.preventDefault(); e.stopPropagation();
                        if (confirm(`Delete the "${c.label}" column? The values stored under it go too.`)) {
                          s.removeCustomCol(k);
                          setVisible(visible.filter((x) => x !== k));
                          setOrder(fullOrder.filter((x) => x !== k));
                        }
                      }}>×</button>
                  )}
                </label>
              );
            })}
          </div>
          <span className="pl-newcol">
            <input placeholder="New column…" value={newCol} onChange={(e) => setNewCol(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCol(); } }} />
            <select value={newColKind} onChange={(e) => setNewColKind(e.target.value as "text" | "select" | "long" | "date")}>
              <option value="text">Text</option>
              <option value="select">Dropdown</option>
              <option value="long">Long text</option>
              <option value="date">Date</option>
            </select>
            <button type="button" onClick={addCol}>Add column</button>
          </span>
          <OptionEditor cols={fullOrder.map(byKey).filter(Boolean) as PilotCol[]} />
        </div>
      )}

      <div className="pl-wrap">
        <table className="pl-table log">
          <colgroup>
            <col style={{ width: 40 }} />
            {cols.map((c) => <col key={c.key as string} style={{ width: c.width }} />)}
            <col style={{ width: 40 }} />
          </colgroup>
          <thead>
            <tr>
              <th className="thin">#</th>
              {cols.map((c) => (
                <th key={c.key as string}
                  {...(c.kind !== "readonly" ? dragProps(c.key as string) : {})}
                  className={`${dragCol === c.key ? "dragging" : ""}${c.kind !== "readonly" ? " draggable" : ""}`}
                  title={c.kind !== "readonly" ? "Drag to move" : undefined}>
                  {c.label}
                </th>
              ))}
              <th className="thin" />
            </tr>
          </thead>
          <tbody>
            {grouped.map(({ g, items }) => (
              <Fragment key={g.id || "none"}>
                <tr className={`pl-group g-${slug(g.id)} t-${g.tone}`}>
                  <td colSpan={cols.length + 2}>
                    <span className="pl-dot" />
                    <b>{g.label}</b>
                    <span className="pl-group-n">{items.length}</span>
                    <em>{g.blurb}</em>
                  </td>
                </tr>
                {items.map((p) => (
                  <tr key={p.id} className={`pl-row s-${slug(g.id)} t-${g.tone}`}>
                    <td className="num">{p.n}</td>
                    {cols.map((c) => <td key={c.key as string} className={c.kind === "long" ? "wide" : undefined}><Cell p={p} col={c} /></td>)}
                    <td className="row-del">
                      <button type="button" className="icon-btn danger" aria-label={`Remove ${p.name}`}
                        onClick={() => { if (confirm(`Remove ${p.name}?`)) s.delPilot(p.id); }}><IcTrash /></button>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {!rows.length && <tr><td colSpan={cols.length + 2} className="pl-empty">No stores match those filters.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="pl-src">Every cell saves for everyone as you leave it. The layout saves with Save for everyone.</p>
    </div>
  );
}
