import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { classify, projectName, toolState } from "./activity.js";
import { Tail } from "./rollouts.js";
import { PresenceSelection } from "./presence.js";
import { surfaceAvailable } from "./liveness.js";

const STALE = 10 * 60_000;
const COMPLETED_TTL = 60_000;
const EFFORT_SUFFIX = /^(.*?)-(minimal|low|medium|high|xhigh|max|ultra)$/i;
const META_TOOLS = new Set(["update_focus", "update_steps"]);

function isPlanExecuteAnnotation(home, id) {
  try {
    // Check only the boolean mode flag; never parse or retain title or other fields.
    const text = readFileSync(join(home, "annotations", `${id}.pbtxt`), "utf8");
    return /\bplan_execute:\s*true\b/.test(text);
  } catch {
    return false;
  }
}

export function parseTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return NaN;
  const normalized = value
    .trim()
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1");
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return NaN;
  // Filter Go zero-time (0001-01-01 00:00:00+00:00) and invalid ancient dates.
  if (new Date(ms).getUTCFullYear() < 2000) return NaN;
  return ms;
}

export function workspaceUriToPath(urisText) {
  if (typeof urisText !== "string" || !urisText.trim()) return null;
  let list;
  try {
    list = JSON.parse(urisText);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  for (const entry of list) {
    if (typeof entry !== "string" || !entry.startsWith("file://")) continue;
    try {
      const url = new URL(entry);
      if (url.protocol !== "file:") continue;
      let pathname = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
      return pathname || null;
    } catch {
      continue;
    }
  }
  return null;
}

export function parseModelAndEffort(rawModel) {
  if (
    typeof rawModel !== "string" ||
    !/^[a-zA-Z0-9._-]{1,64}$/.test(rawModel)
  ) {
    return { model: undefined, effort: undefined };
  }
  const match = rawModel.match(EFFORT_SUFFIX);
  if (match && match[1]) {
    return { model: match[1], effort: match[2].toLowerCase() };
  }
  return { model: rawModel, effort: undefined };
}

function antigravityToolActivity(toolCall) {
  const name = typeof toolCall?.name === "string" ? toolCall.name : "";
  switch (name) {
    case "edit_file":
    case "write_file":
    case "replace_file_content":
    case "multi_replace_file_content":
    case "write_to_file":
      return "editing";
    case "read_file":
    case "view_file":
    case "view_file_outline":
    case "view_code_item":
    case "list_dir":
    case "list_resources":
    case "read_resource":
    case "read_board":
      return "reading";
    case "search_web":
    case "grep_search":
    case "find_by_name":
    case "read_url_content":
    case "search_marketplace":
    case "codegraph_search":
    case "codegraph_explore":
      return "searching";
    case "enter_plan_mode":
    case "update_steps":
    case "update_focus":
      return "planning";
    case "ask_question":
    case "notify_user":
      return "waiting";
    case "run_command": {
      const command =
        typeof toolCall?.args?.CommandLine === "string"
          ? toolCall.args.CommandLine
          : typeof toolCall?.args?.command === "string"
            ? toolCall.args.command
            : "";
      return classify({ type: "commandExecution", command });
    }
    case "invoke_subagent":
      return toolCall?.args?.TypeName === "image-generator"
        ? "designing"
        : "working";
    case "generate_image":
      return "designing";
    case "exit_plan_mode":
    case "swarm":
    case "run_workflow":
    case "call_mcp_tool":
      return "working";
    default:
      return toolState(name.toLowerCase());
  }
}

// Keep only classification metadata. Never retain prompts, thinking, tool args or outputs.
export class AntigravityState {
  constructor() {
    this.active = false;
    this.state = "done";
    this.planExecute = false;
    this.inExecutionPhase = false;
    this.plannerModel = undefined;
    this.plannerEffort = undefined;
  }
  effectiveModel(planExecute = this.planExecute) {
    if ((planExecute || this.planExecute) && this.plannerModel) {
      return { model: this.plannerModel, effort: this.plannerEffort };
    }
    return { model: this.model, effort: this.effort };
  }
  accept(event) {
    if (!event || typeof event !== "object") return;
    if (
      ![
        "USER_INPUT",
        "PLANNER_RESPONSE",
        "GENERIC",
        "SYSTEM_MESSAGE",
        "CHECKPOINT",
      ].includes(event.type)
    )
      return;
    const time = parseTimestamp(event.created_at);
    if (!Number.isFinite(time)) return;
    if (event.type === "USER_INPUT") {
      this.startedAt = time / 1000;
      this.active = true;
      this.state = "thinking";
      this.completedAt = undefined;
      this.effort = undefined;
      this.inExecutionPhase = false;
    } else if (event.type === "PLANNER_RESPONSE") {
      const toolCalls = Array.isArray(event.tool_calls) ? event.tool_calls : [];
      const hasExitPlan = toolCalls.some(
        (tc) => tc && typeof tc === "object" && tc.name === "exit_plan_mode",
      );
      const hasEnterPlan = toolCalls.some(
        (tc) => tc && typeof tc === "object" && tc.name === "enter_plan_mode",
      );
      if (hasExitPlan || hasEnterPlan) this.planExecute = true;
      if (typeof event.model === "string") {
        const parsed = parseModelAndEffort(event.model);
        if (parsed.model) {
          if (parsed.model !== this.model) this.effort = undefined;
          this.model = parsed.model;
          this.effort = parsed.effort;
          const matchesPlanner =
            this.plannerModel && parsed.model === this.plannerModel;
          if (hasExitPlan || !this.inExecutionPhase || matchesPlanner) {
            this.plannerModel = parsed.model;
            this.plannerEffort = parsed.effort;
            if (matchesPlanner && !hasExitPlan) this.inExecutionPhase = false;
          }
        }
      }
      if (hasExitPlan) this.inExecutionPhase = true;
      if (hasEnterPlan) this.inExecutionPhase = false;
      this.startedAt ??= time / 1000;
      if (event.status === "ERROR") {
        this.active = false;
        this.state = "failed";
        this.completedAt = time / 1000;
      } else if (toolCalls.length) {
        const nonMeta = toolCalls.filter(
          (tc) => tc && typeof tc === "object" && !META_TOOLS.has(tc.name),
        );
        const pool = nonMeta.length ? nonMeta : toolCalls;
        const selected = pool.at(-1);
        this.active = true;
        this.state = antigravityToolActivity(selected);
        this.completedAt = undefined;
      } else if (event.status === "DONE" && Boolean(event.content)) {
        this.active = false;
        this.state = "done";
        this.completedAt = time / 1000;
      } else {
        this.active = true;
        this.state = event.thinking ? "thinking" : "working";
        this.completedAt = undefined;
      }
    } else if (event.type === "GENERIC") {
      if (event.status === "ERROR") {
        this.state = "failed";
      } else if (event.status === "RUNNING") {
        this.active = true;
        this.completedAt = undefined;
      }
    } else {
      return;
    }
    this.updatedAt = time;
  }
  snapshot(
    now,
    modified,
    id,
    { hideProject = false, hideModel = false, planExecute = false } = {},
  ) {
    if (
      !id ||
      !this.updatedAt ||
      now - Math.min(modified, this.updatedAt) > STALE ||
      this.updatedAt > now + 60_000
    )
      return null;
    if (
      !this.active &&
      (!this.completedAt || now - this.completedAt * 1000 > COMPLETED_TTL)
    )
      return null;
    const { model, effort } = this.effectiveModel(planExecute);
    return {
      provider: "antigravity",
      state: this.state,
      active: this.active,
      surface: "Desktop",
      model: hideModel ? null : model,
      effort: hideModel ? null : effort,
      project: projectName(null, hideProject),
      startedAt: this.startedAt,
      localCwd: null,
      localId: id,
      localHasProject: false,
    };
  }
}

export class AntigravitySource {
  constructor(home, options = {}) {
    this.home = home;
    this.options = options;
    this.db = null;
    this.tails = new Map();
    this.selection = new PresenceSelection();
    this.lastScan = -Infinity;
    this.fallbackDirs = [];
  }
  open() {
    if (this.db) return;
    const db = new DatabaseSync(join(this.home, "conversation_summaries.db"), {
      readOnly: true,
    });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000");
      this.db = db;
    } catch (e) {
      db.close();
      throw e;
    }
  }
  close() {
    this.db?.close();
    this.db = null;
    this.tails.clear();
  }
  readTail(id) {
    const file = join(
      this.home,
      "brain",
      id,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    try {
      const stat = statSync(file);
      let tail = this.tails.get(id);
      if (!tail) {
        tail = new Tail(AntigravityState);
        this.tails.set(id, tail);
      }
      tail.read(file, stat);
      return { state: tail.state, mtimeMs: stat.mtimeMs };
    } catch {
      return { state: null, mtimeMs: 0 };
    }
  }
  resolveSurface(openSurfaces) {
    if (Array.isArray(openSurfaces)) {
      if (openSurfaces.includes("Desktop")) return "Desktop";
      if (openSurfaces.includes("CLI")) return "CLI";
    }
    return "Desktop";
  }
  discoverFallback(now) {
    const found = [];
    const brainRoot = join(this.home, "brain");
    let visited = 0;
    try {
      for (const entry of readdirSync(brainRoot, { withFileTypes: true })) {
        if (++visited > 2000) break;
        if (!entry.isDirectory()) continue;
        const file = join(
          brainRoot,
          entry.name,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        try {
          const stat = statSync(file);
          if (now - stat.mtimeMs <= STALE)
            found.push({ id: entry.name, time: stat.mtimeMs });
        } catch {
          /* Missing transcript for this directory. */
        }
      }
    } catch {
      /* Antigravity is optional. */
    }
    this.fallbackDirs = found
      .sort((a, b) => b.time - a.time)
      .slice(0, 32)
      .map((x) => x.id);
    this.lastScan = now;
    for (const key of this.tails.keys())
      if (!this.fallbackDirs.includes(key)) this.tails.delete(key);
  }
  fallbackSnapshot(now, openSurfaces) {
    if (now - this.lastScan >= 10_000) this.discoverFallback(now);
    const surface = this.resolveSurface(openSurfaces);
    if (!surfaceAvailable(surface, openSurfaces)) return null;
    const candidates = [];
    for (const id of this.fallbackDirs) {
      const { state, mtimeMs } = this.readTail(id);
      if (!state) continue;
      const planExecute =
        isPlanExecuteAnnotation(this.home, id) || Boolean(state.planExecute);
      const snap = state.snapshot(now, mtimeMs, id, {
        ...this.options,
        planExecute,
      });
      if (snap) candidates.push({ ...snap, surface });
    }
    return this.selection.select(candidates);
  }
  snapshot(now = Date.now(), openSurfaces = null) {
    let rows;
    try {
      this.open();
      // Never select title, preview, raw_summary, or FTS tables.
      rows = this.db
        .prepare(
          "SELECT conversation_id, status, workspace_uris, not_fully_idle, last_modified_time, last_user_input_time FROM conversation_summaries WHERE nesting_depth = 0 AND (parent_conversation_id IS NULL OR parent_conversation_id = '') AND killed = 0 ORDER BY last_modified_time DESC LIMIT 32",
        )
        .all();
    } catch {
      this.db?.close();
      this.db = null;
      return this.fallbackSnapshot(now, openSurfaces);
    }
    const surface = this.resolveSurface(openSurfaces);
    if (!surfaceAvailable(surface, openSurfaces)) return null;
    const activeIds = new Set();
    const candidates = [];
    for (const row of rows) {
      if (typeof row.conversation_id !== "string" || !row.conversation_id)
        continue;
      activeIds.add(row.conversation_id);
      const { state: tailState, mtimeMs } = this.readTail(row.conversation_id);
      const dbModified = parseTimestamp(row.last_modified_time);
      const modified = Math.max(
        Number.isFinite(dbModified) ? dbModified : 0,
        mtimeMs,
      );
      if (!modified) continue;
      const active =
        row.status === "CASCADE_RUN_STATUS_RUNNING" ||
        row.status === "CASCADE_RUN_STATUS_WAITING_FOR_USER" ||
        Boolean(row.not_fully_idle);
      if (active && now - modified > STALE) continue;
      if (!active && now - modified > COMPLETED_TTL) continue;
      let state;
      if (row.status === "CASCADE_RUN_STATUS_WAITING_FOR_USER") {
        state = "waiting";
      } else if (active) {
        state =
          tailState?.state && tailState.state !== "done"
            ? tailState.state
            : row.not_fully_idle && tailState?.state === "done"
              ? "working"
              : "thinking";
      } else {
        state = tailState?.state === "failed" ? "failed" : "done";
      }
      const cwd = workspaceUriToPath(row.workspace_uris);
      const userInputMs = parseTimestamp(row.last_user_input_time);
      const startedAt = Number.isFinite(userInputMs)
        ? userInputMs / 1000
        : tailState?.startedAt;
      const hasProject = !!projectName(cwd);
      const planExecute =
        isPlanExecuteAnnotation(this.home, row.conversation_id) ||
        Boolean(tailState?.planExecute);
      const { model, effort } = tailState
        ? tailState.effectiveModel(planExecute)
        : { model: undefined, effort: undefined };
      candidates.push({
        provider: "antigravity",
        state,
        active,
        surface,
        model: this.options.hideModel ? null : model,
        effort: this.options.hideModel ? null : effort,
        project: projectName(cwd, this.options.hideProject),
        startedAt,
        localCwd: cwd,
        localId: row.conversation_id,
        localHasProject: hasProject,
      });
    }
    for (const key of this.tails.keys())
      if (!activeIds.has(key)) this.tails.delete(key);
    return this.selection.select(candidates);
  }
}
