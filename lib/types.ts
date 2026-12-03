export type Status = "planned" | "progress" | "done";

export interface Assignee {
  name: string;
  isTeam?: boolean;
}

export interface Comment {
  id: string;
  /** Display name of whoever wrote it, from the local "who am I" setting. */
  who: string;
  body: string;
  /** ISO timestamp. */
  at: string;
}

export interface Node {
  id: string;
  title: string;
  /** When the card was made, ISO. Absent on everything that predates this field, which
   *  sorts as oldest rather than as unknown — a card with no birthday is one of the
   *  original ones. */
  createdAt?: string | null;
  /** What the card is actually about, under the title. A title is a handle you scan a
   *  column by; it cannot also be the brief. Plain text, because a card nobody can read in
   *  a WhatsApp paste is a card nobody reads. */
  desc?: string | null;
  status: Status;
  assignees: Assignee[];
  children: Node[];
  /** only meaningful on top-level milestone nodes */
  priority?: number | null;
  eta?: string | null;
  note?: string;
  /** Owning discipline as declared in the roadmap sheet's Team column. When set it wins
   *  over guessing the team from who is assigned (the sheet is the source of truth). */
  team?: string | null;
  /** Roadmap sheet: Handover Timeline column. */
  handover?: string | null;
  /* ---- the work board. A roadmap task is a card on it too, not only a bug or a request. */
  /** Where it sits. Absent means derived from the status and team it already had, so the
   *  board was right on the first load without anything being backfilled. */
  stage?: import("./board").Stage | null;
  /** Who it was handed to, one team at a time. Falls back to the sheet's Team column. */
  boardTeam?: import("./board").BoardTeam | null;
  /** Design QA or PM, for dev work going out for review. */
  reviewWith?: import("./board").ReviewWith | null;
  /** What kind of card it is, for the tag. Roadmap work is a feature unless said otherwise. */
  kind?: import("./board").CardKind;
  /** Handover files and screenshots. Same shape and same uploader as a request's. */
  shots?: Shot[];
  /** Rank within its board column. The position IS the priority, so it has to be stored:
   *  array order is shared with the roadmap tree and cannot be reordered per column. */
  boardOrder?: number | null;

  /** The QA labels. See the Feature fields of the same names, and `lib/qa-labels.ts`. */
  surface?: string | null;
  subModule?: string | null;
  errorType?: string | null;
  /** Roadmap sheet: Deadline column. */
  deadline?: string | null;
  /** Scheduled window, ISO `yyyy-mm-dd`. Settable on a milestone or any subtask.
   *  A node with no window of its own inherits an implied one from its subtree:
   *  see `effRange` in lib/dates.ts. */
  start?: string | null;
  end?: string | null;
  /** Turnaround in calendar days, inclusive of both endpoints. Kept in step with
   *  start/end whenever two of the three are known. */
  tat?: number | null;
  comments?: Comment[];
}

export interface Roadmap {
  id: string;
  name: string;
  tasks: Node[];
  /** Only on the sheet-derived "stackback" roadmap: which SEED_VERSION these tasks came from.
   *  A stored value behind the current one is re-seeded on load so a saved browser (or the
   *  shared Firestore copy) never pins the team to a superseded copy of the roadmap sheet. */
  seedVersion?: number;
}

export type ActivityKind =
  | "status" | "done" | "undone" | "move" | "nest" | "add" | "delete"
  | "dates" | "assign" | "comment" | "roadmap" | "rename" | "stage";

export interface Activity {
  id: string;
  /** ISO timestamp. */
  at: string;
  who: string;
  kind: ActivityKind;
  /** Title of the node it happened to, captured at the time, so the entry still reads
   *  correctly after that node is renamed or deleted. */
  title: string;
  nodeId?: string;
  detail?: string;
}

/** A row from the pilot sheet's Priority Features tab. `sheetStatus` is what the sheet
 *  says; once a feature is linked to a roadmap task the board becomes the authority and
 *  the two are shown side by side so drift between them is visible rather than silent. */
export type FeatureBand = "upcoming" | "merchant" | "partner";

export interface Shot {
  id: string;
  name: string;
  /** Downscaled JPEG data URL. */
  src: string;
  at: string;
  bytes: number;
}

export interface Feature {
  id: string;
  /** When the card was made, ISO. Absent on everything that predates this field, which
   *  sorts as oldest rather than as unknown — a card with no birthday is one of the
   *  original ones. */
  createdAt?: string | null;
  /** Sheet id, INT-01 / MR-04 / PT-02. Blank for the unnumbered rows and for new ones. */
  ref: string;
  band: FeatureBand;
  title: string;
  /** What the card is actually about, under the title. A title is a handle you scan a
   *  column by; it cannot also be the brief. Plain text, because a card nobody can read in
   *  a WhatsApp paste is a card nobody reads. */
  desc?: string | null;
  priority?: string | null;
  sheetStatus?: string | null;
  requestedBy?: string | null;
  effort?: string | null;
  urgency?: string | null;
  importance?: string | null;
  team?: string | null;
  objective?: string | null;
  nextSteps?: string | null;
  blockers?: string | null;
  /** Roadmap task delivering this feature. Resolved by id, falling back to title. */
  taskId?: string | null;
  taskTitle?: string | null;
  /** Which pilot store asked for it. Set when CS logs it from the Pilots module, so a
   *  request carries its origin rather than a name in a free-text "requested by" cell. */
  storeId?: string | null;
  storeName?: string | null;
  /** Bugs only: which layer the fault sits in. Blank on features. */
  issueType?: string | null;
  /** A merchant raises both. Bugs are the gap the pilot sheet never covered: it counts
   *  open bugs per store but never says what they are. */
  kind?: import("./board").CardKind;
  /** Where this sits on the work board. One field, read by all three lenses, so two columns
   *  that are "in sync" are the same stage rather than two that have to be kept level.
   *  Absent on anything that predates the board; see DEFAULT_STAGE. */
  stage?: import("./board").Stage | null;
  /** Who PM handed it to. One team at a time, asked at handover rather than inferred from
   *  who is assigned, which is how a card reaches two teams' columns at once. */
  boardTeam?: import("./board").BoardTeam | null;
  /** Who reviews the dev work: design QA or PM. Asked when it leaves dev. */
  reviewWith?: import("./board").ReviewWith | null;
  /** Rank within its board column. See the Node field of the same name. */
  boardOrder?: number | null;

  /* ---- the QA labels ----
     What a card is CALLED, never where it sits: placement is the stage and the team.
     Folding them into `kind` would move cards, because the backlog's four piles sort on
     it. See `lib/qa-labels.ts`. */
  /** Which module or surface the issue lives in. */
  surface?: string | null;
  /** Which sub-module inside that surface, where the surface has more than one. Optional:
   *  the surface alone is a usable label, and a required second level is one nobody fills. */
  subModule?: string | null;
  /** What kind of failure it is. */
  errorType?: string | null;
  /** Now, Next or Future on the board. Its own field because a request's `priority` is a
   *  sheet TEXT column — the live rows hold "PMFv1" — and writing 1, 2 or 3 into it would
   *  destroy what the team typed. A roadmap task has one horizon and it is `priority`. */
  boardPriority?: 1 | 2 | 3 | null;
  /* ---- the work fields, so a request behaves like every other card on the board.
     Shaped exactly like a Node's, and `findEntry` returns a request as one, so assigning,
     dating, checking off, adding a subtask and commenting are the same code for both. A
     request that can only be linked and deleted is a card with half the buttons. */
  status?: Status;
  assignees?: Assignee[];
  children?: Node[];
  comments?: Comment[];
  start?: string | null;
  end?: string | null;
  eta?: string | null;
  /** Screenshots. Downscaled to a data URL because there is no file storage yet; they move
   *  to Firebase Storage the moment it is on. See SHOT_* limits in lib/shots.ts. */
  shots?: Shot[];
  updatedAt: string;
}

/** One pilot store, merging the sheet's Overview and Activation Pointers tabs, which are
 *  the same 44 stores described twice. */
/** A column the team added themselves, stored with the data rather than in code so it needs
 *  no deploy. Keys are prefixed `c_` so a custom column can never shadow a built-in field. */
export interface CustomCol {
  key: string;
  label: string;
  kind: "text" | "select" | "long" | "date";
  options?: string[];
}

/** The activation log's layout, shared by the whole team: which columns show, in what order,
 *  and the filters it opens with. Written only by the Save button, never by a click, so one
 *  person trying a layout does not move everyone's table. */
export interface PilotView {
  order: string[];
  visible: string[];
  filters?: Record<string, string>;
  at?: string;
  by?: string;
}

export interface PilotStore {
  id: string;
  /** Values for custom columns, keyed by their `c_` key. */
  custom?: Record<string, string | null>;
  n: number;
  name: string;
  url?: string | null;
  /** Overview tab */
  status?: string | null;
  pilotStart?: string | null;
  groupCreated?: string | null;
  pilotEnd?: string | null;
  appStatus?: string | null;
  primaryDev?: string | null;
  totalSubs?: number | null;
  activeSubs?: number | null;
  oneTimeBundles?: number | null;
  prepaidSubs?: number | null;
  openBugs?: number | null;
  sentiment?: string | null;
  overviewNotes?: string | null;
  /** Activation Pointers tab, every column it carries. */
  category?: string | null;
  poc?: string | null;
  activationStatus?: string | null;
  paymentType?: string | null;
  /** The StackBack plan the store pays for, a fixed price list. */
  planPrice?: string | null;
  discountMargin?: string | null;
  shipping?: string | null;
  frequency?: string | null;
  bundles?: string | null;
  themeNotes?: string | null;
  email?: string | null;
  lastTouch?: string | null;
  activationNotes?: string | null;
  onboardingNotes?: string | null;
}

export type Roster = Record<string, string[]>;

export type Theme = "auto" | "light" | "dark";

export type ViewId = "timeline" | "simple" | "teams" | "board" | "features" | "pilots";
export type TimelineMode = "wave" | "swim" | "gantt";
export type SimpleMode = "stage" | "status";
export type TeamGran = "team" | "person" | "load";

export type Filter = { type: "team" | "person"; name: string } | null;

export interface Counts {
  total: number;
  done: number;
  prog: number;
}
