import { performance } from "node:perf_hooks";
import { buildSessionStartSnapshotWithMeta, type SessionStartPayload } from "./snapshot.js";
import { BLACKBOARD_HIT_SAVED_TOKENS, estimateTokens, recordTelemetryEvent } from "./telemetry.js";

async function readStdinJson(): Promise<SessionStartPayload> {
  return new Promise((resolve) => {
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      raw += chunk;
    });
    process.stdin.on("end", () => {
      try {
        resolve(raw.trim() ? (JSON.parse(raw) as SessionStartPayload) : {});
      } catch {
        resolve({});
      }
    });
    process.stdin.on("error", () => resolve({}));
  });
}

async function main(): Promise<void> {
  const payload = await readStdinJson();
  const t0 = performance.now();
  const snap = buildSessionStartSnapshotWithMeta(payload);
  const durationMs = Math.round((performance.now() - t0) * 10) / 10;
  const bytes = snap.text ? Buffer.byteLength(snap.text, "utf8") : 0;

  recordTelemetryEvent({
    ts: new Date().toISOString(),
    kind: "hook",
    name: "SessionStart",
    scope: snap.scopeLabel,
    durationMs,
    bytes,
    estTokens: estimateTokens(bytes),
    savedEstTokens: snap.entryCount > 0 ? BLACKBOARD_HIT_SAVED_TOKENS : 0,
    isError: false,
    boardMode: snap.boardMode,
    entryCount: snap.entryCount,
  });

  if (!snap.text) {
    process.stdout.write("{}\n");
    return;
  }
  const output = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: snap.text,
        },
      },
    ],
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

main().catch(() => {
  process.stdout.write("{}\n");
});
