import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const fakeRpc = join(import.meta.dirname, "test", "fake-rpc.mjs");

function startExtension(env = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), "zot-goal-test-"));
  const child = spawn("bun", ["index.ts"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...env },
  });
  const frames = [];
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => frames.push(JSON.parse(line)));

  const send = (frame) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const waitFor = async (predicate, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = frames.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("timed out waiting for frame");
  };
  return { tempDir, child, frames, send, waitFor };
}

async function handshake(ext) {
  const hello = await ext.waitFor((f) => f.type === "hello");
  assert(hello.capabilities.includes("panels"));
  await ext.waitFor((f) => f.type === "ready");
  ext.send({
    type: "hello_ack",
    protocol_version: 1,
    cwd: process.cwd(),
    extension_dir: ext.tempDir,
    data_dir: ext.tempDir,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
}

async function shutdown(ext) {
  ext.send({ type: "shutdown" });
  await ext.waitFor((f) => f.type === "shutdown_ack");
  ext.child.kill();
  rmSync(ext.tempDir, { recursive: true, force: true });
}

// 1. Basic commands, panel, tools (legacy behaviour preserved).
{
  const ext = startExtension();
  try {
    const hello = await ext.waitFor((f) => f.type === "hello");
    const commands = ext.frames.filter((f) => f.type === "register_command").map((f) => f.name);
    assert.deepEqual(commands.sort(), ["goal", "goal-swarm"]);
    await handshake(ext);

    ext.send({ type: "command_invoked", id: "cmd-1", name: "goal", args: "verify the docs" });
    const created = await ext.waitFor((f) => f.id === "cmd-1");
    assert.equal(created.action, "prompt");
    assert.match(created.prompt, /verify the docs/);

    ext.send({ type: "command_invoked", id: "cmd-2", name: "goal", args: "" });
    const panel = await ext.waitFor((f) => f.id === "cmd-2");
    assert.equal(panel.action, "open_panel");
    assert.equal(panel.open_panel.id, "zot-goal-status");
    assert.match(panel.open_panel.lines.join("\n"), /verify the docs/);
    assert.match(panel.open_panel.lines.join("\n"), /goal run/);

    ext.send({ type: "tool_call", id: "tool-1", name: "get_goal", args: {} });
    const read = await ext.waitFor((f) => f.id === "tool-1");
    assert.equal(read.type, "tool_result");
    assert.match(read.content[0].text, /verify the docs/);

    ext.send({ type: "tool_call", id: "tool-2", name: "update_goal", args: { status: "achieved" } });
    const updated = await ext.waitFor((f) => f.id === "tool-2");
    assert.match(updated.content[0].text, /"status": "complete"/);

    ext.send({ type: "command_invoked", id: "cmd-3", name: "goal", args: "set walls 3" });
    const set = await ext.waitFor((f) => f.id === "cmd-3");
    assert.match(set.display, /max_walls = 3/);
    await shutdown(ext);
  } finally {
    ext.child.kill();
  }
}

// 2. Run loop reaches "achieved" after a few continue passes.
{
  const counter = join(tmpdir(), `zot-goal-counter-${Date.now()}-a`);
  writeFileSync(counter, "0");
  const ext = startExtension({
    ZOT_GOAL_RPC_CMD: `node ${fakeRpc}`,
    FAKE_RPC_COUNTER: counter,
    FAKE_RPC_SCRIPT: "continue,continue,achieved",
  });
  try {
    await handshake(ext);
    ext.send({ type: "command_invoked", id: "run-0", name: "goal", args: "set interval 0" });
    await ext.waitFor((f) => f.id === "run-0");
    ext.send({ type: "command_invoked", id: "run-1", name: "goal", args: "run make the tests pass" });
    const ack = await ext.waitFor((f) => f.id === "run-1");
    assert.equal(ack.action, "display");
    assert.match(ack.display, /Running until goal achieved/);

    await ext.waitFor((f) => f.type === "notify" && /Goal achieved after 3 pass/.test(f.message), 15000);
    const state = JSON.parse(readFileSync(join(ext.tempDir, "goal-state.json"), "utf8"));
    assert.equal(state.goal.status, "complete");
    assert.equal(state.run.outcome, "achieved");
    assert.equal(state.run.passes, 3);
    assert.equal(Number(readFileSync(counter, "utf8")), 3);
    await shutdown(ext);
  } finally {
    ext.child.kill();
    rmSync(counter, { force: true });
  }
}

// 3. Blocking walls stop the run; "az login required" counts as a wall.
{
  const counter = join(tmpdir(), `zot-goal-counter-${Date.now()}-b`);
  writeFileSync(counter, "0");
  const ext = startExtension({
    ZOT_GOAL_RPC_CMD: `node ${fakeRpc}`,
    FAKE_RPC_COUNTER: counter,
    FAKE_RPC_SCRIPT: "wall",
  });
  try {
    await handshake(ext);
    ext.send({ type: "command_invoked", id: "b-0", name: "goal", args: "set walls 2" });
    await ext.waitFor((f) => f.id === "b-0");
    ext.send({ type: "command_invoked", id: "b-1", name: "goal", args: "set interval 0" });
    await ext.waitFor((f) => f.id === "b-1");
    ext.send({ type: "command_invoked", id: "b-2", name: "goal", args: "run deploy to azure" });
    await ext.waitFor((f) => f.id === "b-2");

    await ext.waitFor((f) => f.type === "notify" && /stopped at 2 blocking wall/.test(f.message), 15000);
    const state = JSON.parse(readFileSync(join(ext.tempDir, "goal-state.json"), "utf8"));
    assert.equal(state.goal.status, "blocked");
    assert.equal(state.run.outcome, "blocked");
    assert.equal(state.run.walls, 2);
    await shutdown(ext);
  } finally {
    ext.child.kill();
    rmSync(counter, { force: true });
  }
}

// 4. Swarm runs multiple workers per batch; /goal-swarm command works.
{
  const counter = join(tmpdir(), `zot-goal-counter-${Date.now()}-c`);
  writeFileSync(counter, "0");
  const ext = startExtension({
    ZOT_GOAL_RPC_CMD: `node ${fakeRpc}`,
    FAKE_RPC_COUNTER: counter,
    FAKE_RPC_SCRIPT: "continue,achieved",
  });
  try {
    await handshake(ext);
    ext.send({ type: "command_invoked", id: "s-0", name: "goal", args: "set workers 2" });
    await ext.waitFor((f) => f.id === "s-0");
    ext.send({ type: "command_invoked", id: "s-1", name: "goal", args: "set interval 0" });
    await ext.waitFor((f) => f.id === "s-1");
    ext.send({ type: "command_invoked", id: "s-2", name: "goal-swarm", args: "refactor the parser" });
    const ack = await ext.waitFor((f) => f.id === "s-2");
    assert.match(ack.display, /swarm of 2 worker/);

    await ext.waitFor((f) => f.type === "notify" && /Goal achieved/.test(f.message), 15000);
    const state = JSON.parse(readFileSync(join(ext.tempDir, "goal-state.json"), "utf8"));
    assert.equal(state.run.outcome, "achieved");
    assert.equal(state.run.workers, 2);
    await shutdown(ext);
  } finally {
    ext.child.kill();
    rmSync(counter, { force: true });
  }
}

// 5. /goal stop interrupts a run.
{
  const counter = join(tmpdir(), `zot-goal-counter-${Date.now()}-d`);
  writeFileSync(counter, "0");
  const ext = startExtension({
    ZOT_GOAL_RPC_CMD: `node ${fakeRpc}`,
    FAKE_RPC_COUNTER: counter,
    FAKE_RPC_SCRIPT: "continue",
  });
  try {
    await handshake(ext);
    ext.send({ type: "command_invoked", id: "d-1", name: "goal", args: "run endless polishing" });
    await ext.waitFor((f) => f.id === "d-1");
    await ext.waitFor((f) => f.type === "notify" && /goal pass 1/.test(f.message), 15000);
    ext.send({ type: "command_invoked", id: "d-2", name: "goal", args: "stop" });
    const stopAck = await ext.waitFor((f) => f.id === "d-2");
    assert.match(stopAck.display, /Stopping/);
    await ext.waitFor((f) => f.type === "notify" && /Goal run stopped/.test(f.message), 15000);
    const state = JSON.parse(readFileSync(join(ext.tempDir, "goal-state.json"), "utf8"));
    assert.equal(state.run.outcome, "stopped");
    assert.equal(state.run.running, false);
    await shutdown(ext);
  } finally {
    ext.child.kill();
    rmSync(counter, { force: true });
  }
}

// 6. /goal stop wins over wall accounting when killed workers look like errors.
{
  const counter = join(tmpdir(), `zot-goal-counter-${Date.now()}-e`);
  writeFileSync(counter, "0");
  const ext = startExtension({
    ZOT_GOAL_RPC_CMD: `node ${fakeRpc}`,
    FAKE_RPC_COUNTER: counter,
    FAKE_RPC_SCRIPT: "hang",
  });
  try {
    await handshake(ext);
    ext.send({ type: "command_invoked", id: "e-0", name: "goal", args: "set walls 1" });
    await ext.waitFor((f) => f.id === "e-0");
    ext.send({ type: "command_invoked", id: "e-1", name: "goal", args: "run endless polishing" });
    await ext.waitFor((f) => f.id === "e-1");
    await new Promise((resolve) => setTimeout(resolve, 100));
    ext.send({ type: "command_invoked", id: "e-2", name: "goal", args: "stop" });
    const stopAck = await ext.waitFor((f) => f.id === "e-2");
    assert.match(stopAck.display, /Stopping/);
    await ext.waitFor((f) => f.type === "notify" && /Goal run stopped/.test(f.message), 15000);
    const state = JSON.parse(readFileSync(join(ext.tempDir, "goal-state.json"), "utf8"));
    assert.equal(state.goal.status, "active");
    assert.equal(state.run.outcome, "stopped");
    assert.equal(state.run.running, false);
    await shutdown(ext);
  } finally {
    ext.child.kill();
    rmSync(counter, { force: true });
  }
}

console.log("all tests passed");
