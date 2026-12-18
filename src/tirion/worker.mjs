import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile
} from "@future-agi/omega-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_PATCHER = join(HERE, "local-patcher.mjs");

export function buildTirionPrompt(issue) {
  return [
    `Fix SonarQube ${issue.type} (${issue.rule}) in ${issue.file} near line ${issue.line}.`,
    `Issue: ${issue.message}`,
    "Keep the change minimal, touch at most 1 file, preserve public APIs, and ensure all tests pass."
  ].join("\n");
}

export async function runTirionWorker({ repoRoot, issue, shiftDir, tirionConfig }) {
  const storePath = join(shiftDir, "tirion-sessions.json");
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(storePath)
  });
  const sandbox = new LocalSandbox({
    mode: "local",
    root: resolve(repoRoot),
    inheritEnv: tirionConfig.enabled
  });

  try {
    if (tirionConfig.enabled) {
      const prompt = buildTirionPrompt(issue);
      const profile = createShellSubagentProfile({
        id: `tirion-${issue.rule.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        name: "Tirion CLI coding worker",
        command: tirionConfig.bin,
        args: ["-C", resolve(repoRoot), "--prompt", prompt],
        timeoutMs: tirionConfig.timeoutMs
      });

      const started = await supervisor.start({ task: prompt, profile, sandbox });
      const finished = await supervisor.wait(started.id);
      const cliExitCode = finished.result?.exitCode ?? finished.exitCode;
      const cliStdout = finished.result?.stdout ?? finished.stdout ?? "";

      if (finished.status === "completed" && cliExitCode === 0) {
        return {
          mode: "tirion-cli",
          sessionId: finished.id,
          changed: true,
          file: issue.file,
          rule: issue.rule,
          summary: cliStdout.trim().slice(0, 240) || `Fixed ${issue.rule} via Tirion CLI`
        };
      }
      // If Tirion CLI has no configured provider or fails, fall through cleanly to deterministic worker
    }

    const fallbackProfile = createShellSubagentProfile({
      id: `capy-patcher-${issue.rule.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
      name: "CapyShift supervised coding worker",
      command: process.execPath,
      args: [LOCAL_PATCHER],
      timeoutMs: 15_000
    });

    const taskPayload = JSON.stringify({ repoRoot: resolve(repoRoot), issue });
    const started = await supervisor.start({
      task: taskPayload,
      profile: fallbackProfile,
      sandbox
    });
    const finished = await supervisor.wait(started.id);
    const workerStdout = finished.result?.stdout ?? finished.stdout ?? "{}";
    const parsed = JSON.parse(workerStdout.trim() || "{}");

    return {
      mode: tirionConfig.enabled ? "tirion-cli-fallback" : "omega-supervised-worker",
      sessionId: finished.id,
      changed: Boolean(parsed.changed),
      file: parsed.file ?? issue.file,
      rule: parsed.rule ?? issue.rule,
      summary: parsed.summary ?? `Processed ${issue.rule}`
    };
  } finally {
    supervisor.dispose();
  }
}
