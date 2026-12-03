import { useSyncExternalStore } from "react";
import type { Activity, ActivityKind, Assignee, Comment, CustomCol, Feature, FeatureBand, Filter, Node, PilotStore, PilotView, Roadmap, Roster, Shot, SimpleMode, Status, TeamGran, Theme, TimelineMode, ViewId } from "./types";
import { DEFAULT_ROSTER, STATUS_CYCLE } from "./constants";
import { SEED_VERSION, seed, stampIds } from "./seed";
import { uid, newRoadmapId } from "./id";
import { makeHelpers, pruneTasks, type Helpers } from "./teams";
import { cardPriority, effStatus, normPriority, subtreeCounts, waveWord } from "./derive";
import { MOVE_TO, STAGE_LABEL, STAGE_STATUS, defaultNodeStage, defaultStage, placeCard, stageForStatus, stageOf, teamToBoard, type BoardTeam, type BoardView, type CardKind, type ReviewWith, type Stage } from "./board";
import { reconcile } from "./dates";
import { featureSeed } from "./featureSeed";
import { pilotSeed } from "./pilotSeed";
import { DEFAULT_STATUSES, STATUS_META } from "./pilotColumns";
import { autoLink, boardStatusOf, isDrifted, matchTask } from "./featureLink";
import { SHOT_MAX_PER_REQUEST, SHOT_TOTAL_BUDGET, fmtBytes } from "./shots";
import { parseLoose } from "./pilotDates";
import { CLIENT_ID, firebaseEnabled, loadRemote, saveRemote, subscribeRemote, type RemoteState } from "./remote";
import {
  isFinished, shiftSprintId, sprintId, sprintMembers, syncSprint, weekStart, weeksOf,
  type Sprint, type SprintWeeks,
} from "./sprint";

const ROADMAPS_KEY = "stackback_roadmaps_v3";
/** Set while a Firestore write is owed, cleared once it lands. Its presence on load means the
 *  last session ended with an edit that never reached the server. */
const PENDING_KEY = "stackback_pending_since";
/** The copy this browser last agreed with the server on. Every save is the difference
 *  between this and what is in memory, so it has to survive a reload for an edit recovered
 *  from the last session to be merged rather than blindly replayed. */
const BASE_KEY = "stackback_base_v1";
const ROSTER_KEY = "stackback_roster_v1";
const THEME_KEY = "stackback_theme";
/** Per-person, never shared: on a shared backend, everyone must keep their own identity. */
const ME_KEY = "stackback_me_v1";
/** Colour ramp, per browser like the theme. */
const PALETTE_KEY = "stackback_palette_v1";
const TEXT_KEY = "stackback_textscale_v1";
/** The id of the roadmap that mirrors the roadmap sheet. Any other roadmap is hand-made
 *  by the team and is never touched by a re-seed. */
const SHEET_ROADMAP_ID = "stackback";
/** Two surfaces hang off the roadmap header.
 *  UI/UX work: the hosted admin UI where prototypes are reviewed.
 *  Merchant UI: the WIP prototype, the approved state of every screen, now served from
 *  this app's own public/merchant folder rather than a localhost static server. It is the
 *  front door: its top-right link opens the module tracker, which holds the work in
 *  progress, the site map and every file and backlog item. Editing those files here and
 *  pushing redeploys them with the roadmap, so the two can never fall out of step. */
const DEFAULT_UIUX_URL = "https://stackback-admin-ui-iota.vercel.app/";
const DEFAULT_ADMIN_URL = "/merchant/StackBack_WIP_Prototype.html";
/** The activity log lives in the shared blob, so it has to stay bounded. */
const ACTIVITY_CAP = 300;
/** Rolling local snapshots, taken only before something destructive: resetting or deleting
 *  a roadmap, or importing over the top. They were also taken on every page load, which
 *  cost 5.7x the live state in duplicate copies and filled the list with identical entries
 *  from mere reloads. Loading a page is not a risk worth spending quota on; Download backup
 *  covers the deliberate case. */
const SNAP_KEY = "stackback_snapshots_v1";
const SNAP_MAX = 3;

interface Data {
  roadmaps: Roadmap[];
  activeId: string;
  roster: Roster;
  activity: Activity[];
  /** Everything StackBack, tracked in one place: the pilot sheet's feature list and its
   *  store list, alongside the roadmap itself. */
  features: Feature[];
  pilots: PilotStore[];
  /** One record per week, see lib/sprint.ts. Shared, because a sprint one browser can see
   *  and the rest cannot is not a commitment. */
  sprints?: Sprint[];
  seeded?: { features?: boolean; pilots?: boolean; dates?: boolean; featureRefs?: boolean };
  /** Categories added by the team on top of the ones the sheet arrived with. */
  pilotCategories?: string[];
  /** Dropdown values the team added, keyed by column. Kept with the data so extending a
   *  vocabulary is a UI action, not a deploy. */
  colOptions?: Record<string, string[]>;
  /** The team's chosen order for a dropdown, keyed by column. A value the order does not
   *  mention keeps its natural position after the ones it does, so adding an option never
   *  requires the order to be rewritten. */
  colOrder?: Record<string, string[]>;
  /** Values taken out of a dropdown, keyed by column. Recorded rather than deleted, because
   *  the shipped defaults come from the code and would otherwise reappear on the next load.
   *  Adding the same value back clears it from here. */
  colRemoved?: Record<string, string[]>;
  /** A tone name per dropdown value, keyed by column. Names, not hex, so the colour flips
   *  with the theme like every other colour here. The three shipped statuses carried theirs
   *  hardcoded in CSS, which left anything the team added with no colour at all. */
  colColors?: Record<string, Record<string, string>>;
  /** Columns the team added to the activation log. */
  customCols?: CustomCol[];
  /** The activation log's shared layout. See PilotView. */
  pilotView?: PilotView | null;
  /** Where the two admin surfaces live. Shared, so hosting them somewhere real is a
   *  one-time change for the whole team rather than a per-browser setting. */
  adminUrl?: string;
  uiuxUrl?: string;
}
export interface UiState {
  view: ViewId;
  tlMode: TimelineMode;
  simpleMode: SimpleMode;
  teamGran: TeamGran;
  filter: Filter;
  /** Board checklist disclosure. Opt-in: a card is closed unless its id is true here,
   *  so a fresh board opens quiet no matter how many subtasks a milestone carries. */
  boardOpen: Record<string, boolean>;
  /** Which lens the work board is showing: PM/CS, Design or Dev. */
  boardView: BoardView;
  simpleOpen: Record<string, boolean>;
  /** Which cards have their comment thread showing. */
  commentsOpen: Record<string, boolean>;
  sort: { key: string; dir: "asc" | "desc" } | null;
  theme: Theme;
  palette: string;
  /** Text size multiplier, 0.9 to 1.3. Per browser like the theme is, not shared: how big
   *  type needs to be is a fact about the person reading it and the screen they are on,
   *  not about the board. */
  textScale: number;
  activityOpen: boolean;
}

interface Entry {
  node: Node;
  arr: Node[];
  index: number;
  parentId: string;
}

function sheetRoadmap(): Roadmap {
  return { id: SHEET_ROADMAP_ID, name: "StackBack", tasks: seed().map(stampIds), seedVersion: SEED_VERSION };
}
/** Which prefix a new feature id gets, by the sheet block it belongs to. */
const REF_PREFIX: Record<FeatureBand, string> = { upcoming: "INT", merchant: "MR", partner: "PT" };

function defaultData(): Data {
  return {
    roadmaps: [sheetRoadmap()], activeId: SHEET_ROADMAP_ID, roster: clone(DEFAULT_ROSTER),
    activity: [], features: [], pilots: [], sprints: [], seeded: {}, pilotCategories: [],
    adminUrl: DEFAULT_ADMIN_URL, uiuxUrl: DEFAULT_UIUX_URL,
  };
}
/** Replace a stored copy of the sheet roadmap that predates the current SEED_VERSION.
 *  Returns true when something was re-seeded, so the caller can persist the fresh copy. */
function reseedIfStale(roadmaps: Roadmap[]): boolean {
  const i = roadmaps.findIndex((r) => r.id === SHEET_ROADMAP_ID);
  if (i < 0) { roadmaps.unshift(sheetRoadmap()); return true; }
  if ((roadmaps[i].seedVersion || 1) >= SEED_VERSION) return false;
  roadmaps[i] = { ...sheetRoadmap(), name: roadmaps[i].name };
  return true;
}
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

export class Store {
  data: Data = defaultData();
  ui: UiState = {
    // The board is the only view left; a stored "timeline" from before still lands there.
    view: "board", tlMode: "swim", simpleMode: "stage", teamGran: "team",
    filter: null, boardOpen: {}, boardView: "pm", simpleOpen: {}, commentsOpen: {}, sort: null,
    theme: "auto", palette: "lime", textScale: 1, activityOpen: false,
  };
  /** Display name used for authorship on comments and activity. Local to this browser. */
  me = "";
  helpers: Helpers = makeHelpers(this.data.roster);
  private listeners = new Set<() => void>();
  private version = 0;
  hydrated = false;
  /** True once hydrate() has finished, as opposed to `hydrated`, which is set the moment it
   *  STARTS so two callers cannot both run it. Anything that writes a snapshot of the board
   *  has to wait for this one: during the load the board still holds the seeded default, and
   *  a sprint opened against that would freeze a commitment nobody made. */
  ready = false;
  /** How this browser met the shared backend, for the banner that reports the switchover.
   *  "promoted" means it carried the local board up; "seeded" means it found nothing to
   *  carry and the defaults were written; "adopted" means the shared copy already existed. */
  migrated: "promoted" | "seeded" | "adopted" | null = null;
  /** True when this load found an edit that never reached the server and put it back. */
  recovered = false;
  /** Where the shared copy stands, for the topbar chip. A save that fails quietly reads
   *  exactly like a save that worked until the page reloads, and a save in flight reads the
   *  same as both, so all three states are shown rather than only the bad one. */
  saveState: "idle" | "saving" | "saved" | "failed" = "idle";
  private savedTimer: ReturnType<typeof setTimeout> | null = null;
  private setSaveState(v: Store["saveState"]) {
    if (this.savedTimer) { clearTimeout(this.savedTimer); this.savedTimer = null; }
    /* "Saved" is a confirmation, not a status: it earns a couple of seconds and then gets out
       of the way, so the chip is not a permanent fixture in a header that is already full. */
    if (v === "saved") this.savedTimer = setTimeout(() => { this.saveState = "idle"; this.notify(); }, 2200);
    if (this.saveState === v) return;
    this.saveState = v;
    this.notify();
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getSnapshot = () => this.version;
  private notify() {
    this.version++;
    this.listeners.forEach((l) => l());
  }
  private rebuildHelpers() {
    this.helpers = makeHelpers(this.data.roster);
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubRemote: (() => void) | null = null;

  /** What the server held the last time this browser and it agreed. Saves send the difference
   *  between this and the current state, never the whole state, which is what stops one stale
   *  tab rewriting everyone else's work. */
  private base: RemoteState | null = null;
  private setBase(st: RemoteState | null) {
    this.base = st ? (JSON.parse(JSON.stringify(st)) as RemoteState) : null;
    try {
      if (this.base) localStorage.setItem(BASE_KEY, JSON.stringify(this.base));
      else localStorage.removeItem(BASE_KEY);
    } catch { /* quota: the merge falls back to a full write, which is the old behaviour */ }
  }
  private readBase(): RemoteState | null {
    try { return JSON.parse(localStorage.getItem(BASE_KEY) || "null") as RemoteState | null; }
    catch { return null; }
  }

  /* ---- persistence ---- */
  async hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    try { this.ui.theme = (localStorage.getItem(THEME_KEY) as Theme) || "auto"; } catch {}
    try { this.me = localStorage.getItem(ME_KEY) || ""; } catch {}
    try { this.ui.palette = localStorage.getItem(PALETTE_KEY) || "lime"; } catch {}
    try { this.ui.textScale = Number(localStorage.getItem(TEXT_KEY)) || 1; } catch {}

    if (firebaseEnabled) {
      // Shared backend. Falls back to the seeded default on any error.
      try {
        const r = await loadRemote();
        if (r) {
          r.roadmaps.forEach((rm) => (rm.tasks = (rm.tasks || []).map(stampIds)));
          const stale = reseedIfStale(r.roadmaps);
          this.data.roadmaps = r.roadmaps;
          this.data.activeId = r.activeId || r.roadmaps[0].id;
          if (r.roster && r.roster.Engineering) this.data.roster = r.roster;
          this.data.activity = Array.isArray(r.activity) ? r.activity : [];
          this.data.adminUrl = r.adminUrl || DEFAULT_ADMIN_URL;
          this.data.uiuxUrl = r.uiuxUrl || DEFAULT_UIUX_URL;
          this.data.features = Array.isArray(r.features) ? r.features : [];
          this.data.pilots = Array.isArray(r.pilots) ? r.pilots : [];
          this.data.sprints = Array.isArray(r.sprints) ? r.sprints : [];
          this.data.seeded = r.seeded || {};
          this.data.pilotCategories = r.pilotCategories || [];
          this.data.colOptions = r.colOptions || {};
          this.data.colOrder = r.colOrder || {};
          this.data.colRemoved = r.colRemoved || {};
          this.data.colColors = r.colColors || {};
          this.data.customCols = r.customCols || [];
          this.data.pilotView = (r.pilotView as PilotView) || null;
          this.setBase(r);
          this.migrated = "adopted";
          if (stale) {
            /* A seed bump replaces the sheet roadmap with the copy in the code. That is the
               point of it, but it is still the one write that can discard board edits, so it
               is snapshotted first and said out loud rather than happening quietly. */
            this.snapshot("before re-seed");
            this.log("roadmap", "Roadmap re-seeded", `sheet updated to v${SEED_VERSION}; previous board saved to snapshots`);
            this.persist();
          }
          /* An edit from the last session may never have reached the server. Recover it as a
             merge against the base that edit was made on, so it adds this browser's change
             back without carrying the rest of that stale copy over anyone else. Without a
             stored base there is no way to tell a local edit from a local absence, and the
             recovery is skipped rather than guessed at. */
          let pending: string | null = null;
          try { pending = localStorage.getItem(PENDING_KEY); } catch {}
          if (pending) {
            const storedBase = this.readBase();
            if (storedBase) {
              const server = this.remoteState();
              const local = this.adoptLocal();
              if (local.found) {
                this.base = storedBase;
                const res = await saveRemote(this.remoteState(), storedBase);
                if (res.ok && res.state) { this.adoptRemote(res.state); this.recovered = true; }
                else { this.adoptRemote(server); }
              }
            }
            try { localStorage.removeItem(PENDING_KEY); } catch {}
          }
        } else {
          /* Nothing shared yet. This is the one moment the local board can be promoted, so
             adopt it before writing: seeding the default here would silently discard whatever
             this browser has been the only copy of. */
          const local = this.adoptLocal();
          const res = await saveRemote(this.remoteState(), null);
          if (res.ok && res.state) this.setBase(res.state);
          this.migrated = local.found ? "promoted" : "seeded";
        }
        // Live updates from other browsers. Our own echo is filtered by client id.
        this.unsubRemote = subscribeRemote((incoming) => {
          this.adoptRemote(incoming);
          this.setBase(incoming);
          this.notify(); // no persist: adopting someone else's write must not echo back
        });
      } catch (e) {
        console.warn("Firestore hydrate failed, using defaults:", e);
      }
    } else {
      const local = this.adoptLocal();
      if (local.stale) this.persist();
    }

    this.watchUnload();
    this.seedModulesOnce();
    this.rebuildHelpers();
    this.applyTheme();
    this.ready = true;
    this.notify();
  }
  /** Apply a copy of the shared state to memory. One routine, because hydrate, the live
   *  listener and the result of a save all have to land the same way; three near-identical
   *  copies of this is how a field added to one of them went missing from the others. */
  private adoptRemote(r: RemoteState) {
    r.roadmaps.forEach((rm) => (rm.tasks = (rm.tasks || []).map(stampIds)));
    this.data.roadmaps = r.roadmaps;
    this.data.activeId = r.activeId || r.roadmaps[0]?.id || SHEET_ROADMAP_ID;
    if (r.roster && r.roster.Engineering) this.data.roster = r.roster;
    this.data.activity = Array.isArray(r.activity) ? r.activity : [];
    this.data.adminUrl = r.adminUrl || DEFAULT_ADMIN_URL;
    this.data.uiuxUrl = r.uiuxUrl || DEFAULT_UIUX_URL;
    this.data.features = Array.isArray(r.features) ? r.features : [];
    this.data.pilots = Array.isArray(r.pilots) ? r.pilots : [];
    this.data.sprints = Array.isArray(r.sprints) ? r.sprints : [];
    this.data.seeded = r.seeded || {};
    this.data.pilotCategories = r.pilotCategories || [];
    this.data.colOptions = r.colOptions || {};
    this.data.colOrder = r.colOrder || {};
    this.data.colRemoved = r.colRemoved || {};
    this.data.colColors = r.colColors || {};
    this.data.customCols = r.customCols || [];
    this.data.pilotView = (r.pilotView as PilotView) || null;
    this.rebuildHelpers();
  }

  /** Read this browser's saved board into state. Used both offline, where localStorage is
   *  the store, and once on the way to Firestore, where it is the migration: the local copy
   *  is the only record of everything logged before the shared backend existed.
   *
   *  Reads only. The local copy is deliberately left in place as a fallback. */
  private adoptLocal(): { found: boolean; stale: boolean } {
    let found = false, stale = false;
    try {
      const raw = localStorage.getItem(ROADMAPS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && p.roadmaps && p.roadmaps.length) {
          p.roadmaps.forEach((r: Roadmap) => (r.tasks = (r.tasks || []).map(stampIds)));
          stale = reseedIfStale(p.roadmaps);
          this.data.roadmaps = p.roadmaps;
          this.data.activeId = p.activeId || p.roadmaps[0].id;
          this.data.activity = Array.isArray(p.activity) ? p.activity : [];
          this.data.adminUrl = p.adminUrl || DEFAULT_ADMIN_URL;
          this.data.uiuxUrl = p.uiuxUrl || DEFAULT_UIUX_URL;
          this.data.features = Array.isArray(p.features) ? p.features : [];
          this.data.pilots = Array.isArray(p.pilots) ? p.pilots : [];
          this.data.sprints = Array.isArray(p.sprints) ? p.sprints : [];
          this.data.seeded = p.seeded || {};
          this.data.pilotCategories = p.pilotCategories || [];
          this.data.colOptions = p.colOptions || {};
          this.data.colOrder = (p.colOrder as Record<string, string[]>) || {};
          this.data.colRemoved = (p.colRemoved as Record<string, string[]>) || {};
          this.data.colColors = (p.colColors as Record<string, Record<string, string>>) || {};
          this.data.customCols = p.customCols || [];
          this.data.pilotView = (p.pilotView as PilotView) || null;
          found = true;
        }
      }
    } catch {}
    try {
      const r = JSON.parse(localStorage.getItem(ROSTER_KEY) || "null");
      if (r && r.Engineering && r.Design && r.PM) this.data.roster = r;
    } catch {}
    return { found, stale };
  }

  /** First run only: load the pilot sheet's feature and store lists, and auto-link each
   *  feature to the roadmap task that delivers it where the titles clearly agree. */
  private seedModulesOnce() {
    const sd = (this.data.seeded = this.data.seeded || {});
    let changed = false;
    if (!sd.features && !(this.data.features || []).length) {
      const rows = featureSeed().map((f) => ({ ...f, id: uid("f_"), updatedAt: new Date().toISOString() }));
      autoLink(rows, this.tasks);
      this.data.features = rows;
      sd.features = true; changed = true;
    }
    if (!sd.pilots && !(this.data.pilots || []).length) {
      this.data.pilots = pilotSeed().map((r) => ({ ...r, id: uid("p_") }));
      sd.pilots = true; changed = true;
    }
    if (changed) this.persist();
    this.linkRequestStoresOnce();
    this.migrateDatesOnce();
    this.backfillFeatureRefsOnce();
  }

  /** Every feature carries an id now, issued by the app rather than typed. The sheet's own
   *  three prefixes are kept because they say where a row came from: INT for planned work,
   *  MR for a merchant ask, PT for a partner one. An id is issued once and never reissued,
   *  so a merchant request promoted to Upcoming keeps its MR number instead of losing the
   *  fact that a merchant asked for it. */
  nextFeatureRef(band: FeatureBand): string {
    const prefix = REF_PREFIX[band] || "INT";
    const re = new RegExp(`^${prefix}-(\\d+)$`, "i");
    let max = 0;
    this.features.forEach((f) => {
      const m = re.exec((f.ref || "").trim());
      if (m) max = Math.max(max, Number(m[1]));
    });
    return `${prefix}-${String(max + 1).padStart(2, "0")}`;
  }

  /** Requests logged from the Pilots module never got an id, so a merchant ask was the one
   *  row you could not refer to by number. Fill the blanks once. Only ever writes into an
   *  empty ref, so nothing that already has an id can be renumbered by this. */
  private backfillFeatureRefsOnce() {
    const sd = (this.data.seeded = this.data.seeded || {});
    if (sd.featureRefs) return;
    let n = 0;
    this.features.forEach((f) => {
      if (!(f.ref || "").trim()) { f.ref = this.nextFeatureRef(f.band); n++; }
    });
    /* Nothing to fill means nothing to save. Returning without setting the flag costs one
       scan of 60 rows on each load and buys the guarantee that a board where every feature
       already has an id is not written to at all on deploy. */
    if (!n) return;
    sd.featureRefs = true;
    this.persist();
    this.log("roadmap", "Feature ids", `${n} issued`);
  }
  /** The date columns were free text. Convert what is already stored to ISO so they can
   *  become real date fields. Anything unrecognised is left exactly as typed rather than
   *  guessed at, and the migration runs once. */
  private migrateDatesOnce() {
    const sd = (this.data.seeded = this.data.seeded || {});
    if (sd.dates) return;
    let n = 0;
    const FIELDS: (keyof PilotStore)[] = ["groupCreated", "pilotStart", "pilotEnd", "lastTouch"];
    this.pilots.forEach((p) => {
      FIELDS.forEach((f) => {
        const raw = p[f] as string | null | undefined;
        const iso = parseLoose(raw);
        if (iso && iso !== raw) { (p as unknown as Record<string, string>)[f as string] = iso; n++; }
      });
    });
    sd.dates = true;
    this.persist();
    if (n) this.log("roadmap", "Pilot dates", `${n} converted to real dates`);
  }
  /** Categories are a list the team extends, not a fixed vocabulary. */
  get pilotCategories(): string[] {
    const set = new Set<string>(this.data.pilotCategories || []);
    this.pilots.forEach((p) => { if (p.category) set.add(p.category); });
    return [...set].sort();
  }
  addPilotCategory(name: string): boolean {
    name = (name || "").trim();
    if (!name) return false;
    const list = (this.data.pilotCategories = this.data.pilotCategories || []);
    if (list.some((x) => x.toLowerCase() === name.toLowerCase())) return false;
    list.push(name);
    this.commit();
    return true;
  }
  /** Push this browser's saved copy up as the shared one, replacing what is there.
   *
   *  Needed because the automatic promotion only fires when Firestore is empty. If a browser
   *  with nothing in it connects first, it writes the defaults and every other browser then
   *  adopts them. Nothing is lost when that happens, because the local copy is only ever
   *  read, so this puts it back. Destructive to the shared copy by design: it is the
   *  recovery, and it says so before it runs. */
  async restoreLocal(): Promise<{ ok: boolean; tasks: number }> {
    if (!firebaseEnabled) return { ok: false, tasks: 0 };
    const local = this.adoptLocal();
    if (!local.found) return { ok: false, tasks: 0 };
    const tasks = this.data.roadmaps.reduce((n, r) => n + (r.tasks || []).length, 0);
    // No base: this one is meant to replace the shared copy, and says so before it runs.
    const res = await saveRemote(this.remoteState(), null);
    if (res.ok && res.state) this.setBase(res.state);
    this.rebuildHelpers();
    this.log("roadmap", "Board restored", `this browser's copy is now the shared one, ${tasks} tasks`);
    this.notify();
    return { ok: true, tasks };
  }

  /** Every value a dropdown should offer: what the code ships, what the team has added, and
   *  anything already sitting in the data so a free-typed value never disappears from its own
   *  list. */
  optionsFor(key: string, base: string[]): string[] {
    const lc = (v: string) => v.toLowerCase();
    const set = new Set<string>(base);
    if (key === "category") (this.data.pilotCategories || []).forEach((v) => set.add(v));
    (this.data.colOptions?.[key] || []).forEach((v) => set.add(v));
    const gone = new Set((this.data.colRemoved?.[key] || []).map(lc));
    const all = [...set].filter((v) => !gone.has(lc(v)));
    const order = this.data.colOrder?.[key];
    if (!order || !order.length) return all;
    /* A value the order does not name sorts after every value it does, keeping its own
       relative position, so an option added later lands at the end rather than at random. */
    const rank = new Map(order.map((v, i) => [lc(v), i]));
    return all
      .map((v, i) => ({ v, r: rank.has(lc(v)) ? (rank.get(lc(v)) as number) : order.length + i }))
      .sort((a, b) => a.r - b.r)
      .map((x) => x.v);
  }
  addColOption(key: string, name: string): boolean {
    name = (name || "").trim();
    if (!name) return false;
    // Adding a value back is the undo for removing it.
    const rem = this.data.colRemoved?.[key];
    if (rem?.length && this.data.colRemoved) {
      this.data.colRemoved[key] = rem.filter((x) => x.toLowerCase() !== name.toLowerCase());
    }
    if (key === "category") return this.addPilotCategory(name);
    const bag = (this.data.colOptions = this.data.colOptions || {});
    const list = (bag[key] = bag[key] || []);
    if (list.some((x) => x.toLowerCase() === name.toLowerCase())) { this.commit(); return false; }
    list.push(name);
    this.commit();
    return true;
  }
  /** Swap a value with its neighbour. The whole resulting list is stored as the order, so it
   *  stays right whichever of the three sources each value came from. */
  moveColOption(key: string, base: string[], name: string, dir: "up" | "down"): boolean {
    const list = this.optionsFor(key, base);
    const i = list.indexOf(name);
    const j = i + (dir === "up" ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return false;
    [list[i], list[j]] = [list[j], list[i]];
    const bag = (this.data.colOrder = this.data.colOrder || {});
    bag[key] = list;
    this.commit();
    return true;
  }
  /** How many stores currently hold this value. A value in use is not removable: taking it
   *  out of the list does not take it out of the rows carrying it, and the cell would then
   *  show a value its own dropdown denies. */
  colOptionUses(key: string, name: string): number {
    return this.pilots.filter((p) => {
      const v = key.startsWith("c_")
        ? p.custom?.[key]
        : (p as unknown as Record<string, unknown>)[key];
      return typeof v === "string" && v.toLowerCase() === name.toLowerCase();
    }).length;
  }
  /** Every status worth a count, in the order the values panel sets: the ones the dropdown
   *  offers, then the no-status bucket, then anything still sitting on a store but no longer
   *  offered. Counted over whatever list the caller passes, so the log's filtered view and
   *  the stats tab's whole roster share one definition instead of three hardcoded names. */
  statusBuckets(list: PilotStore[]): { value: string; label: string; tone: string; n: number }[] {
    const offered = this.optionsFor("activationStatus", DEFAULT_STATUSES);
    const inData = [...new Set(list.map((p) => p.activationStatus || ""))];
    const stray = inData.filter((v) => v && !offered.includes(v)).sort();
    return [...new Set([...offered, "", ...stray])].map((value) => ({
      value,
      label: STATUS_META[value]?.label || value,
      tone: this.colColor("activationStatus", value) || STATUS_META[value]?.tone || "dash",
      n: list.filter((p) => (p.activationStatus || "") === value).length,
    }));
  }
  /** The tone chosen for a value, or null to fall back to whatever the code defaults to. */
  colColor(key: string, value: string): string | null {
    return this.data.colColors?.[key]?.[value] || null;
  }
  setColColor(key: string, value: string, tone: string) {
    const bag = (this.data.colColors = this.data.colColors || {});
    const forKey = (bag[key] = bag[key] || {});
    if (tone) forKey[value] = tone; else delete forKey[value];
    this.commit();
  }
  removeColOption(key: string, name: string): boolean {
    if (this.colOptionUses(key, name)) return false;
    const bag = (this.data.colRemoved = this.data.colRemoved || {});
    const list = (bag[key] = bag[key] || []);
    if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name);
    if (this.data.colOptions?.[key]) {
      this.data.colOptions[key] = this.data.colOptions[key].filter((x) => x.toLowerCase() !== name.toLowerCase());
    }
    if (key === "category" && this.data.pilotCategories) {
      this.data.pilotCategories = this.data.pilotCategories.filter((x) => x.toLowerCase() !== name.toLowerCase());
    }
    this.log("roadmap", name, `removed from the ${key} values`);
    this.commit();
    return true;
  }
  get customCols(): CustomCol[] { return this.data.customCols || []; }
  get pilotView(): PilotView | null { return this.data.pilotView || null; }
  /** Saves the activation log's layout for the whole team. */
  savePilotView(v: { order: string[]; visible: string[]; filters: Record<string, string> }) {
    this.data.pilotView = { order: [...v.order], visible: [...v.visible], filters: { ...v.filters },
      at: new Date().toISOString(), by: this.me || undefined };
    this.log("roadmap", "Pilot table layout saved", `${v.visible.length} columns shown`);
    this.commit();
  }
  /** Adds a column to the activation log. The key is derived from the label but prefixed and
   *  uniquified, so two columns named the same do not overwrite each other's values. */
  addCustomCol(label: string, kind: CustomCol["kind"]): string | null {
    label = (label || "").trim();
    if (!label) return null;
    const list = (this.data.customCols = this.data.customCols || []);
    if (list.some((c) => c.label.toLowerCase() === label.toLowerCase())) return null;
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "col";
    let key = `c_${slug}`;
    for (let i = 2; list.some((c) => c.key === key); i++) key = `c_${slug}_${i}`;
    list.push({ key, label, kind });
    this.log("roadmap", "Column added", `${label} (${kind})`);
    this.commit();
    return key;
  }
  /** Drops the column and the values under it. Confirmed in the UI, because the values go too. */
  removeCustomCol(key: string) {
    this.data.customCols = this.customCols.filter((c) => c.key !== key);
    this.pilots.forEach((p) => { if (p.custom) delete p.custom[key]; });
    this.commit();
  }
  setBoardView(v: BoardView) { this.ui.boardView = v; this.commit(); }

  /** Move a card up or down its column. The position is the priority, so this is what
   *  setting a priority IS; the number on the card is the rank it produces.
   *
   *  `siblings` is the column as the board draws it, in the order it draws it, because only
   *  the board knows which cards share a column. Ranks are rewritten across the whole column
   *  on every move, so a column with no ranks yet gets them on the first nudge rather than
   *  needing a migration. */
  reorderCard(id: string, siblings: string[], dir: -1 | 1) {
    const at = siblings.indexOf(id);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= siblings.length) return;
    const next = [...siblings];
    next.splice(to, 0, next.splice(at, 1)[0]);
    next.forEach((cardId, i) => {
      const n = this.findEntry(cardId)?.node;
      if (n) { n.boardOrder = i; return; }
      const f = this.features.find((x) => x.id === cardId);
      if (f) { f.boardOrder = i; f.updatedAt = new Date().toISOString(); }
    });
    const e = this.findEntry(id);
    this.log("move", e?.node.title || this.features.find((x) => x.id === id)?.title || "Card",
      `to ${to + 1} of ${next.length}`, e?.node.id);
    this.commit();
  }

  /** Delete a card from the board, whichever record it is. */
  delCard(id: string) {
    if (this.findEntry(id)) { this.del(id); return; }
    const i = this.features.findIndex((x) => x.id === id);
    if (i < 0) return;
    this.log("delete", this.features[i].title);
    this.data.features.splice(i, 1);
    this.commit();
  }

  /** Move a card to a stage on the work board.
   *
   *  `team` and `review` are written in the same commit as the stage, never after it: a card
   *  in `pm_handover` for one render with no team on it is a card in nobody's column.
   *  Clearing them on the way back is deliberate too, so re-handing a card asks again rather
   *  than quietly reusing an answer from a fortnight ago. */
  /** Every card on the board, roadmap tasks and requests alike, with the stage each one
   *  sits at. A task's stage is derived from the status and team it already carried unless
   *  somebody has moved it, so nothing was backfilled to make the board right. */
  boardCards(): { id: string; node?: Node; feature?: Feature; stage: Stage; teams: BoardTeam[]; team: BoardTeam | null; review: ReviewWith | null }[] {
    const out: ReturnType<Store["boardCards"]> = [];
    for (const f of this.features) {
      /* `stageOf` reads the sheet's own status, and almost every request's sheet status is
         still "Not started" because nobody edits that column once the work is linked to a
         roadmap task. The app already resolves this: `featureStatus` takes the LINKED task's
         board status when there is one. Reading the raw column put 60 requests in Not started
         while the tasks delivering them were half built. */
      /* Same question as a task: which teams are on it. The sheet's Team column, plus
         anybody assigned since it became a card on this board. */
      /* And the same for who has it: a request whose own Team column is blank is owned by
         whoever owns the roadmap task delivering it. The features sheet leaves Team blank far
         more often than the roadmap does, so without this most requests were unassigned and
         sat in the backlog while the work was plainly with a team. */
      const task = this.featureTask(f);
      const { stage, teams } = placeCard({
        kind: f.kind, stage: f.stage, boardTeam: f.boardTeam,
        /* The card's own column and the delivering task's, both handed over: `placeCard`
           takes the more specific rather than a fixed winner. */
        status: (f.sheetStatus || "").toLowerCase() === "done" ? "Done" : f.sheetStatus,
        linkedStatus: task ? boardStatusOf(task) : null,
        named: [
          f.team,
          ...(f.assignees || []).map((a) => this.helpers.assigneeTeam(a)),
          ...(task ? [task.team, ...(task.assignees || []).map((a) => this.helpers.assigneeTeam(a))] : []),
        ],
      });
      out.push({
        id: f.id, feature: f, stage, teams,
        team: f.boardTeam ?? teams[0] ?? null, review: f.reviewWith ?? null,
      });
    }
    for (const t of this.activeRoadmap().tasks || []) {
      /* Handed over: one team, theirs. Not handed over: every team the sheet names on it,
         which is the Team column AND the team assignees, because the column says
         "Engineering" on cards carrying a Design assignee and reading it alone left Design's
         board empty. `team` stays for the chip and for resolving a drop; `teams` is what
         decides which boards it appears on. */
      /* `nodeTeams` returns the sheet's Team column ALONE when it is set, and ignores the
         assignees, which is right for the roadmap's own attribution and wrong here: the
         board asks which teams are on this card, and the sheet says "Engineering" on cards
         carrying a Design team assignee. Reading the column alone is why Design's board read
         zero while the sheet had design work on it. Both answers are true, so both count. */
      const { stage, teams } = placeCard({
        kind: t.kind, stage: t.stage, boardTeam: t.boardTeam,
        /* A task has no sheet column and no task above it: its own rolled-up status is the
           only one there is, and `defaultNodeStage` is what reads it. */
        status: boardStatusOf(t),
        named: [t.team, ...(t.assignees || []).map((a) => this.helpers.assigneeTeam(a))],
      });
      out.push({
        id: t.id, node: t, stage, teams,
        team: t.boardTeam ?? teamToBoard(t.team) ?? teams[0] ?? null,
        review: t.reviewWith ?? null,
      });
    }
    return out;
  }

  /** Does this roadmap card match the active team or person filter? Matches on the card
   *  itself OR anything under it, because a milestone whose only Design subtask is the one
   *  you filtered for is a card Design needs to see. */
  nodeInFilter(n: Node): boolean {
    const f = this.ui.filter;
    if (!f) return true;
    const hit = (x: Node): boolean =>
      (f.type === "person"
        ? (x.assignees || []).some((a) => !a.isTeam && a.name === f.name)
        : this.helpers.nodeInTeam(x, f.name))
      || (x.children || []).some(hit);
    return hit(n);
  }

  /** The same question for a request. It has no assignees, so it matches on the team it was
   *  handed to, the team column the sheet carried, or who raised it. */
  featureInFilter(f: Feature, boardTeam: BoardTeam | null): boolean {
    const flt = this.ui.filter;
    if (!flt) return true;
    if (flt.type === "person") return (f.requestedBy || "") === flt.name;
    return boardTeam === flt.name || f.team === flt.name;
  }

  /** A new card on the board. A roadmap task, because that is what the board's cards are
   *  and what everything else in the app already understands: Features links to it, the
   *  activity log names it, the metrics count it. */
  /** A rank that sorts above everything currently on the board.
   *
   *  An unranked card sorts LAST (see `rank` in WorkBoard), so a new one landed at the
   *  bottom of a column of seventy — which is where you do not look. One below the current
   *  minimum rather than a fixed -1, so the second card added still comes out above the
   *  first. */
  private topOfBoard(): number {
    let lo = 0;
    const seen = (v: number | null | undefined) => { if (typeof v === "number" && v < lo) lo = v; };
    const walk = (n: Node) => { seen(n.boardOrder); (n.children || []).forEach(walk); };
    this.data.roadmaps.forEach((r) => (r.tasks || []).forEach(walk));
    this.features.forEach((f) => seen(f.boardOrder));
    return lo - 1;
  }

  addBoardCard(title: string, kind: CardKind): string | null {
    title = (title || "").trim();
    if (!title) return null;
    const r = this.activeRoadmap();
    /* Next, not Now. A new card is something somebody has just thought of, not something
       the team has committed to this sprint, and defaulting it to Now put every passing
       idea straight into the week's scope. Next with no team is the backlog, which is
       where an unsorted card belongs until PM hands it on. */
    const node: Node = stampIds({
      id: "", title, status: "planned" as Status, assignees: [], children: [],
      priority: 2, kind, boardOrder: this.topOfBoard(), createdAt: new Date().toISOString(),
    });
    r.tasks.push(node);
    this.log("add", title, `new ${kind} on the board`, node.id);
    this.commit();
    return node.id;
  }

  /** Move a card to a team, from the card's own menu. The same write the nudge makes. */
  moveToTeam(id: string, team: BoardTeam | null, stage: Stage) {
    /* Sent back to the pile: which pile is the card's own kind. The menu cannot know it, so
       it passes the request and the answer is worked out here. */
    const node = this.findEntry(id)?.node;
    const kind = (node?.kind ?? this.features.find((x) => x.id === id)?.kind ?? "feature") as CardKind;
    if (!team) { this.sendToBacklog(id); return; }
    this.setStage(id, stage, { team, review: null });
  }

  /** Give a card back: nobody holds it any more.
   *
   *  "Back to the backlog" only cleared `boardTeam`, and the backlog is filtered on the
   *  DERIVED team list — the card's own Team column plus whoever is assigned to it. So on
   *  any card with a name on it the menu item did nothing visible: the card stayed exactly
   *  where it was, on the same board, and the one action whose whole purpose is to let go
   *  of a card was the one action that could not.
   *
   *  The backlog is "cards nobody has taken", which the board says in those words. So
   *  letting go has to mean letting go of all three: the handover, the Team column and the
   *  people. The caller confirms first where there are people to lose. */
  sendToBacklog(id: string) {
    const e = this.findEntry(id);
    const n = e?.node as (Node & Record<string, unknown>) | undefined;
    if (!n) return;
    const kind = (n.kind ?? "feature") as CardKind;
    const had = (n.assignees || []).map((a) => a.name);
    n.assignees = [];
    n.team = null;
    n.boardTeam = null;
    n.reviewWith = null;
    if ("updatedAt" in n) (n as { updatedAt?: string }).updatedAt = new Date().toISOString();
    this.setStage(id, defaultStage(kind), { team: null, review: null });
    this.log("move", n.title, had.length ? `back to the backlog, off ${had.join(", ")}` : "back to the backlog", id);
    this.commit();
  }

  setStage(id: string, stage: Stage, opts?: { team?: BoardTeam | null; review?: ReviewWith | null }) {
    const node = this.findEntry(id)?.node;
    /* `findEntry` returns a request AS a Node, so there is one path and this is it. There
       used to be a second copy below for requests, unreachable for that reason, and by the
       time anybody noticed the rule in it had drifted from the rule in this one. */
    if (node) this.setNodeStage(node, stage, opts);
  }

  /** The same move on a roadmap task. Kept apart because the two records store different
   *  things, not because the rule differs: it is the same stage field either way. */
  private setNodeStage(n: Node, stage: Stage, opts?: { team?: BoardTeam | null; review?: ReviewWith | null }) {
    const was = n.stage || defaultNodeStage(effStatus(n), n.team, n.kind);
    if (was === stage && !opts) return;
    n.stage = stage;
    if (opts && "team" in opts) n.boardTeam = opts.team ?? null;
    if (opts && "review" in opts) n.reviewWith = opts.review ?? null;
    /* Only when the caller EXPLICITLY passes `team: null`, which is "Back to the backlog"
       saying nobody has this. Clearing it whenever a team was not mentioned broke two things
       in turn: "Hand to PM" set the owner and wiped it in the next line, and dragging a card
       to the Roadmap's Not started cleared its owner — and that lens shows owned work only,
       so the card vanished from the board it had just been dropped on. */
    const cleared = Boolean(opts && "team" in opts && !opts.team);
    if ((stage === "bug" || stage === "feature") && cleared) { n.boardTeam = null; n.reviewWith = null; }
    if (!["dev_review", "dev_approved", "prod"].includes(stage)) n.reviewWith = null;
    /* The checkbox follows the column, because a card that reads planned while it sits in
       In progress is exactly the drift this board exists to remove. Production is the only
       one that reaches the whole subtree: shipping a milestone ships its checklist, while
       starting one does not finish anything. */
    if (stage === "prod") { if (effStatus(n) !== "done") this.setDeep(n, "done"); }
    else if (STAGE_STATUS[stage] && n.status !== STAGE_STATUS[stage]) {
      n.status = STAGE_STATUS[stage] as Status;
    }
    if ("updatedAt" in n) (n as { updatedAt?: string }).updatedAt = new Date().toISOString();
    const team = n.boardTeam ?? teamToBoard(n.team);
    const who = team === "Engineering" ? "dev" : team === "Design" ? "design" : null;
    this.log("stage", n.title, `${STAGE_LABEL[was]} to ${STAGE_LABEL[stage]}${who ? `, with ${who}` : ""}`, n.id);
    this.commit();
  }

  /** The horizon a card sits on. It used to be which column the board drew it in; the board
   *  is a workflow now, so it is a tag on the card and a new card was born without one. */
  setPriority(id: string, p: 1 | 2 | 3) {
    const n = this.findEntry(id)?.node;
    if (!n || cardPriority(n) === p) return;
    /* A request's `priority` is the sheet's text column, so its horizon goes in its own
       field. A roadmap task has one horizon and the roadmap tree shares it. */
    if (this.features.some((f) => f.id === id)) (n as unknown as Feature).boardPriority = p;
    else n.priority = p;
    /* The horizon routes a card that nobody has started: Now means PM has picked it up,
       Future means it goes back in the pile. A card already in flight only gets the tag —
       marking live design work "Future" should not take it off the designer's board.
       `pm_handover` counts as not started: it has been handed over, not begun.
       Read from the board rather than from `n.stage`, which is only set once somebody has
       moved the card: a shipped request derives `prod` and has no stored stage at all. */
    const card = this.boardCards().find((c) => c.id === id);
    const stage = card?.stage || defaultStage(n.kind);
    const inThePile = stage === "bug" || stage === "feature" || stage === "pm_handover";
    /* Now on a card nobody is named on hands it to PM, who triages. Now on a card that
       already names Design or Dev does NOT: it is already theirs and already on their
       board, and overwriting the owner with PM was taking it off the very tab it belongs
       on. Future sends an unclaimed card back to the pile the same way. */
    const owned = (card?.teams.length ?? 0) > 0;
    if (inThePile && p === 1 && !owned) this.setNodeStage(n, defaultStage(n.kind), { team: "PM", review: null });
    else if (inThePile && p === 3 && !owned) this.setNodeStage(n, defaultStage(n.kind), { team: null, review: null });
    this.log("move", n.title, `to ${waveWord(p)}`, n.id);
    this.commit();
  }

  /** The card type tag: bug, feature or landing page. Set on either record. */
  setCardKind(id: string, kind: CardKind) {
    /* Intake has one column per kind, so a card re-tagged while it is still in the pile has
       to move with its tag. In flight it does not: the stage is where the work is and the
       kind is what the work is, which are different questions. */
    const atIntake = (st: Stage | null | undefined) => st === "bug" || st === "feature";
    const node = this.findEntry(id)?.node;
    if (!node) return;
    node.kind = kind;
    if (atIntake(node.stage)) node.stage = defaultStage(kind);
    if ("updatedAt" in node) (node as { updatedAt?: string }).updatedAt = new Date().toISOString();
    this.commit();
  }

  /** The QA labels on a card: which surface it lives in, and what kind of failure it is.
   *
   *  One writer for both because they are one decision — what this card is CALLED — and
   *  because neither touches where it sits. Placement is the stage and the team; see
   *  `lib/qa-labels.ts` for why the two are kept apart. */
  setQaLabel(id: string, field: "surface" | "subModule" | "errorType", value: string | null) {
    const n = this.findEntry(id)?.node as (Node & Record<string, unknown>) | undefined;
    if (!n) return;
    n[field] = value || null;
    /* A sub-module only means anything inside its own surface. Leaving it behind when the
       surface changes is how a card ends up labelled Order Module / Edit Drawer. */
    if (field === "surface") n.subModule = null;
    if ("updatedAt" in n) (n as { updatedAt?: string }).updatedAt = new Date().toISOString();
    this.commit();
  }

  /** The brief under the title. Written on the card itself rather than in a comment, because
   *  a description buried eight replies down is a description nobody finds. */
  setDesc(id: string, text: string) {
    const n = this.findEntry(id)?.node as (Node & Record<string, unknown>) | undefined;
    if (!n) return;
    const v = (text || "").trim();
    if ((n.desc || "") === v) return;
    n.desc = v || null;
    if ("updatedAt" in n) (n as { updatedAt?: string }).updatedAt = new Date().toISOString();
    this.commit();
  }

  /* ---- sprints. A week with a record attached; see lib/sprint.ts. ---------------------- */

  get sprints(): Sprint[] { return (this.data.sprints = this.data.sprints || []); }
  sprintFor(id: string): Sprint | undefined { return this.sprints.find((x) => x.id === id); }

  /** Open this week's sprint if it is not open, and record anything newly put on Now.
   *
   *  Driven by the board rather than by a button: a sprint you have to remember to start is
   *  a sprint that starts on Wednesday. Writing the commitment at the moment of opening, and
   *  each addition at the moment it arrives, is the whole mechanism — the week cannot then
   *  quietly agree with whatever it ended up being.
   *
   *  Safe to call on every render. The rule is in lib/sprint.ts and returns null when
   *  nothing changed, so only a real change writes. */
  syncSprint(id: string) {
    const was = this.sprintFor(id);
    /* `teams`, not `boardTeam`: that is the same notion of "a team has this" the team
       boards filter on, so the sprint and the boards cannot disagree about who holds what. */
    const next = syncSprint(was, id, this.boardCards().map((c) => {
      const h = cardPriority(c.node ?? c.feature);
      return {
        id: c.id, stage: c.stage, status: effStatus(c.node ?? (c.feature as unknown as Node)),
        owned: c.teams.length > 0, now: h === 1, parked: h === 3,
      };
    }));
    /* Nothing changed is the common case on a render, so it must not write. */
    if (!next) return;
    if (was) Object.assign(was, next);
    else {
      this.sprints.push(next);
      const n = next.committed.length;
      this.log("stage", `Sprint ${id}`, `opened with ${n} card${n === 1 ? "" : "s"}`);
    }
    this.commit();
  }

  /** Close a sprint and carry its unfinished work into the next one.
   *
   *  Rollover is the point. Without it Now only ever grows, because nothing makes anyone
   *  look at a card that has been sitting there for three weeks. Carrying is deliberate and
   *  counted, so the fourth week it comes up it is visibly the fourth. */
  closeSprint(id: string) {
    const sp = this.sprintFor(id);
    if (!sp || sp.closedAt) return;
    const live = new Map(this.boardCards().map((c) =>
      [c.id, { stage: c.stage, status: effStatus(c.node ?? (c.feature as unknown as Node)) }]));
    const members = this.sprintMembers(sp);
    const carry = members.filter((cid) => { const c = live.get(cid); return c ? !isFinished(c) : false; });
    sp.done = members.length - carry.length;
    sp.rolled = carry.length;
    sp.closedAt = new Date().toISOString();

    /* Three weeks on after a three-week sprint. Stepping a single week would overlap the
       sprint that just closed, and the cards it carried would land back inside it. */
    const next = shiftSprintId(id, weeksOf(sp), 1);
    const existing = this.sprintFor(next);
    if (existing) existing.committed = Array.from(new Set([...existing.committed, ...carry]));
    /* The next sprint inherits the length, so a team that has settled on a fortnight does
       not drop back to one week every time a sprint closes. */
    else this.sprints.push({ id: next, committed: carry, weeks: weeksOf(sp) });

    this.log("stage", `Sprint ${id}`, `closed: ${sp.done} done, ${carry.length} carried into ${next}`);
    this.commit();
  }

  /** Which cards this sprint is about. The rule is in lib/sprint.ts, where it can be
   *  asserted without a browser; this only supplies the live board to it. */
  /** How long the open sprint runs. Only while it is open: redrawing a closed sprint's
   *  window would change what it is on record as having committed to. */
  setSprintWeeks(id: string, weeks: SprintWeeks) {
    const sp = this.sprintFor(id);
    if (!sp || sp.closedAt || weeksOf(sp) === weeks) return;
    sp.weeks = weeks;
    this.log("stage", `Sprint ${id}`, `set to ${weeks} week${weeks === 1 ? "" : "s"}`);
    this.commit();
  }

  sprintMembers(sp: Sprint): string[] {
    return sprintMembers(sp, this.boardCards());
  }

  /** Take a card out of a sprint by hand.
   *
   *  Recorded rather than just filtered, because scope is recomputed from the board on
   *  every render: a card simply removed from the lists walks straight back in on the next
   *  tick. It stays out of this sprint only — the next one starts clean. */
  dropFromSprint(id: string, cardId: string) {
    const sp = this.sprintFor(id);
    if (!sp || sp.closedAt) return;
    sp.dropped = Array.from(new Set([...(sp.dropped ?? []), cardId]));
    const title = this.findEntry(cardId)?.node.title
      ?? this.features.find((x) => x.id === cardId)?.title ?? "Card";
    this.log("stage", title, `taken out of sprint ${id}`, cardId);
    this.commit();
  }

  /** Bugs carry which layer the fault is in; features do not. */
  setRequestIssueType(id: string, value: string) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    f.issueType = (value || "").trim() || null;
    f.updatedAt = new Date().toISOString();
    this.commit();
  }

  private remoteState() {
    return {
      roadmaps: this.data.roadmaps,
      activeId: this.data.activeId,
      roster: this.data.roster,
      activity: this.data.activity,
      adminUrl: this.data.adminUrl,
      uiuxUrl: this.data.uiuxUrl,
      features: this.data.features,
      pilots: this.data.pilots,
      sprints: this.data.sprints,
      seeded: this.data.seeded,
      pilotCategories: this.data.pilotCategories,
      colOptions: this.data.colOptions,
      colOrder: this.data.colOrder,
      colRemoved: this.data.colRemoved,
      colColors: this.data.colColors,
      customCols: this.data.customCols,
      pilotView: this.data.pilotView ?? null,
    };
  }
  private persist() {
    if (firebaseEnabled) {
      /* Firestore writes are async and debounced, so between an edit and the flush there is a
         window where the only record of it is in memory. Every nav link here is a plain <a>,
         which tears that window down: the edit was lost and the older server copy loaded back.
         So mirror to localStorage synchronously first. It costs nothing and it is what makes
         the outbox below able to recover the edit on the next load. */
      try { this.writeLocal(); localStorage.setItem(PENDING_KEY, new Date().toISOString()); } catch {}
      this.setSaveState("saving");
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => { this.flush(); }, 400);
      return;
    }
    try {
      this.writeLocal();
    } catch { /* handled by persistStrict for writes that can legitimately be too big */ }
  }
  /** Send the pending state to Firestore and clear the unflushed marker. */
  private flush() {
    if (!firebaseEnabled) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    saveRemote(this.remoteState(), this.base)
      .then(({ ok, state }) => {
        /* Only a save that actually landed clears the marker. Clearing it on a refused write
           threw away the one record that the edit had not reached the server. */
        if (ok) {
          try { localStorage.removeItem(PENDING_KEY); } catch {}
          /* Adopt what the server now holds. When somebody else wrote in between, that is
             their work with ours merged into it, so this is also how their change arrives
             without waiting for the listener. */
          if (state) { this.adoptRemote(state); this.setBase(state); this.writeLocal(); }
        }
        this.setSaveState(ok ? "saved" : "failed");
      })
      .catch(() => this.setSaveState("failed"));
  }
  /** Flush on the way out. `pagehide` is the one event that fires reliably for a normal
   *  navigation, a back/forward and a tab close; `visibilitychange` covers switching away on
   *  mobile, where pagehide can be skipped entirely. */
  private watchUnload() {
    if (typeof window === "undefined" || !firebaseEnabled) return;
    const out = () => { if (this.saveTimer) this.flush(); };
    window.addEventListener("pagehide", out);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") out(); });
  }
  private writeLocal() {
    {
      localStorage.setItem(ROADMAPS_KEY, JSON.stringify({
        activeId: this.data.activeId, roadmaps: this.data.roadmaps, activity: this.data.activity,
        adminUrl: this.data.adminUrl, uiuxUrl: this.data.uiuxUrl,
        features: this.data.features, pilots: this.data.pilots, seeded: this.data.seeded,
        sprints: this.data.sprints, pilotCategories: this.data.pilotCategories,
        colOptions: this.data.colOptions, colOrder: this.data.colOrder,
        colRemoved: this.data.colRemoved, colColors: this.data.colColors,
        customCols: this.data.customCols, pilotView: this.data.pilotView ?? null,
      }));
      localStorage.setItem(ROSTER_KEY, JSON.stringify(this.data.roster));
    }
  }
  /** Writes and tells you whether it worked. Everything that can legitimately overflow the
   *  quota (screenshots) goes through this so it can undo itself instead of failing quietly. */
  private persistStrict(): boolean {
    if (firebaseEnabled) { this.persist(); return true; }
    try { this.writeLocal(); return true; } catch { return false; }
  }
  private commit() {
    this.persist();
    this.notify();
  }

  /* ---- local snapshots ---- */
  /** Keeps the last few whole-state copies under their own key, so a reset, a bad import or
   *  a re-seed is recoverable. Silent by design: it must never interrupt an edit. */
  snapshot(reason: string) {
    if (typeof window === "undefined") return;
    try {
      const list = this.snapshots();
      const state = JSON.stringify(this.exportState());
      // Nothing changed since the last one: a second identical copy buys nothing.
      if (list[0] && list[0].state === state) return;
      list.unshift({ at: new Date().toISOString(), reason, state });
      localStorage.setItem(SNAP_KEY, JSON.stringify(list.slice(0, SNAP_MAX)));
    } catch { /* quota or private mode: a missing snapshot must not block the edit */ }
  }
  snapshots(): { at: string; reason: string; state: string }[] {
    try { return JSON.parse(localStorage.getItem(SNAP_KEY) || "[]"); } catch { return []; }
  }
  clearSnapshots() {
    try { localStorage.removeItem(SNAP_KEY); } catch {}
    this.notify();
  }
  restoreSnapshot(at: string): boolean {
    const hit = this.snapshots().find((x) => x.at === at);
    if (!hit) return false;
    this.snapshot("before restoring a snapshot");
    return this.importState(hit.state, true);
  }

  /* ---- backup ---- */
  exportState() {
    return {
      kind: "stackback-roadmap-backup", version: 1, at: new Date().toISOString(),
      activeId: this.data.activeId, roadmaps: this.data.roadmaps, roster: this.data.roster,
      activity: this.data.activity, features: this.data.features, pilots: this.data.pilots,
      seeded: this.data.seeded, adminUrl: this.data.adminUrl, uiuxUrl: this.data.uiuxUrl,
    };
  }
  /** Replaces everything. Validates first: a malformed file must fail loudly rather than
   *  half-apply and leave the board in a state nobody can explain. */
  importState(json: string, skipSnapshot = false): boolean {
    let p: Record<string, unknown>;
    try { p = JSON.parse(json); } catch { return false; }
    const roadmaps = p.roadmaps as Roadmap[] | undefined;
    if (!Array.isArray(roadmaps) || !roadmaps.length || !roadmaps[0] || !Array.isArray(roadmaps[0].tasks)) return false;
    if (!skipSnapshot) this.snapshot("before importing a backup");
    roadmaps.forEach((r) => (r.tasks = (r.tasks || []).map(stampIds)));
    this.data.roadmaps = roadmaps;
    this.data.activeId = (p.activeId as string) || roadmaps[0].id;
    if (p.roster && (p.roster as Roster).Engineering) this.data.roster = p.roster as Roster;
    this.data.activity = Array.isArray(p.activity) ? (p.activity as Activity[]) : [];
    this.data.features = Array.isArray(p.features) ? (p.features as Feature[]) : [];
    this.data.pilots = Array.isArray(p.pilots) ? (p.pilots as PilotStore[]) : [];
    this.data.seeded = (p.seeded as { features?: boolean; pilots?: boolean }) || {};
    if (p.adminUrl) this.data.adminUrl = p.adminUrl as string;
    if (p.uiuxUrl) this.data.uiuxUrl = p.uiuxUrl as string;
    this.resetUiScopes();
    this.rebuildHelpers();
    this.commit();
    return true;
  }
  /** Counts for the Settings readout, so "is my data here" is answerable without a console. */
  stateSummary() {
    const count = (ns: Node[]): number => ns.reduce((a, n) => a + 1 + count(n.children || []), 0);
    const done = (ns: Node[]): number => ns.reduce((a, n) => a + (n.status === "done" ? 1 : 0) + done(n.children || []), 0);
    const t = this.tasks;
    return { tasks: count(t), done: done(t), features: this.features.length, pilots: this.pilots.length };
  }
  dispose() {
    if (this.unsubRemote) { this.unsubRemote(); this.unsubRemote = null; }
  }

  /* ---- identity ---- */
  setMe(name: string) {
    this.me = (name || "").trim();
    try { localStorage.setItem(ME_KEY, this.me); } catch {}
    this.notify();
  }
  get who(): string {
    return this.me || "Someone";
  }

  /* ---- admin UI ---- */
  get adminUrl(): string {
    const v = this.data.adminUrl;
    // Browsers that saved the old localhost address would keep a dead link forever.
    if (!v || /localhost:4340/.test(v)) return DEFAULT_ADMIN_URL;
    return v;
  }
  setAdminUrl(url: string) {
    this.data.adminUrl = (url || "").trim() || DEFAULT_ADMIN_URL;
    this.commit();
  }
  get uiuxUrl(): string {
    return this.data.uiuxUrl || DEFAULT_UIUX_URL;
  }
  setUiuxUrl(url: string) {
    this.data.uiuxUrl = (url || "").trim() || DEFAULT_UIUX_URL;
    this.commit();
  }

  /* ---- activity ---- */
  private log(kind: ActivityKind, title: string, detail?: string, nodeId?: string) {
    const now = new Date().toISOString();
    // Editing a start and then an end is one act of scheduling, not two, and cycling a
    // status past the value you wanted is not two decisions either. Collapse a repeat of
    // the same kind, by the same person, on the same node inside a minute into one entry
    // carrying the latest detail, so the log reads like intent rather than keystrokes.
    const head = this.data.activity[0];
    if (
      head && head.kind === kind && head.who === this.who && head.nodeId === nodeId &&
      nodeId !== undefined && kind !== "comment" &&
      Date.parse(now) - Date.parse(head.at) < 60_000
    ) {
      head.at = now;
      head.title = title;
      if (detail === undefined) delete head.detail; else head.detail = detail;
      return;
    }
    /* Keys are omitted rather than set to undefined. Firestore refuses a document holding an
       undefined value and throws out of setDoc synchronously, which took the whole save with
       it: one logged add and nothing saved again for the rest of the session. */
    const entry: Activity = { id: uid("a_"), at: now, who: this.who, kind, title };
    if (detail !== undefined) entry.detail = detail;
    if (nodeId !== undefined) entry.nodeId = nodeId;
    this.data.activity.unshift(entry);
    if (this.data.activity.length > ACTIVITY_CAP) this.data.activity.length = ACTIVITY_CAP;
  }
  get activity(): Activity[] {
    return this.data.activity;
  }
  clearActivity() {
    this.data.activity = [];
    this.commit();
  }

  /* ---- getters ---- */
  activeRoadmap(): Roadmap {
    return this.data.roadmaps.find((r) => r.id === this.data.activeId) || this.data.roadmaps[0];
  }
  get tasks(): Node[] {
    return this.activeRoadmap().tasks;
  }
  /** Tasks after the active filter is applied (pruned to only relevant nodes). Read views use this. */
  get viewTasks(): Node[] {
    return this.ui.filter ? pruneTasks(this.tasks, this.ui.filter, this.helpers) : this.tasks;
  }

  /* ---- tree helpers ---- */
  private findEntry(id: string): Entry | null {
    let res: Entry | null = null;
    const walk = (nodes: Node[], parentId: string) => {
      nodes.forEach((n, i) => {
        if (n.id === id) res = { node: n, arr: nodes, index: i, parentId };
        walk(n.children || [], n.id);
      });
    };
    walk(this.tasks, "root");
    if (res) return res;
    /* A request is a card on the same board, so everything that edits a card has to reach
       one. It carries the same work fields, so it IS a Node for these purposes; what it is
       not is a member of the roadmap tree, which is why it comes back with its own array. */
    const fi = this.features.findIndex((f) => f.id === id);
    if (fi >= 0) {
      const f = this.features[fi] as unknown as Node;
      f.status = f.status || "planned";
      f.assignees = f.assignees || [];
      f.children = f.children || [];
      return { node: f, arr: this.features as unknown as Node[], index: fi, parentId: "root" };
    }
    // A subtask added under a request lives in that request's own children.
    for (const f of this.features) {
      /* `stageOf` reads the sheet's own status, and almost every request's sheet status is
         still "Not started" because nobody edits that column once the work is linked to a
         roadmap task. The app already resolves this: `featureStatus` takes the LINKED task's
         board status when there is one. Reading the raw column put 60 requests in Not started
         while the tasks delivering them were half built. */
      if (!f.children?.length) continue;
      walk(f.children as Node[], f.id);
      if (res) return res;
    }
    return null;
  }
  find(id: string): Node | null {
    const e = this.findEntry(id);
    return e ? e.node : null;
  }
  isDesc(ancestorId: string, id: string): boolean {
    const e = this.findEntry(ancestorId);
    if (!e) return false;
    let found = false;
    const rec = (n: Node) => (n.children || []).forEach((c) => { if (c.id === id) found = true; rec(c); });
    rec(e.node);
    return found;
  }
  private detach(id: string): Node | null {
    const e = this.findEntry(id);
    if (!e) return null;
    return e.arr.splice(e.index, 1)[0];
  }
  cardMoves(task: Node): { up: boolean; down: boolean } {
    const same = this.tasks.filter((t) => normPriority(t.priority) === normPriority(task.priority));
    const idx = same.findIndex((t) => t.id === task.id);
    return { up: idx > 0, down: idx >= 0 && idx < same.length - 1 };
  }

  /* ---- mutations ---- */
  reorder(id: string, dir: "up" | "down") {
    const e = this.findEntry(id);
    if (!e) return;
    if (e.parentId === "root") {
      const arr = this.tasks;
      const i = arr.indexOf(e.node);
      const p = normPriority(arr[i].priority);
      let j = -1;
      if (dir === "up") { for (let k = i - 1; k >= 0; k--) if (normPriority(arr[k].priority) === p) { j = k; break; } }
      else { for (let k = i + 1; k < arr.length; k++) if (normPriority(arr[k].priority) === p) { j = k; break; } }
      if (j < 0) return;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    } else {
      const a = e.arr; const i = e.index; const j = i + (dir === "up" ? -1 : 1);
      if (j < 0 || j >= a.length) return;
      [a[i], a[j]] = [a[j], a[i]];
    }
    this.commit();
  }
  moveNode(dragId: string, parent: string, beforeId: string, priority: number | null) {
    if (!dragId || dragId === parent) return;
    if (parent !== "root" && this.isDesc(dragId, parent)) return;
    const before = this.findEntry(dragId);
    const wasPriority = before ? normPriority(before.node.priority) : null;
    const node = this.detach(dragId);
    if (!node) return;
    let arr: Node[];
    if (parent === "root") { node.priority = priority; arr = this.tasks; }
    else {
      delete node.priority;
      const pe = this.findEntry(parent);
      if (!pe) { this.tasks.push(node); this.commit(); return; }
      pe.node.children = pe.node.children || [];
      arr = pe.node.children;
    }
    let idx = arr.length;
    if (beforeId) { const bi = arr.findIndex((x) => x.id === beforeId); if (bi >= 0) idx = bi; }
    arr.splice(idx, 0, node);
    /* Card-to-card moves used to go unlogged, so a subtask that reappeared under a different
       card looked like someone had deleted it and typed it again somewhere else. */
    const wasParent = before && before.parentId !== "root" ? before.parentId : null;
    const nowParent = parent === "root" ? null : parent;
    if (parent === "root") {
      if (wasParent) this.log("move", node.title, `out to ${waveWord(priority)}`, node.id);
      else if (priority !== null && wasPriority !== normPriority(priority)) this.log("move", node.title, `to ${waveWord(priority)}`, node.id);
    } else if (wasParent !== nowParent) {
      const pe = this.findEntry(parent);
      this.log("move", node.title, pe ? `under ${pe.node.title}` : "to another card", node.id);
    }
    this.commit();
  }

  /** Everywhere a node may be sent from the Move picker: the three horizons as top level,
   *  and every card that is not the node itself or one of its own descendants. Flat and
   *  labelled rather than a tree, because the picker is for the long move across a scrolling
   *  board, and the short one next door is already a drag. */
  moveTargets(id: string): {
    cards: { id: string; title: string; priority: number; current: boolean }[];
    currentParent: string | null;
    isTopLevel: boolean;
    currentPriority: number | null;
  } {
    const e = this.findEntry(id);
    const currentParent = e && e.parentId !== "root" ? e.parentId : null;
    const isTopLevel = !!e && e.parentId === "root";
    const cards = this.tasks
      .filter((t) => t.id !== id && !this.isDesc(id, t.id))
      .map((t) => ({ id: t.id, title: t.title, priority: normPriority(t.priority), current: t.id === currentParent }));
    return { cards, currentParent, isTopLevel, currentPriority: isTopLevel && e ? normPriority(e.node.priority) : null };
  }
  nestNode(dragId: string, targetId: string) {
    if (!dragId || dragId === targetId || this.isDesc(dragId, targetId)) return;
    const node = this.detach(dragId);
    if (!node) return;
    const te = this.findEntry(targetId);
    if (!te) { this.tasks.push(node); this.commit(); return; }
    delete node.priority;
    te.node.children = te.node.children || [];
    te.node.children.push(node);
    this.ui.boardOpen[targetId] = true;
    this.log("nest", node.title, `under ${te.node.title}`, node.id);
    this.commit();
  }

  /** Leaf status cycling: planned to in progress to done. */
  /** Freeze where a card sits before its status changes.
   *
   *  A card with no stage of its own derives one from its status, so ticking the checkbox
   *  teleported it: marking something done moved it out of its column into Approved, and
   *  unticking brought it back — which reads as the board hiding and revealing cards at
   *  random. The checkbox marks progress. Where a card SITS is the drag, the move menu and
   *  the horizon, and this writes the current answer down so the status cannot change it. */
  private pinStage(id: string) {
    const n = this.findEntry(id)?.node;
    if (!n || n.stage) return;
    const at = this.boardCards().find((c) => c.id === id)?.stage;
    if (at) n.stage = at;
  }

  cycleStatus(id: string) {
    this.pinStage(id);
    const e = this.findEntry(id);
    if (!e) return;
    const i = STATUS_CYCLE.indexOf(e.node.status);
    const next = STATUS_CYCLE[(i + 1) % 3];
    e.node.status = next;
    this.log("status", e.node.title, next, e.node.id);
    this.commit();
  }
  /** Done is a whole-subtree fact, so authoring it on a parent has to reach the children.
   *  Marking a parent done checks off everything under it; clearing it resets the subtree
   *  to planned. Combined with the roll-up in `effStatus`, the two directions now agree,
   *  which is what stops a card reading "done" while its checklist sits at 3 of 7. */
  private setDeep(n: Node, status: Status) {
    n.status = status;
    (n.children || []).forEach((c) => this.setDeep(c, status));
  }
  toggleDone(id: string) {
    this.pinStage(id);
    const e = this.findEntry(id);
    if (!e) return;
    const wasDone = effStatus(e.node) === "done";
    const target: Status = wasDone ? "planned" : "done";
    const c = subtreeCounts(e.node);
    this.setDeep(e.node, target);
    this.log(wasDone ? "undone" : "done", e.node.title,
      c.total ? `${c.total} subtask${c.total === 1 ? "" : "s"}` : undefined, e.node.id);
    this.commit();
  }
  del(id: string) {
    const e = this.findEntry(id);
    if (e) this.log("delete", e.node.title, undefined, undefined);
    this.detach(id);
    this.commit();
  }
  addChild(pid: string, title = "New subtask"): string | null {
    const pe = this.findEntry(pid);
    if (!pe) return null;
    pe.node.children = pe.node.children || [];
    const child: Node = stampIds({ id: "", title, status: "planned" as Status, assignees: [], children: [] });
    pe.node.children.push(child);
    this.ui.boardOpen[pid] = true;
    this.log("add", title, `under ${pe.node.title}`, child.id);
    this.commit();
    return child.id;
  }
  rename(id: string, title: string) {
    title = (title || "").trim();
    if (!title) return;
    const e = this.findEntry(id);
    if (!e || e.node.title === title) return;
    const was = e.node.title;
    e.node.title = title;
    /* On a shared board a silent rename is indistinguishable from someone else's card
       going missing, so the old title goes in the log where it can be traced. */
    this.log("rename", title, `was "${was}"`, id);
    this.commit();
  }
  toggleAssignee(nodeId: string, name: string, isTeam: boolean) {
    const e = this.findEntry(nodeId);
    if (!e) return;
    const a = (e.node.assignees = e.node.assignees || []);
    const idx = a.findIndex((x) => x.name === name && !!x.isTeam === !!isTeam);
    if (idx >= 0) a.splice(idx, 1);
    else a.push(isTeam ? { name, isTeam: true } : { name });
    this.log("assign", e.node.title, `${idx >= 0 ? "removed" : "added"} ${name}`, e.node.id);
    this.commit();
  }

  /* ---- dates ---- */
  setDates(id: string, input: { start?: string | null; end?: string | null; tat?: number | null }, edited: "start" | "end" | "tat") {
    const e = this.findEntry(id);
    if (!e) return;
    const r = reconcile(input, edited);
    e.node.start = r.start;
    e.node.end = r.end;
    e.node.tat = r.tat;
    this.log("dates", e.node.title,
      r.start && r.end ? `${r.start} to ${r.end}` : r.start || r.end || "cleared", e.node.id);
    this.commit();
  }
  clearDates(id: string) {
    const e = this.findEntry(id);
    if (!e) return;
    e.node.start = null; e.node.end = null; e.node.tat = null;
    this.log("dates", e.node.title, "cleared", e.node.id);
    this.commit();
  }

  /* ---- comments ---- */
  addComment(nodeId: string, body: string): boolean {
    body = (body || "").trim();
    if (!body) return false;
    const e = this.findEntry(nodeId);
    if (!e) return false;
    const c: Comment = { id: uid("c_"), who: this.who, body, at: new Date().toISOString() };
    e.node.comments = e.node.comments || [];
    e.node.comments.push(c);
    this.ui.commentsOpen[nodeId] = true;
    this.log("comment", e.node.title, body.slice(0, 80), e.node.id);
    this.commit();
    return true;
  }
  delComment(nodeId: string, commentId: string) {
    const e = this.findEntry(nodeId);
    if (!e || !e.node.comments) return;
    e.node.comments = e.node.comments.filter((c) => c.id !== commentId);
    this.commit();
  }
  commentCount(n: Node): number {
    let total = (n.comments || []).length;
    (n.children || []).forEach((c) => { total += this.commentCount(c); });
    return total;
  }


  /* ---- features ---- */
  get features(): Feature[] {
    return this.data.features || [];
  }
  featuresIn(band: FeatureBand): Feature[] {
    return this.features.filter((f) => f.band === band);
  }
  /** The roadmap task delivering a feature, repairing a stale id in passing. */
  featureTask(f: Feature): Node | null {
    if (f.taskId) {
      const byId = this.find(f.taskId);
      if (byId) return byId;
    }
    if (f.taskTitle) {
      const byTitle = this.findByTitle(f.taskTitle);
      if (byTitle) { f.taskId = byTitle.id; return byTitle; }
    }
    return null;
  }
  /** Board status when linked, otherwise null. This is the sync: a linked feature reports
   *  where the work actually is, not what the sheet last said. */
  featureBoardStatus(f: Feature): string | null {
    const t = this.featureTask(f);
    return t ? boardStatusOf(t) : null;
  }
  featureStatus(f: Feature): string {
    /* A feature the sheet records as Done stays Done. Most features map to a milestone
       broader than themselves (Flash sale sits under the widgets milestone), so taking the
       milestone's rolled-up status would un-ship things that actually shipped. The board
       is the authority for work in flight, not for work already delivered. */
    if ((f.sheetStatus || "").toLowerCase() === "done") return "Done";
    return this.featureBoardStatus(f) || f.sheetStatus || "Not started";
  }
  featureDrifted(f: Feature): boolean {
    if ((f.sheetStatus || "").toLowerCase() === "done") return false;
    return isDrifted(f, this.featureBoardStatus(f));
  }
  /** Merchant requests logged from the Pilots module. Same records as the Features
   *  module's merchant block, so CS and PM read one list rather than two. */
  get requests(): Feature[] {
    return this.features.filter((f) => f.band === "merchant");
  }
  addRequest(storeId: string, title: string, kind: "feature" | "bug", urgency: string): string | null {
    title = (title || "").trim();
    if (!title) return null;
    const store = this.pilots.find((p) => p.id === storeId);
    const f: Feature = {
      id: uid("f_"), ref: this.nextFeatureRef("merchant"), band: "merchant", title,
      priority: null, sheetStatus: "Not started", requestedBy: store ? store.name : this.me || null,
      effort: null, urgency: urgency || null, importance: null, team: null,
      objective: null, nextSteps: null, blockers: null,
      taskId: null, taskTitle: null,
      storeId: store ? store.id : null, storeName: store ? store.name : null,
      kind, updatedAt: new Date().toISOString(),
    };
    this.data.features.push(f);
    this.log("add", title, store ? `${kind} from ${store.name}` : kind, undefined);
    this.commit();
    return f.id;
  }
  /** A merchant ask we have decided to build becomes planned work: it leaves the merchant
   *  block for Upcoming, keeping the store attached so you can still see who asked and tell
   *  them when it ships. It stays reachable in Requests behind the "moved to features"
   *  toggle rather than vanishing on whoever logged it. */
  moveRequestToFeatures(id: string): boolean {
    const f = this.features.find((x) => x.id === id);
    if (!f || f.band !== "merchant") return false;
    f.band = "upcoming";
    f.updatedAt = new Date().toISOString();
    this.log("status", f.title, `moved to features${f.storeName ? ` (asked for by ${f.storeName})` : ""}`, undefined);
    this.commit();
    return true;
  }
  /** Requests that were promoted: no longer merchant-band, but still carrying their store. */
  get promotedRequests(): Feature[] {
    return this.features.filter((f) => f.band !== "merchant" && !!f.storeId);
  }
  setRequestStore(id: string, storeId: string | null) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    const store = storeId ? this.pilots.find((p) => p.id === storeId) : null;
    f.storeId = store ? store.id : null;
    f.storeName = store ? store.name : null;
    if (store) f.requestedBy = store.name;
    f.updatedAt = new Date().toISOString();
    this.commit();
  }
  /** One pass over a selection, one write, one activity row. Doing it per row would fire a
   *  save and a log line each time, which is both slower and unreadable in the log. */
  bulkRequests(ids: string[], patch: { kind?: "feature" | "bug"; status?: string; urgency?: string; issueType?: string }): number {
    const set = new Set(ids);
    let n = 0;
    this.features.forEach((f) => {
      if (!set.has(f.id)) return;
      if (patch.kind) f.kind = patch.kind;
      if (patch.status) f.sheetStatus = patch.status;
      if (patch.urgency !== undefined) f.urgency = patch.urgency || null;
      if (patch.issueType !== undefined) f.issueType = patch.issueType || null;
      f.updatedAt = new Date().toISOString();
      n++;
    });
    if (!n) return 0;
    const what = Object.entries(patch).map(([k, v]) => `${k} ${v || "cleared"}`).join(", ");
    this.log("status", `${n} request(s)`, what);
    this.commit();
    return n;
  }
  /** Deletes a selection. Confirmed by the caller, since there is no undo. */
  bulkDeleteRequests(ids: string[]): number {
    const set = new Set(ids);
    const before = this.data.features.length;
    this.data.features = this.data.features.filter((f) => !set.has(f.id));
    const n = before - this.data.features.length;
    if (n) { this.log("delete", `${n} request(s)`, "deleted together"); this.commit(); }
    return n;
  }
  setRequestKind(id: string, kind: "feature" | "bug") {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    f.kind = kind;
    f.updatedAt = new Date().toISOString();
    this.commit();
  }
  /** The Requests tab owns a plain three-value status. It answers "have we picked this up",
   *  which is a different question from how far the delivery has got on the board, and the
   *  board answer still shows beside it. */
  setRequestStatus(id: string, status: string) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    f.sheetStatus = status || null;
    f.updatedAt = new Date().toISOString();
    this.log("status", f.title, status || "cleared", undefined);
    this.commit();
  }
  setRequestUrgency(id: string, urgency: string) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    f.urgency = urgency || null;
    f.updatedAt = new Date().toISOString();
    this.commit();
  }
  /** Attach seeded merchant rows to a store record. The sheet's "requested by" column mixes
   *  store names, abbreviations and internal people, so match on the store name first, then
   *  known abbreviations, then a containment check. Anything left is an internal request and
   *  correctly stays unattached rather than being guessed at. */
  linkRequestStoresOnce() {
    const ALIAS: Record<string, string> = { tbw: "The Basics Woman", arusha: "Arusha Foods", milld: "MillD" };
    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    let n = 0;
    this.requests.forEach((f) => {
      if (f.storeId) return;
      const raw = (f.storeName || f.requestedBy || "").trim();
      if (!raw) return;
      const key = norm(raw);
      let hit = this.pilots.find((p) => norm(p.name) === key);
      if (!hit && ALIAS[key]) hit = this.pilots.find((p) => p.name === ALIAS[key]);
      if (!hit && key.length > 3) {
        hit = this.pilots.find((p) => norm(p.name).startsWith(key) || key.startsWith(norm(p.name)));
      }
      if (hit) { f.storeId = hit.id; f.storeName = hit.name; n++; }
    });
    if (n) this.persist();
    return n;
  }

  /* ---- screenshots ---- */
  shotBytesUsed(): number {
    const sum = (list: { shots?: Shot[] }[]) =>
      list.reduce((a, f) => a + (f.shots || []).reduce((b, s2) => b + (s2.bytes || 0), 0), 0);
    // Roadmap cards carry attachments too, so leaving them out of the budget would let the
    // browser's storage fill while the counter said there was room.
    return sum(this.features) + sum(this.activeRoadmap().tasks || []);
  }
  /** Adds a screenshot, or explains exactly why it could not. Rolls the image back out of
   *  state if the write is refused, so a rejected upload never costs the surrounding edits. */
  /** Handover files and screenshots hang off a board card, and a board card is a roadmap
   *  task as often as it is a request. Same limits, same budget, same uploader: the only
   *  difference is which record holds the array. */
  private shotHolder(id: string): { shots?: Shot[]; title: string; touch: () => void } | null {
    const f = this.features.find((x) => x.id === id);
    if (f) return { get shots() { return f.shots; }, set shots(v) { f.shots = v; }, title: f.title, touch: () => { f.updatedAt = new Date().toISOString(); } } as never;
    const n = this.findEntry(id)?.node;
    if (n) return { get shots() { return n.shots; }, set shots(v) { n.shots = v; }, title: n.title, touch: () => {} } as never;
    return null;
  }

  addShot(featureId: string, name: string, src: string, bytes: number): { ok: boolean; error?: string } {
    const f = this.shotHolder(featureId);
    if (!f) return { ok: false, error: "That card no longer exists." };
    f.shots = f.shots || [];
    if (f.shots.length >= SHOT_MAX_PER_REQUEST) {
      return { ok: false, error: `Up to ${SHOT_MAX_PER_REQUEST} files per card.` };
    }
    const projected = this.shotBytesUsed() + bytes;
    if (projected > SHOT_TOTAL_BUDGET) {
      return { ok: false, error: `That would take screenshots to ${fmtBytes(projected)}, past the ${fmtBytes(SHOT_TOTAL_BUDGET)} budget for this browser. Delete a few first, or wait for the shared backend.` };
    }
    const shot: Shot = { id: uid("s_"), name: name.slice(0, 80), src, at: new Date().toISOString(), bytes };
    f.shots.push(shot);
    if (!this.persistStrict()) {
      f.shots = f.shots.filter((x) => x.id !== shot.id);
      this.persist();
      return { ok: false, error: "This browser's storage is full, so the screenshot was not saved. Nothing else was lost. Download a backup and clear some screenshots." };
    }
    f.touch();
    this.log("comment", f.title, `attachment: ${shot.name}`, undefined);
    this.notify();
    return { ok: true };
  }
  /** A hosted image, pasted as a URL. Costs nothing against the storage budget, which is
   *  why it is the better default once a team has somewhere to put images. */
  addShotLink(featureId: string, url: string): { ok: boolean; error?: string } {
    const f = this.shotHolder(featureId);
    if (!f) return { ok: false, error: "That card no longer exists." };
    const clean = (url || "").trim();
    if (!/^https?:\/\//i.test(clean)) return { ok: false, error: "Paste a full link starting with http:// or https://" };
    f.shots = f.shots || [];
    if (f.shots.length >= SHOT_MAX_PER_REQUEST) {
      return { ok: false, error: `Up to ${SHOT_MAX_PER_REQUEST} files per card.` };
    }
    let name = clean;
    try { name = decodeURIComponent(new URL(clean).pathname.split("/").pop() || clean); } catch {}
    f.shots.push({ id: uid("s_"), name: name.slice(0, 80), src: clean, at: new Date().toISOString(), bytes: 0 });
    f.touch();
    this.log("comment", f.title, `link: ${name}`, undefined);
    this.commit();
    return { ok: true };
  }
  delShot(featureId: string, shotId: string) {
    const f = this.shotHolder(featureId);
    if (!f || !f.shots) return;
    f.shots = f.shots.filter((x) => x.id !== shotId);
    f.touch();
    this.commit();
  }

  addFeature(title: string, band: FeatureBand, ref = ""): string | null {
    title = (title || "").trim();
    if (!title) return null;
    const f: Feature = {
      id: uid("f_"), ref: ref.trim() || this.nextFeatureRef(band), band, title,
      priority: null, sheetStatus: "Not started", requestedBy: this.me || null,
      effort: null, urgency: null, importance: null, team: null,
      objective: null, nextSteps: null, blockers: null,
      taskId: null, taskTitle: null, updatedAt: new Date().toISOString(),
    };
    const hit = matchTask(f, this.tasks);
    if (hit) { f.taskId = hit.id; f.taskTitle = hit.title; }
    this.data.features.push(f);
    this.log("add", title, "feature", undefined);
    this.commit();
    return f.id;
  }
  setFeatureField(id: string, field: "title" | "ref" | "priority" | "sheetStatus" | "requestedBy" | "effort" | "objective" | "nextSteps" | "blockers", value: string) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    const v = (value || "").trim();
    if (field === "title") { if (!v) return; f.title = v; }
    else (f as unknown as Record<string, string | null>)[field] = v || null;
    f.updatedAt = new Date().toISOString();
    this.commit();
  }
  linkFeature(id: string, taskId: string | null) {
    const f = this.features.find((x) => x.id === id);
    if (!f) return;
    const t = taskId ? this.find(taskId) : null;
    f.taskId = t ? t.id : null;
    f.taskTitle = t ? t.title : null;
    f.updatedAt = new Date().toISOString();
    this.log("status", f.title, t ? `linked to ${t.title}` : "unlinked", t ? t.id : undefined);
    this.commit();
  }
  delFeature(id: string) {
    const f = this.features.find((x) => x.id === id);
    if (f) this.log("delete", f.title, "feature", undefined);
    this.data.features = this.features.filter((x) => x.id !== id);
    this.commit();
  }
  /** Promote a feature straight onto the roadmap: creates the milestone in the chosen
   *  horizon, carries the feature's objective across as its first subtask when there is
   *  one, and links the two so the feature's status starts following the board. */
  moveFeatureToBoard(id: string, priority: number): boolean {
    const f = this.features.find((x) => x.id === id);
    if (!f || this.featureTask(f)) return false;
    const kids = f.objective ? [stampIds({ id: "", title: f.objective.slice(0, 160), status: "planned" as Status, assignees: [], children: [] })] : [];
    const task: Node = stampIds({
      id: "", title: f.title, status: "planned", assignees: [], children: kids, priority,
    });
    if (f.band === "merchant") task.note = `Asked for by ${f.storeName || f.requestedBy || "a merchant"}`;
    this.tasks.push(task);
    f.taskId = task.id;
    f.taskTitle = task.title;
    f.updatedAt = new Date().toISOString();
    this.log("add", task.title, `moved to ${waveWord(priority)} from features`, task.id);
    this.commit();
    return true;
  }
  relinkAllFeatures(): number {
    const n = autoLink(this.features, this.tasks);
    if (n) this.commit();
    return n;
  }
  findByTitle(title: string): Node | null {
    let hit: Node | null = null;
    const walk = (ns: Node[]) => ns.forEach((n) => { if (!hit && n.title === title) hit = n; walk(n.children || []); });
    walk(this.tasks);
    return hit;
  }

  /* ---- pilots ---- */
  get pilots(): PilotStore[] {
    return this.data.pilots || [];
  }
  setPilotField(id: string, field: keyof PilotStore | string, value: string) {
    const p = this.pilots.find((x) => x.id === id);
    if (!p) return;
    if (String(field).startsWith("c_")) {
      const bag = (p.custom = p.custom || {});
      bag[String(field)] = (value || "").trim() || null;
      this.commit();
      return;
    }
    const numeric = ["totalSubs", "activeSubs", "oneTimeBundles", "prepaidSubs", "openBugs"];
    const v = (value || "").trim();
    if (numeric.includes(field as string)) {
      (p as unknown as Record<string, number | null>)[field as string] = v ? Number(v) : null;
    } else {
      (p as unknown as Record<string, string | null>)[field as string] = v || null;
    }
    this.commit();
  }
  addPilot(name: string): string | null {
    name = (name || "").trim();
    if (!name) return null;
    const n = this.pilots.reduce((a, p) => Math.max(a, p.n), 0) + 1;
    this.data.pilots.push({ id: uid("p_"), n, name });
    this.log("add", name, "pilot store", undefined);
    this.commit();
    return name;
  }
  delPilot(id: string) {
    const p = this.pilots.find((x) => x.id === id);
    if (p) this.log("delete", p.name, "pilot store", undefined);
    this.data.pilots = this.pilots.filter((x) => x.id !== id);
    this.commit();
  }

  addPersonToTeam(team: string, name: string): boolean {
    name = (name || "").trim();
    if (!name) return false;
    if (!this.data.roster[team]) this.data.roster[team] = [];
    if (this.data.roster[team].indexOf(name) < 0) this.data.roster[team].push(name);
    this.rebuildHelpers();
    this.commit();
    return true;
  }
  /** `labels` carries everything the card drawer can hold, so a card created from the Add
   *  form arrives complete instead of needing to be opened and filled in afterwards. All
   *  optional: the form supplies what was set and omits the rest. */
  addTask(
    title: string, priority: number | null, eta: string | null, subs: string[], assignees: Assignee[],
    labels?: { desc?: string | null; kind?: CardKind; surface?: string | null; subModule?: string | null; errorType?: string | null },
  ) {
    const task: Node = stampIds({
      id: "", title, status: "planned", assignees: assignees.slice(),
      children: subs.map((s) => stampIds({ id: "", title: s, status: "planned", assignees: [], children: [] })),
      priority,
    });
    if (eta) { task.end = eta; task.eta = eta; }
    task.boardOrder = this.topOfBoard();
    task.createdAt = new Date().toISOString();
    if (labels) {
      if (labels.desc) task.desc = labels.desc;
      if (labels.kind) task.kind = labels.kind;
      if (labels.surface) task.surface = labels.surface;
      /* Only with a surface to belong to: a sub-module on its own names nothing. */
      if (labels.surface && labels.subModule) task.subModule = labels.subModule;
      if (labels.errorType) task.errorType = labels.errorType;
    }
    this.tasks.push(task);
    this.log("add", title, waveWord(priority), task.id);

    /* A card added with a team on it is handed to that team, not left in PM's intake.
       Otherwise "assign it to Design" produced a card sitting in Features and bugs, which
       is the one board Design does not look at — the assignment said one thing and the
       board showed another. Routed through the same rule the move menu uses, so there is
       one answer to "where does a card go when a team takes it". PM is the exception: PM
       triages from intake, which is where it already is. */
    const team = [...assignees].map((a) => (a.isTeam
      ? (a.name === "Dev" ? "Engineering" : a.name)
      : this.helpers.assigneeTeam(a))).find((t) => t && t !== "PM") as BoardTeam | undefined;
    if (team) {
      const route = MOVE_TO.find((m) => m.value === team);
      if (route) this.setStage(task.id, route.stage, { team, review: null });
    }
    this.commit();
    return task.id;
  }

  /* ---- ui ---- */
  toggleBoardOpen(id: string) { this.ui.boardOpen[id] = !(this.ui.boardOpen[id] === true); this.notify(); }
  isBoardOpen(id: string) { return this.ui.boardOpen[id] === true; }
  setAllBoardOpen(open: boolean) {
    if (!open) { this.ui.boardOpen = {}; this.notify(); return; }
    const map: Record<string, boolean> = {};
    const walk = (nodes: Node[]) => nodes.forEach((n) => {
      if ((n.children || []).length) { map[n.id] = true; walk(n.children); }
    });
    walk(this.tasks);
    this.ui.boardOpen = map;
    this.notify();
  }
  anyBoardOpen(): boolean { return Object.values(this.ui.boardOpen).some(Boolean); }
  toggleComments(id: string) { this.ui.commentsOpen[id] = !this.ui.commentsOpen[id]; this.notify(); }
  toggleSimpleOpen(id: string) { this.ui.simpleOpen[id] = !this.ui.simpleOpen[id]; this.notify(); }
  setActivityOpen(v: boolean) { this.ui.activityOpen = v; this.notify(); }
  setView(v: ViewId) { this.ui.view = v; this.ui.sort = null; this.notify(); }
  setTlMode(m: TimelineMode) { this.ui.tlMode = m; this.notify(); }
  setSimpleMode(m: SimpleMode) { this.ui.simpleMode = m; this.notify(); }
  setTeamGran(g: TeamGran) { this.ui.teamGran = g; this.notify(); }
  setFilter(f: Filter) { this.ui.filter = f; this.notify(); }
  setSort(key: string) {
    if (this.ui.sort && this.ui.sort.key === key) this.ui.sort.dir = this.ui.sort.dir === "asc" ? "desc" : "asc";
    else this.ui.sort = { key, dir: "asc" };
    this.notify();
  }

  /* ---- shareable view state ----
   *  The view and the active filter live in the URL so a filtered board can be sent to
   *  someone and open the same way for them. Nothing else is encoded: everything else is
   *  either shared data or a personal preference. */
  applyUrl(qs: string) {
    const p = new URLSearchParams(qs);
    const v = p.get("view");
    if (["timeline","simple","teams","board","features","pilots"].includes(v || "")) this.ui.view = v as ViewId;
    const tl = p.get("tl");
    if (tl === "wave" || tl === "swim" || tl === "gantt") this.ui.tlMode = tl;
    const team = p.get("team");
    const person = p.get("person");
    if (team) this.ui.filter = { type: "team", name: team };
    else if (person) this.ui.filter = { type: "person", name: person };
    this.notify();
  }
  toQuery(): string {
    const p = new URLSearchParams();
    if (this.ui.view !== "timeline") p.set("view", this.ui.view);
    if (this.ui.view === "timeline" && this.ui.tlMode !== "swim") p.set("tl", this.ui.tlMode);
    if (this.ui.filter) p.set(this.ui.filter.type, this.ui.filter.name);
    const s = p.toString();
    return s ? "?" + s : "";
  }

  /* ---- theme ---- */
  applyTheme() {
    if (typeof document === "undefined") return;
    const el = document.documentElement;
    if (this.ui.theme === "auto") el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", this.ui.theme);
    if (this.ui.palette && this.ui.palette !== "lime") el.setAttribute("data-palette", this.ui.palette);
    else el.removeAttribute("data-palette");
    /* One multiplier on the root, which every size in the app is expressed against. */
    el.style.setProperty("--text-scale", String(this.ui.textScale || 1));
    try {
      localStorage.setItem(THEME_KEY, this.ui.theme);
      localStorage.setItem(PALETTE_KEY, this.ui.palette);
      localStorage.setItem(TEXT_KEY, String(this.ui.textScale || 1));
    } catch {}
  }
  setTextScale(v: number) {
    this.ui.textScale = Math.min(1.3, Math.max(0.9, Number(v) || 1));
    this.applyTheme();
    this.notify();
  }
  setPalette(id: string) {
    this.ui.palette = id || "lime";
    this.applyTheme();
    this.notify();
  }
  cycleTheme() {
    this.ui.theme = this.ui.theme === "auto" ? "light" : this.ui.theme === "light" ? "dark" : "auto";
    this.applyTheme();
    this.notify();
  }

  /* ---- roadmaps ---- */
  private resetUiScopes() {
    this.ui.filter = null;
    this.ui.boardOpen = {};
    this.ui.simpleOpen = {};
    this.ui.commentsOpen = {};
  }
  switchRoadmap(id: string) {
    if (!this.data.roadmaps.some((r) => r.id === id)) return;
    this.data.activeId = id;
    this.resetUiScopes();
    this.commit();
  }
  addRoadmap(name: string): string | null {
    name = (name || "").trim();
    if (!name) return null;
    const id = newRoadmapId();
    this.data.roadmaps.push({ id, name, tasks: [] });
    this.log("roadmap", name, "created");
    this.switchRoadmap(id);
    return id;
  }
  renameRoadmap(id: string, name: string) {
    name = (name || "").trim();
    if (!name) return;
    const r = this.data.roadmaps.find((x) => x.id === id);
    if (r) { r.name = name; this.commit(); }
  }
  deleteRoadmap(id: string) {
    if (this.data.roadmaps.length <= 1) return;
    this.snapshot("before deleting a roadmap");
    const r = this.data.roadmaps.find((x) => x.id === id);
    if (r) this.log("roadmap", r.name, "deleted");
    this.data.roadmaps = this.data.roadmaps.filter((x) => x.id !== id);
    if (this.data.activeId === id) this.data.activeId = this.data.roadmaps[0].id;
    this.commit();
  }
  resetActive() {
    this.snapshot("before resetting the roadmap");
    const r = this.activeRoadmap();
    if (r.id === SHEET_ROADMAP_ID) { r.tasks = seed().map(stampIds); r.seedVersion = SEED_VERSION; }
    else r.tasks = [];
    this.resetUiScopes();
    this.log("roadmap", r.name, "reset");
    this.commit();
  }
}

export const store = new Store();
export { CLIENT_ID };

export function useStore(): Store {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return store;
}
