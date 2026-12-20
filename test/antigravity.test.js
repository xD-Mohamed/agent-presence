import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AntigravitySource,
  AntigravityState,
  parseModelAndEffort,
  parseTimestamp,
  workspaceUriToPath,
} from "../src/antigravity.js";

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-presence-agy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createDb(home, rows = []) {
  const db = new DatabaseSync(join(home, "conversation_summaries.db"));
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY,
      title text NOT NULL DEFAULT "",
      preview text NOT NULL DEFAULT "",
      step_count integer NOT NULL DEFAULT 0,
      last_modified_time datetime NOT NULL,
      workspace_uris text NOT NULL,
      status text NOT NULL DEFAULT "",
      source text NOT NULL DEFAULT "",
      project_id text NOT NULL DEFAULT "",
      agent_name text NOT NULL DEFAULT "",
      parent_conversation_id text NOT NULL DEFAULT "",
      nesting_depth integer NOT NULL DEFAULT 0,
      battle_id text NOT NULL DEFAULT "",
      winning_conversation_id text NOT NULL DEFAULT "",
      not_fully_idle numeric NOT NULL DEFAULT false,
      killed numeric NOT NULL DEFAULT false,
      last_user_input_time datetime NOT NULL,
      last_user_input_step_index integer NOT NULL DEFAULT -1,
      app_data_dir text NOT NULL DEFAULT "antigravity",
      raw_summary blob,
      group_id text NOT NULL DEFAULT ""
    );
  `);
  const insert = db.prepare(`
    INSERT INTO conversation_summaries
      (conversation_id, title, preview, last_modified_time, workspace_uris, status, parent_conversation_id, nesting_depth, not_fully_idle, killed, last_user_input_time)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    insert.run(
      r.id,
      r.title || "SECRET_TITLE",
      r.preview || "SECRET_PREVIEW",
      r.modified,
      r.workspaces ?? "",
      r.status || "CASCADE_RUN_STATUS_RUNNING",
      r.parent || "",
      r.depth ?? 0,
      r.notFullyIdle ? 1 : 0,
      r.killed ? 1 : 0,
      r.userInput || "0001-01-01 00:00:00+00:00",
    );
  }
  db.close();
}

function writeTranscript(home, id, events) {
  const dir = join(home, "brain", id, ".system_generated", "logs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "transcript.jsonl"),
    events.map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
}

test("workspaceUriToPath decodes Windows and POSIX file URIs and rejects invalid values", () => {
  assert.equal(
    workspaceUriToPath('["file:///d%3A/Work/Popcorn-TV"]'),
    "d:/Work/Popcorn-TV",
  );
  assert.equal(
    workspaceUriToPath('["file:///home/dev/my%20app"]'),
    "/home/dev/my app",
  );
  assert.equal(workspaceUriToPath(""), null);
  assert.equal(workspaceUriToPath("not-json"), null);
  assert.equal(workspaceUriToPath('["https://example.com/repo"]'), null);
});

test("parseTimestamp handles ISO and Go SQLite timestamps while filtering zero-time", () => {
  assert.equal(
    parseTimestamp("2026-12-20T19:59:07Z"),
    Date.parse("2026-12-20T19:59:07.000Z"),
  );
  assert.equal(
    parseTimestamp("2026-12-20 20:04:00.7324858+00:00"),
    Date.parse("2026-12-20T20:04:00.732Z"),
  );
  assert.ok(Number.isNaN(parseTimestamp("0001-01-01 00:00:00+00:00")));
  assert.ok(Number.isNaN(parseTimestamp("")));
});

test("parseModelAndEffort splits effort suffixes cleanly without inventing unknown values", () => {
  assert.deepEqual(parseModelAndEffort("gemini-4-neon-high"), {
    model: "gemini-4-neon",
    effort: "high",
  });
  assert.deepEqual(parseModelAndEffort("gemini-helium-xhigh"), {
    model: "gemini-helium",
    effort: "xhigh",
  });
  assert.deepEqual(parseModelAndEffort("gemini-2.5-pro"), {
    model: "gemini-2.5-pro",
    effort: undefined,
  });
  assert.deepEqual(parseModelAndEffort("bad model with spaces"), {
    model: undefined,
    effort: undefined,
  });
});

test("AntigravityState classifies tools, model/effort, completion and retains no private text", () => {
  const s = new AntigravityState();
  s.accept({
    type: "USER_INPUT",
    status: "DONE",
    created_at: "2026-12-20T20:00:00Z",
    content: "SECRET_PROMPT",
  });
  assert.equal(s.active, true);
  assert.equal(s.state, "thinking");

  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:02Z",
    model: "gemini-4-neon-high",
    thinking: "SECRET_THINKING",
    tool_calls: [
      { name: "update_focus", args: { focus: "SECRET_FOCUS" } },
      { name: "edit_file", args: { Path: "SECRET_PATH" } },
    ],
  });
  assert.equal(s.state, "editing");
  assert.equal(s.model, "gemini-4-neon");
  assert.equal(s.effort, "high");

  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:05Z",
    model: "gemini-4-neon-high",
    tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
  });
  assert.equal(s.state, "testing");

  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:06Z",
    model: "gemini-4-neon-high",
    tool_calls: [{ name: "ask_question", args: { questions: ["SECRET"] } }],
  });
  assert.equal(s.state, "waiting");

  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:07Z",
    model: "gemini-4-neon-high",
    tool_calls: [
      { name: "invoke_subagent", args: { TypeName: "image-generator" } },
    ],
  });
  assert.equal(s.state, "designing");

  s.accept({
    type: "GENERIC",
    status: "ERROR",
    created_at: "2026-12-20T20:00:08Z",
    content: "SECRET_ERROR",
  });
  assert.equal(s.state, "failed");

  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:10Z",
    model: "gemini-4-neon-medium",
    content: "SECRET_REPLY",
  });
  assert.equal(s.active, false);
  assert.equal(s.state, "done");
  assert.equal(s.effort, "medium");
  assert.doesNotMatch(JSON.stringify(s), /SECRET/);
});

test("AntigravitySource reads active DB sessions, excludes subagents/killed, handles swarm parents and privacy", (t) => {
  const home = tempHome(t);
  const now = Date.parse("2026-12-20T20:10:00Z");
  createDb(home, [
    {
      id: "conv-child",
      modified: "2026-12-20 20:09:59+00:00",
      workspaces: '["file:///d%3A/Work/ChildRepo"]',
      parent: "conv-parent",
      depth: 1,
      status: "CASCADE_RUN_STATUS_RUNNING",
    },
    {
      id: "conv-killed",
      modified: "2026-12-20 20:09:58+00:00",
      workspaces: '["file:///d%3A/Work/KilledRepo"]',
      killed: true,
      status: "CASCADE_RUN_STATUS_RUNNING",
    },
    {
      id: "conv-swarm",
      modified: "2026-12-20 20:09:50+00:00",
      workspaces: '["file:///d%3A/Work/Popcorn-TV"]',
      status: "CASCADE_RUN_STATUS_IDLE",
      notFullyIdle: true,
      userInput: "2026-12-20 20:05:00+00:00",
    },
    {
      id: "conv-stale",
      modified: "2026-12-20 19:40:00+00:00",
      workspaces: '["file:///d%3A/Work/OldRepo"]',
      status: "CASCADE_RUN_STATUS_RUNNING",
    },
  ]);
  writeTranscript(home, "conv-swarm", [
    {
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-20T20:09:45Z",
      model: "gemini-helium-high",
      content: "SECRET_SWARM_REPLY",
    },
  ]);

  const source = new AntigravitySource(home);
  const hidden = new AntigravitySource(home, {
    hideProject: true,
    hideModel: true,
  });
  try {
    const snap = source.snapshot(now, ["Desktop"]);
    assert.equal(snap.provider, "antigravity");
    assert.equal(snap.localId, "conv-swarm");
    assert.equal(snap.project, "Popcorn-TV");
    assert.equal(snap.active, true);
    assert.equal(snap.state, "working");
    assert.equal(snap.model, "gemini-helium");
    assert.equal(snap.effort, "high");
    assert.doesNotMatch(JSON.stringify(snap), /SECRET/);

    // Closed surfaces yield null.
    assert.equal(source.snapshot(now, []), null);

    // Privacy flags hide project and model/effort.
    const hiddenSnap = hidden.snapshot(now, ["Desktop"]);
    assert.equal(hiddenSnap.project, null);
    assert.equal(hiddenSnap.model, null);
    assert.equal(hiddenSnap.effort, null);
  } finally {
    hidden.close();
    source.close();
  }
});

test("AntigravitySource falls back to brain transcripts when SQLite DB is absent", (t) => {
  const home = tempHome(t);
  const id = "conv-fallback";
  const now = Date.now();
  writeTranscript(home, id, [
    {
      type: "USER_INPUT",
      status: "DONE",
      created_at: new Date(now - 5000).toISOString(),
      content: "SECRET",
    },
    {
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: new Date(now - 2000).toISOString(),
      model: "gemini-4-neon-high",
      tool_calls: [{ name: "search_web", args: { query: "SECRET" } }],
    },
  ]);
  const source = new AntigravitySource(home);
  try {
    const snap = source.snapshot(now, ["Desktop"]);
    assert.equal(snap.provider, "antigravity");
    assert.equal(snap.localId, id);
    assert.equal(snap.state, "searching");
    assert.equal(snap.model, "gemini-4-neon");
    assert.equal(snap.effort, "high");
    assert.equal(snap.project, null);
    assert.doesNotMatch(JSON.stringify(snap), /SECRET/);
  } finally {
    source.close();
  }
});

test("Orchestrator mode reports the primary planner model instead of the execution model", (t) => {
  const s = new AntigravityState();
  s.accept({
    type: "USER_INPUT",
    status: "DONE",
    created_at: "2026-12-20T20:00:00Z",
  });
  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:05Z",
    model: "gemini-4-neon-high",
    tool_calls: [{ name: "exit_plan_mode", args: { plan: "SECRET" } }],
  });
  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:00:10Z",
    model: "gemini-helium-high",
    tool_calls: [{ name: "edit_file", args: { Path: "SECRET" } }],
  });
  assert.deepEqual(s.effectiveModel(), {
    model: "gemini-4-neon",
    effort: "high",
  });
  assert.equal(s.model, "gemini-helium");
  assert.equal(s.state, "editing");

  // Switching primary planner model on a later turn updates the reported model.
  s.accept({
    type: "USER_INPUT",
    status: "DONE",
    created_at: "2026-12-20T20:01:00Z",
  });
  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:01:04Z",
    model: "gemini-4-carbon-high",
    tool_calls: [{ name: "exit_plan_mode", args: { plan: "SECRET" } }],
  });
  s.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:01:08Z",
    model: "gemini-helium-high",
    tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
  });
  assert.deepEqual(s.effectiveModel(), {
    model: "gemini-4-carbon",
    effort: "high",
  });

  // Non-Orchestrator conversation keeps reporting the active model directly.
  const direct = new AntigravityState();
  direct.accept({
    type: "USER_INPUT",
    status: "DONE",
    created_at: "2026-12-20T20:02:00Z",
  });
  direct.accept({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-20T20:02:02Z",
    model: "gemini-helium-high",
    tool_calls: [{ name: "read_file", args: { Path: "SECRET" } }],
  });
  assert.deepEqual(direct.effectiveModel(), {
    model: "gemini-helium",
    effort: "high",
  });

  // AntigravitySource honors plan_execute:true in annotations without leaking title.
  const home = tempHome(t);
  const now = Date.parse("2026-12-20T20:10:00Z");
  createDb(home, [
    {
      id: "conv-orch",
      modified: "2026-12-20 20:09:50+00:00",
      workspaces: '["file:///d%3A/Work/Popcorn-TV"]',
      status: "CASCADE_RUN_STATUS_RUNNING",
    },
  ]);
  mkdirSync(join(home, "annotations"), { recursive: true });
  writeFileSync(
    join(home, "annotations", "conv-orch.pbtxt"),
    'title:"SECRET_ANNOTATION_TITLE" last_user_view_time:{seconds:1797797707} plan_execute:true\n',
  );
  writeTranscript(home, "conv-orch", [
    {
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-20T20:08:00Z",
    },
    {
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-20T20:08:05Z",
      model: "gemini-4-neon-high",
      tool_calls: [{ name: "exit_plan_mode", args: { plan: "SECRET" } }],
    },
    {
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-20T20:09:45Z",
      model: "gemini-helium-high",
      tool_calls: [{ name: "edit_file", args: { Path: "SECRET" } }],
    },
  ]);
  const source = new AntigravitySource(home);
  try {
    const snap = source.snapshot(now, ["Desktop"]);
    assert.equal(snap.model, "gemini-4-neon");
    assert.equal(snap.effort, "high");
    assert.equal(snap.state, "editing");
    assert.doesNotMatch(JSON.stringify(snap), /SECRET/);
  } finally {
    source.close();
  }
});
