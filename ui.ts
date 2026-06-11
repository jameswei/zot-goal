import type { Goal, RunConfig, RunInfo, State } from "./state.ts";
import { elapsedSeconds } from "./state.ts";

function ansi256(code: number, value: string): string {
  return `\x1b[38;5;${code}m${value}\x1b[0m`;
}

export function colorTitle(value: string): string {
  return ansi256(153, value);
}

export function colorLabel(value: string): string {
  return ansi256(180, value);
}

export function colorStatus(status: string, value: string): string {
  if (status === "active" || status === "achieved") return ansi256(114, value);
  if (status === "paused" || status === "stopped") return ansi256(220, value);
  if (status === "blocked" || status === "error" || status === "exhausted") return ansi256(203, value);
  if (status === "complete") return ansi256(109, value);
  return ansi256(153, value);
}

export function shorten(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 3))}...`;
}

export function wrapLine(value: string, width: number): string {
  if (value.length <= width) return value;
  const words = value.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && `${current} ${word}`.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines.join("\n           ");
}

export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return `${minutes}m ${rest}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function runLines(run: RunInfo, config: RunConfig): string[] {
  if (!run.running && !run.outcome) return [];
  const state = run.running ? "running" : run.outcome;
  const lines = [
    "",
    colorLabel("Run"),
    `  state      ${colorStatus(run.outcome || "active", state)}`,
    `  passes     ${run.passes}/${config.max_passes}`,
    `  walls      ${run.walls}/${config.max_walls}`,
    `  workers    ${run.workers || config.workers}`,
  ];
  if (run.last_status) lines.push(`  last pass  ${run.last_status}${run.last_reason ? `: ${shorten(run.last_reason, 80)}` : ""}`);
  return lines;
}

export function goalPanel(state: State): string[] {
  const goal = state.goal;
  if (!goal) {
    return [
      colorTitle("No saved objective"),
      "",
      "Use /goal <objective> to save one and start working on it.",
      "",
      colorLabel("Commands"),
      "  /goal <objective>          save a new objective",
      "  /goal run [objective]      run until the goal is achieved",
      "  /goal swarm [objective]    same, with parallel workers",
      "  /goal set <key> <value>    tune walls, interval, passes, workers",
    ];
  }

  return [
    `${colorLabel("Objective")}  ${colorTitle(wrapLine(goal.objective, 96))}`,
    "",
    `${colorLabel("Status")}     ${colorStatus(goal.status, goal.status)}`,
    `${colorLabel("Elapsed")}    ${formatElapsed(elapsedSeconds(goal))}`,
    `${colorLabel("Started")}    ${goal.started_at}`,
    `${colorLabel("Updated")}    ${goal.updated_at}`,
    ...runLines(state.run, state.config),
    "",
    colorLabel("Config"),
    `  max walls           ${state.config.max_walls}`,
    `  check interval      ${state.config.interval_seconds}s`,
    `  max passes          ${state.config.max_passes}`,
    `  workers (swarm)     ${state.config.workers}`,
    `  pass timeout        ${state.config.pass_timeout_seconds}s`,
    "",
    colorLabel("Next actions"),
    "  /goal run           run until achieved (or walls/passes exhausted)",
    "  /goal swarm         run with parallel workers",
    "  /goal stop          stop the running loop",
    "  /goal continue      one manual pass in this session",
    "  /goal pause         pause / /goal resume to reactivate",
    "  /goal complete      mark complete   /goal blocked   /goal clear",
  ];
}

export function statusLine(goal: Goal | null): string {
  if (!goal) return "No goal is set.";
  const prefix = goal.status[0].toUpperCase() + goal.status.slice(1);
  return `${prefix}: ${shorten(goal.objective, 180)} (${formatElapsed(elapsedSeconds(goal))})`;
}
