import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { scanRepositoryWithSonar, summarizeIssues } from "../src/sonarqube/client.mjs";
import { createShiftMemory } from "../src/memory/shift-memory.mjs";
import { buildTirionPrompt } from "../src/tirion/worker.mjs";
import { runNightShift } from "../src/agents/crew.mjs";
import { runPullThePlugDrill } from "../src/pull-the-plug.mjs";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");

test("loadConfig resolves defaults and overrides cleanly", () => {
  const cfg = loadConfig({ projectRoot: PROJECT_ROOT, tirionEnabled: "0" });
  assert.equal(cfg.tirion.enabled, false);
  assert.ok(cfg.targetRepo.endsWith("demo-target"));
  assert.equal(cfg.guardrails.maxFilesPerFix, 3);
});

test("scanRepositoryWithSonar detects seeded bugs, security hotspots, flaky test, and quarantine zone", async () => {
  const cfg = loadConfig({ projectRoot: PROJECT_ROOT });
  const scan = await scanRepositoryWithSonar(cfg.targetRepo, { token: "", projectKey: "" });
  assert.equal(scan.source, "local-sonar-engine");
  assert.equal(scan.qualityGate, "ERROR");

  const counts = summarizeIssues(scan.issues);
  assert.equal(counts.bugs, 1);
  assert.equal(counts.securityHotspots, 2);
  assert.equal(counts.flakyTests, 1);
  assert.equal(counts.quarantined, 1);
});

test("createShiftMemory persists quarantined and fixed lessons with Omega FileMemoryStore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "capyshift-mem-"));
  try {
    const file = join(dir, "memory.json");
    const mem1 = await createShiftMemory(file);
    await mem1.rememberLesson({
      id: "lesson-1",
      kind: "quarantine",
      content: "Held high-risk billing migration for human review",
      tags: ["S3776"]
    });

    const mem2 = await createShiftMemory(file);
    const lessons = await mem2.listLessons();
    assert.equal(lessons.length, 1);
    assert.equal(lessons[0].content, "Held high-risk billing migration for human review");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildTirionPrompt formats rule, file, line, and guardrails", () => {
  const prompt = buildTirionPrompt({
    type: "BUG",
    rule: "javascript:S2164",
    file: "src/pricing.mjs",
    line: 8,
    message: "Rounding drift"
  });
  assert.match(prompt, /javascript:S2164/);
  assert.match(prompt, /src\/pricing\.mjs/);
  assert.match(prompt, /touch at most 1 file/);
});

test("runNightShift completes full closed-loop shift and generates Morning Report", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "capyshift-run-"));
  try {
    const cfg = loadConfig({ projectRoot: PROJECT_ROOT, runsRoot: runsDir, tirionEnabled: "0" });
    const res = await runNightShift({ config: cfg, shiftId: "test-shift-1" });

    assert.equal(res.status, "succeeded");
    assert.equal(res.output.fixedCount, 7);
    assert.equal(res.output.quarantinedCount, 1);
    assert.equal(res.output.gatePassed, true);
    assert.ok(existsSync(res.output.htmlPath));
    assert.ok(existsSync(res.output.mdPath));
    assert.ok(existsSync(res.output.slackPath));

    const html = readFileSync(res.output.htmlPath, "utf8");
    assert.match(html, /CapyShift Morning Handover/);
    assert.match(html, /REFUSED \/ QUARANTINED/);
    assert.match(html, /SonarQube Gate: OK/);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("pull-the-plug drill kills process with SIGKILL and resumes with zero repeated steps", async () => {
  const stats = await runPullThePlugDrill({
    projectRoot: PROJECT_ROOT,
    shiftId: `test-ptp-${Date.now()}`
  });
  assert.equal(stats.signal, "SIGKILL");
  assert.equal(stats.scoutRuns, 1);
  assert.equal(stats.triageRuns, 1);
  assert.equal(stats.surgeonRuns, 1);
  assert.equal(stats.gatekeeperRuns, 1);
  assert.equal(stats.reportRuns, 1);
  assert.equal(stats.status, "succeeded");
});
