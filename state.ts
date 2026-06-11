import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type GoalStatus = "active" | "paused" | "blocked" | "complete";
export type RunOutcome = "achieved" | "blocked" | "stopped" | "exhausted" | "error" | "";

export const MAX_OBJECTIVE_LENGTH = 4000;
export const DONE_ALIASES = new Set(["complete", "completed", "achieved", "done"]);
const STATES = new Set<string>(["active", "paused", "blocked", "complete"]);

export interface Goal {
  id: string;
  objective: string;
  status: GoalStatus;
  started_at: string;
  updated_at: string;
}

export interface RunConfig {
  /** Stop the run after this many blocking walls (blocked or errored passes). 1 = stop at once. */
  max_walls: number;
  /** Seconds to wait between passes. */
  interval_seconds: number;
  /** Hard cap on total passes so a run can never loop forever. */
  max_passes: number;
  /** Number of parallel zot rpc workers (swarm size). */
  workers: number;
  /** Per-pass timeout in seconds before the pass counts as a wall. */
  pass_timeout_seconds: number;
  /** Extra args passed to `zot rpc`, e.g. jail or tool restrictions. */
  rpc_args: string[];
}

export interface RunInfo {
  running: boolean;
  workers: number;
  passes: number;
  walls: number;
  last_status: string;
  last_reason: string;
  started_at: string;
  finished_at: string;
  outcome: RunOutcome;
}

export interface State {
  version: 2;
  goal: Goal | null;
  config: RunConfig;
  run: RunInfo;
  updated_at: string;
}

let dataDir = process.cwd();
let statePath = join(dataDir, "goal-state.json");

export function initState(dir: string): void {
  dataDir = dir;
  statePath = join(dataDir, "goal-state.json");
}

export function defaultConfig(): RunConfig {
  return {
    max_walls: 10,
    interval_seconds: 10,
    max_passes: 50,
    workers: 1,
    pass_timeout_seconds: 900,
    rpc_args: [],
  };
}

export function emptyRun(): RunInfo {
  return {
    running: false,
    workers: 0,
    passes: 0,
    walls: 0,
    last_status: "",
    last_reason: "",
    started_at: "",
    finished_at: "",
    outcome: "",
  };
}

export function emptyState(): State {
  return {
    version: 2,
    goal: null,
    config: defaultConfig(),
    run: emptyRun(),
    updated_at: new Date().toISOString(),
  };
}

export function normalizeStatus(value: unknown): GoalStatus | undefined {
  if (typeof value !== "string") return undefined;
  if (DONE_ALIASES.has(value)) return "complete";
  return STATES.has(value) ? (value as GoalStatus) : undefined;
}

export function normalizeGoal(goal: unknown): Goal | null {
  if (!goal || typeof goal !== "object") return null;
  const g = goal as Record<string, unknown>;
  const startedAt = typeof g.started_at === "string" ? g.started_at : new Date().toISOString();
  return {
    id: typeof g.id === "string" ? g.id : randomUUID(),
    objective: typeof g.objective === "string" ? g.objective : "",
    status: normalizeStatus(g.status) ?? "paused",
    started_at: startedAt,
    updated_at: typeof g.updated_at === "string" ? g.updated_at : startedAt,
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeConfig(cfg: unknown): RunConfig {
  const d = defaultConfig();
  if (!cfg || typeof cfg !== "object") return d;
  const c = cfg as Record<string, unknown>;
  return {
    max_walls: clampInt(c.max_walls, d.max_walls, 1, 1000),
    interval_seconds: clampInt(c.interval_seconds, d.interval_seconds, 0, 3600),
    max_passes: clampInt(c.max_passes, d.max_passes, 1, 10000),
    workers: clampInt(c.workers, d.workers, 1, 16),
    pass_timeout_seconds: clampInt(c.pass_timeout_seconds, d.pass_timeout_seconds, 5, 86400),
    rpc_args: Array.isArray(c.rpc_args) ? c.rpc_args.filter((a): a is string => typeof a === "string") : [],
  };
}

function normalizeRun(run: unknown): RunInfo {
  const d = emptyRun();
  if (!run || typeof run !== "object") return d;
  const r = run as Record<string, unknown>;
  return {
    running: r.running === true,
    workers: clampInt(r.workers, 0, 0, 16),
    passes: clampInt(r.passes, 0, 0, 1_000_000),
    walls: clampInt(r.walls, 0, 0, 1_000_000),
    last_status: typeof r.last_status === "string" ? r.last_status : "",
    last_reason: typeof r.last_reason === "string" ? r.last_reason : "",
    started_at: typeof r.started_at === "string" ? r.started_at : "",
    finished_at: typeof r.finished_at === "string" ? r.finished_at : "",
    outcome: typeof r.outcome === "string" ? (r.outcome as RunOutcome) : "",
  };
}

export function readState(): State {
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
    if (parsed?.version !== 1 && parsed?.version !== 2) return emptyState();
    return {
      version: 2,
      goal: normalizeGoal(parsed.goal),
      config: normalizeConfig(parsed.config),
      run: normalizeRun(parsed.run),
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : new Date().toISOString(),
    };
  } catch {
    return emptyState();
  }
}

export function writeState(next: State): void {
  mkdirSync(dataDir, { recursive: true });
  next.updated_at = new Date().toISOString();
  writeFileSync(statePath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

export function mutateState(fn: (state: State) => void): State {
  const state = readState();
  fn(state);
  writeState(state);
  return state;
}

export function validateObjective(value: unknown): string {
  const objective = String(value ?? "").trim();
  if (!objective) throw new Error("Please provide an objective for /goal.");
  if (objective.length > MAX_OBJECTIVE_LENGTH) {
    throw new Error(`Objective is too long. Keep it under ${MAX_OBJECTIVE_LENGTH} characters.`);
  }
  return objective;
}

export function saveGoal(objective: string): Goal {
  const now = new Date().toISOString();
  const goal: Goal = {
    id: randomUUID(),
    objective,
    status: "active",
    started_at: now,
    updated_at: now,
  };
  mutateState((state) => {
    state.goal = goal;
    state.run = emptyRun();
  });
  return goal;
}

export function setGoalStatus(status: string): Goal {
  const next = normalizeStatus(status);
  if (!next) throw new Error(`Unsupported goal status: ${status}`);
  let goal: Goal | null = null;
  mutateState((state) => {
    if (!state.goal) throw new Error("There is no saved goal yet.");
    state.goal.status = next;
    state.goal.updated_at = new Date().toISOString();
    goal = state.goal;
  });
  return goal!;
}

export function clearGoal(): void {
  mutateState((state) => {
    state.goal = null;
    state.run = emptyRun();
  });
}

export function elapsedSeconds(goal: Goal): number {
  const elapsed = Math.floor((Date.now() - Date.parse(goal.started_at)) / 1000);
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}

export function goalToolJson(): string {
  const state = readState();
  const goal = state.goal ? { ...state.goal, elapsed_seconds: elapsedSeconds(state.goal) } : null;
  return JSON.stringify({ goal, run: state.run, config: state.config }, null, 2);
}
