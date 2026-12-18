import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { readSavedCheckpoint, runNightShift } from "./agents/crew.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = join(HERE, "cli.mjs");

function readEffects(shiftDir) {
  const file = join(shiftDir, "effects.jsonl");
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export async function runPullThePlugDrill({
  projectRoot = process.cwd(),
  shiftId = `pull-the-plug-${Date.now()}`
} = {}) {
  const config = loadConfig({ projectRoot });
  const shiftDir = join(config.runsRoot, shiftId);

  console.log(`\n[CapyShift Pull-the-Plug Drill] shiftId=${shiftId}`);
  console.log("1) Launching CapyShift child process (will simulate crash during gatekeeper_verify)...");

  const child = spawn(
    process.execPath,
    [CLI_ENTRY, "run", "--shift-id", shiftId, "--hang-at", "gatekeeper_verify"],
    { cwd: resolve(projectRoot), stdio: "inherit" }
  );

  const exitPromise = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });

  const startedAt = Date.now();
  while (!readEffects(shiftDir).some((e) => e.action === "hanging_for_pull_the_plug")) {
    if (child.exitCode !== null || Date.now() - startedAt > 30_000) {
      throw new Error("Child process did not reach gatekeeper_verify before timeout");
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  console.log("2) Pulling the plug -> sending SIGKILL (kill -9) mid-shift!");
  child.kill("SIGKILL");
  const crash = await exitPromise;

  const saved = readSavedCheckpoint(shiftDir);
  if (!saved) {
    throw new Error("No Omega checkpoint found on disk after SIGKILL");
  }
  console.log(
    `3) Checkpoint intact on disk: superstep=${saved.checkpoint.superstep}, completed=[${saved.checkpoint.completedNodeIds.join(", ")}], next=[${saved.checkpoint.nextNodeIds.join(", ")}]`
  );

  console.log("4) Restarting CapyShift with --resume from the exact saved superstep...");
  const resumed = await runNightShift({
    config,
    shiftId,
    resume: true
  });

  const effects = readEffects(shiftDir);
  const count = (stepId, action) => effects.filter((e) => e.stepId === stepId && e.action === action).length;
  const stats = {
    signal: crash.signal,
    checkpointSuperstep: saved.checkpoint.superstep,
    scoutRuns: count("scout_scan", "scanned_repo"),
    triageRuns: count("triage_handoff", "triaged_issues"),
    surgeonRuns: count("surgeon_fix", "applied_fixes"),
    gatekeeperRuns: count("gatekeeper_verify", "verified_gate"),
    reportRuns: count("finalize_report", "generated_morning_report"),
    status: resumed.status,
    output: resumed.output
  };

  console.log("\n=== Pull-the-Plug Verification ===");
  console.log(`  Killed by signal : ${stats.signal}`);
  console.log(`  scout_scan runs  : ${stats.scoutRuns} (expected 1 — NOT repeated)`);
  console.log(`  triage runs      : ${stats.triageRuns} (expected 1 — NOT repeated)`);
  console.log(`  surgeon_fix runs : ${stats.surgeonRuns} (expected 1 — NOT repeated)`);
  console.log(`  gatekeeper runs  : ${stats.gatekeeperRuns} (expected 1 — resumed after crash)`);
  console.log(`  morning report   : ${stats.output?.htmlPath}`);

  if (stats.scoutRuns !== 1 || stats.triageRuns !== 1 || stats.surgeonRuns !== 1 || stats.gatekeeperRuns !== 1) {
    throw new Error(`Pull-the-plug idempotency check failed: ${JSON.stringify(stats)}`);
  }
  console.log("  RESULT           : PASS (0 repeated steps!)\n");
  return stats;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runPullThePlugDrill();
}
