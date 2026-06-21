#!/usr/bin/env node
// Fake `zot rpc` worker for tests. Behaviour is driven by a counter file:
// each spawn increments the counter; the FAKE_RPC_SCRIPT env var maps the
// pass number to a verdict, e.g. "continue,continue,achieved" or "blocked".
import { readFileSync, writeFileSync } from "node:fs";

const counterPath = process.env.FAKE_RPC_COUNTER;
const script = (process.env.FAKE_RPC_SCRIPT || "achieved").split(",");

let pass = 1;
try {
  pass = Number(readFileSync(counterPath, "utf8")) + 1;
} catch {
  pass = 1;
}
writeFileSync(counterPath, String(pass));

const verdict = script[Math.min(pass, script.length) - 1].trim();

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

process.stdin.on("data", () => {
  emit({ type: "response", id: "x", command: "prompt", success: true, data: { started: true } });
  if (verdict === "hang") {
    return;
  }
  if (verdict === "wall") {
    emit({
      type: "assistant_message",
      content: [{ type: "text", text: "ERROR: az login required before continuing." }],
    });
  } else {
    emit({
      type: "assistant_message",
      content: [
        {
          type: "text",
          text: `Did some work on pass ${pass}.\nGOAL_STATUS: ${verdict}\nGOAL_REASON: fake pass ${pass} says ${verdict}`,
        },
      ],
    });
  }
  emit({ type: "done" });
  process.exit(0);
});
