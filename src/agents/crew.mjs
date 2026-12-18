import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import {
  AgentWorkflowRunner,
  OMEGA_HANDOFF_TOOL_NAME,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agent,
  agentStep,
  createOmega,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { liveOrScripted } from "@future-agi/omega-core/testing";
import { createShiftLogger } from "../logger.mjs";
import { createShiftMemory } from "../memory/shift-memory.mjs";
import { generateMorningReport } from "../report/morning-report.mjs";
import { scanRepositoryWithSonar, summarizeIssues } from "../sonarqube/client.mjs";
import { runTirionWorker } from "../tirion/worker.mjs";

const CHECKPOINT_FILE = "checkpoint.json";
const CHECKPOINTS_LOG = "checkpoints.jsonl";

function checkpointPath(shiftDir) {
  return join(shiftDir, CHECKPOINT_FILE);
}

export function readSavedCheckpoint(shiftDir) {
  const file = checkpointPath(shiftDir);
  if (!existsSync(file)) {
    return null;
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

function createCheckpointSaver(shiftDir, logger) {
  return (event) => {
    if (event.kind !== "workflow.checkpointed") {
      return;
    }
    const target = checkpointPath(shiftDir);
    const tmp = `${target}.tmp`;
    const payload = {
      savedAt: new Date().toISOString(),
      workflowRunId: event.workflowRunId,
      checkpoint: event.checkpoint
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    renameSync(tmp, target);

    const record = {
      timestamp: payload.savedAt,
      phase: event.checkpoint.phase,
      superstep: event.checkpoint.superstep,
      completed: event.checkpoint.completedNodeIds,
      next: event.checkpoint.nextNodeIds
    };
    writeFileSync(
      join(shiftDir, CHECKPOINTS_LOG),
      `${existsSync(join(shiftDir, CHECKPOINTS_LOG)) ? readFileSync(join(shiftDir, CHECKPOINTS_LOG), "utf8") : ""}${JSON.stringify(record)}\n`,
      "utf8"
    );
    logger.log(
      "omega",
      `checkpoint saved (superstep=${event.checkpoint.superstep}, completed=[${event.checkpoint.completedNodeIds.join(", ")}], next=[${event.checkpoint.nextNodeIds.join(", ")}])`
    );
  };
}

function prepareWorkspace(targetRepo, shiftDir) {
  const workspaceDir = join(shiftDir, "workspace");
  if (!existsSync(workspaceDir)) {
    cpSync(resolve(targetRepo), workspaceDir, {
      recursive: true,
      filter: (src) => !src.includes("node_modules") && !src.includes(".capyshift-sandbox")
    });
  }
  return workspaceDir;
}

function runRepoTests(workspaceDir) {
  const res = spawnSync(process.execPath, ["--test", "test/*.test.mjs"], {
    cwd: workspaceDir,
    encoding: "utf8",
    timeout: 30_000
  });
  return {
    passed: res.status === 0,
    exitCode: res.status ?? 1,
    stdout: (res.stdout ?? "").slice(0, 2000),
    stderr: (res.stderr ?? "").slice(0, 2000)
  };
}

async function routeTriageWithOmegaHandoffs(issues, logger) {
  const triageTurn = (req) => {
    const id = req.agent.id;
    if (id === "scout") {
      const prompt = req.messages.find((m) => m.role === "user")?.content ?? "";
      const isRisky = prompt.includes("RISK:high");
      const target = isRisky ? "human_approval" : "surgeon";
      const reason = isRisky
        ? "High blast-radius schema migration requires human approval"
        : "Low-risk SonarQube issue safe for Tirion automated fix";
      return {
        content: `Handing off to ${target}.`,
        toolCalls: [{ id: "handoff_capy", name: OMEGA_HANDOFF_TOOL_NAME, arguments: { agent: target, reason } }]
      };
    }
    return { content: `Accepted by ${id} capybara.` };
  };

  const turnCount = Math.max(issues.length * 2 + 2, 4);
  const triageModel = liveOrScripted({
    scripted: {
      id: "capyshift-triage-router",
      turns: Array.from({ length: turnCount }, () => triageTurn)
    },
    maxCalls: turnCount
  });

  const scoutAgent = agent({
    id: "scout",
    name: "Scout Capybara",
    instructions: "Triage SonarQube findings: hand safe items to surgeon and high-risk items to human_approval.",
    model: triageModel.id,
    handoffs: ["surgeon", "human_approval"],
    handoffPolicies: [
      {
        toAgentId: "human_approval",
        requireApproval: true,
        purpose: "High blast-radius billing or schema change"
      }
    ]
  });
  const surgeonAgent = agent({
    id: "surgeon",
    name: "Surgeon Capybara",
    instructions: "Accept safe SonarQube issues and delegate patches to Tirion.",
    model: triageModel.id
  });
  const humanAgent = agent({
    id: "human_approval",
    name: "Human On-Call",
    instructions: "Review quarantined high-risk changes in the Morning Report.",
    model: triageModel.id
  });

  const app = createOmega({
    providers: [triageModel],
    agents: [scoutAgent, surgeonAgent, humanAgent]
  });

  const approvedQueue = [];
  const quarantined = [];

  for (const issue of issues) {
    const label = issue.autoFixable ? "RISK:low" : "RISK:high";
    const run = await app.run(
      "scout",
      `[${label}] ${issue.rule} in ${issue.file}:${issue.line} — ${issue.message}`,
      { maxHandoffs: 1 }
    );
    const blocked = run.metadata?.handoffBlocked;
    if (blocked || !issue.autoFixable) {
      quarantined.push({
        ...issue,
        quarantineReason:
          issue.quarantineReason ?? blocked?.reason ?? "Blocked by Omega requireApproval handoff policy."
      });
      logger.log(
        "scout",
        `QUARANTINED ${issue.rule} (${issue.file}:${issue.line}) -> held for morning human review`
      );
    } else {
      approvedQueue.push(issue);
    }
  }

  return { approvedQueue, quarantined };
}

function createBaristaModel() {
  return liveOrScripted({
    scripted: {
      id: "capyshift-barista-writer",
      turns: [
        (request) => {
          const facts = request.messages.findLast((m) => m.role === "user")?.content ?? "";
          const cleaned = facts.replace(/^Summarize shift \S+:\s*/i, "");
          return {
            content:
              `Good morning! While you slept, your CapyShift crew handled ${cleaned} ` +
              "Every verified fix passed both the full test suite and the SonarQube Quality Gate — and we intentionally quarantined high-risk billing schema code for your morning review instead of guessing."
          };
        }
      ]
    },
    maxCalls: 2
  });
}

function createBaristaSpec(model) {
  return {
    id: "barista-capybara",
    name: "Barista Capybara",
    instructions:
      "Write a concise, honest 3-sentence Morning Shift Handover from the verified facts. Explicitly mention any quarantined or failed items.",
    model: model.id,
    tools: []
  };
}

export function buildNightShiftWorkflow(model) {
  return defineWorkflow({
    id: "capyshift-night-shift",
    name: "CapyShift Autonomous Night Shift",
    steps: [
      inputStep(),
      toolStep("scout_scan", "scout_scan", {
        arguments: { shiftId: "{{input.shiftId}}" }
      }),
      toolStep("triage_handoff", "triage_handoff", {
        arguments: { shiftId: "{{input.shiftId}}" }
      }),
      toolStep("surgeon_fix", "surgeon_fix", {
        arguments: { shiftId: "{{input.shiftId}}" }
      }),
      toolStep("gatekeeper_verify", "gatekeeper_verify", {
        arguments: { shiftId: "{{input.shiftId}}" }
      }),
      agentStep("barista_summary", createBaristaSpec(model), {
        input:
          "Summarize shift {{input.shiftId}}: fixed {{nodes.surgeon_fix.content.fixedCount}} issues, " +
          "quarantined {{nodes.triage_handoff.content.quarantinedCount}} risky items, " +
          "SonarQube quality gate {{nodes.gatekeeper_verify.content.afterGate}}, " +
          "tests passed={{nodes.gatekeeper_verify.content.testsPassed}}."
      }),
      toolStep("finalize_report", "finalize_report", {
        arguments: {
          shiftId: "{{input.shiftId}}",
          baristaNote: "{{nodes.barista_summary.content}}"
        }
      }),
      outputStep("final", { inputFrom: "nodes.finalize_report.content" })
    ]
  }).workflow;
}

export async function runNightShift({
  config,
  shiftId = `shift-${Date.now()}`,
  resume = false,
  hangAtStep = null,
  simulateCrashLog = false
}) {
  const shiftDir = join(config.runsRoot, shiftId);
  mkdirSync(shiftDir, { recursive: true });
  const logger = createShiftLogger(shiftDir);
  const memory = await createShiftMemory(join(config.runsRoot, "capyshift-memory.json"));
  const workspaceDir = prepareWorkspace(config.targetRepo, shiftDir);
  const statePath = join(shiftDir, "shift-state.json");

  function loadState() {
    if (!existsSync(statePath)) {
      return { shiftId, startedAt: new Date().toISOString(), fixes: [], quarantined: [], failures: [] };
    }
    return JSON.parse(readFileSync(statePath, "utf8"));
  }

  function saveState(patch) {
    const next = { ...loadState(), ...patch };
    writeFileSync(`${statePath}.tmp`, JSON.stringify(next, null, 2), "utf8");
    renameSync(`${statePath}.tmp`, statePath);
    return next;
  }

  async function maybeHang(stepName) {
    if (hangAtStep === stepName) {
      logger.log("system", `entered ${stepName} (awaiting pull-the-plug SIGKILL test)`);
      logger.recordEffect(stepName, "hanging_for_pull_the_plug");
      await new Promise(() => {
        setInterval(() => {}, 1_000);
      });
    }
  }

  const scoutTool = tool({
    name: "scout_scan",
    description: "Scan target repository with SonarQube rules and run baseline tests.",
    inputSchema: { shiftId: "string" },
    execute: async () => {
      await maybeHang("scout_scan");
      logger.log("scout", `scanning workspace ${workspaceDir} via SonarQube engine`);
      const beforeScan = await scanRepositoryWithSonar(workspaceDir, config.sonar);
      const beforeTests = runRepoTests(workspaceDir);
      logger.recordEffect("scout_scan", "scanned_repo", {
        source: beforeScan.source,
        issueCount: beforeScan.issues.length,
        beforeGate: beforeScan.qualityGate,
        beforeTestsPassed: beforeTests.passed
      });
      saveState({
        beforeScan: {
          source: beforeScan.source,
          qualityGate: beforeScan.qualityGate,
          counts: summarizeIssues(beforeScan.issues),
          issues: beforeScan.issues
        },
        beforeTests
      });
      logger.log(
        "scout",
        `found ${beforeScan.issues.length} findings (gate=${beforeScan.qualityGate}, baseline tests=${beforeTests.passed ? "PASS" : "FAIL"})`
      );
      return {
        source: beforeScan.source,
        issueCount: beforeScan.issues.length,
        beforeGate: beforeScan.qualityGate
      };
    }
  });

  const triageTool = tool({
    name: "triage_handoff",
    description: "Route findings using Omega multi-agent handoffs with requireApproval guardrails.",
    inputSchema: { shiftId: "string" },
    execute: async () => {
      await maybeHang("triage_handoff");
      const state = loadState();
      const issues = state.beforeScan?.issues ?? [];
      const { approvedQueue, quarantined } = await routeTriageWithOmegaHandoffs(issues, logger);

      for (const item of quarantined) {
        await memory.rememberLesson({
          id: `quarantine-${item.rule}-${item.file}`,
          kind: "quarantine",
          content: `${item.file}:${item.line} (${item.rule}) — ${item.quarantineReason}`,
          tags: ["quarantine", item.rule]
        });
      }

      logger.recordEffect("triage_handoff", "triaged_issues", {
        approvedCount: approvedQueue.length,
        quarantinedCount: quarantined.length
      });
      saveState({ approvedQueue, quarantined });
      logger.log(
        "triage",
        `queued ${approvedQueue.length} safe fixes for Surgeon; quarantined ${quarantined.length} risky item(s)`
      );
      return {
        approvedCount: approvedQueue.length,
        quarantinedCount: quarantined.length
      };
    }
  });

  const surgeonTool = tool({
    name: "surgeon_fix",
    description: "Delegate each safe issue to Tirion via Omega SubagentSupervisor.",
    inputSchema: { shiftId: "string" },
    execute: async () => {
      await maybeHang("surgeon_fix");
      const state = loadState();
      const queue = state.approvedQueue ?? [];
      const fixes = [];
      const failures = [];
      const touchedFiles = new Set();

      for (const issue of queue) {
        if (touchedFiles.size >= config.guardrails.maxFilesPerFix && !touchedFiles.has(issue.file)) {
          failures.push({
            ...issue,
            reason: `Skipped: exceeded blast-radius cap (${config.guardrails.maxFilesPerFix} files per shift).`
          });
          continue;
        }
        logger.log("surgeon", `delegating ${issue.rule} (${issue.file}:${issue.line}) to Tirion worker`);
        const outcome = await runTirionWorker({
          repoRoot: workspaceDir,
          issue,
          shiftDir,
          tirionConfig: config.tirion
        });
        if (outcome.changed) {
          touchedFiles.add(issue.file);
          fixes.push({ ...issue, ...outcome });
          await memory.rememberLesson({
            id: `fixed-${issue.rule}-${issue.file}`,
            kind: "fix",
            content: `Fixed ${issue.rule} in ${issue.file}: ${outcome.summary}`,
            tags: ["fixed", issue.rule]
          });
          logger.log("surgeon", `applied fix via ${outcome.mode}: ${outcome.summary}`);
        } else {
          failures.push({ ...issue, reason: outcome.summary });
          logger.log("surgeon", `no-op for ${issue.rule}: ${outcome.summary}`);
        }
      }

      logger.recordEffect("surgeon_fix", "applied_fixes", {
        fixedCount: fixes.length,
        failureCount: failures.length,
        touchedFiles: [...touchedFiles]
      });
      saveState({ fixes, failures });
      return {
        fixedCount: fixes.length,
        failureCount: failures.length
      };
    }
  });

  const gatekeeperTool = tool({
    name: "gatekeeper_verify",
    description: "Run test suite and SonarQube Quality Gate verification on the patched workspace.",
    inputSchema: { shiftId: "string" },
    execute: async () => {
      await maybeHang("gatekeeper_verify");
      logger.log("gatekeeper", "running full test suite and SonarQube Quality Gate verification");
      const afterTests = runRepoTests(workspaceDir);
      const afterScan = await scanRepositoryWithSonar(workspaceDir, config.sonar);
      const gatePassed = afterTests.passed && afterScan.qualityGate === "OK";

      if (!gatePassed) {
        logger.log("gatekeeper", "GATE FAILED — rolling back workspace to protect main branch");
        rmSync(workspaceDir, { recursive: true, force: true });
        prepareWorkspace(config.targetRepo, shiftDir);
      } else {
        logger.log(
          "sonarqube",
          `quality gate: PASSED (tests=PASS, remaining auto-fixable blockers=0, quarantined=${afterScan.counts.quarantined})`
        );
      }

      logger.recordEffect("gatekeeper_verify", "verified_gate", {
        testsPassed: afterTests.passed,
        afterGate: afterScan.qualityGate,
        gatePassed
      });
      saveState({
        afterTests,
        afterScan: {
          source: afterScan.source,
          qualityGate: afterScan.qualityGate,
          counts: summarizeIssues(afterScan.issues),
          issues: afterScan.issues
        },
        gatePassed
      });
      return {
        testsPassed: afterTests.passed,
        afterGate: afterScan.qualityGate,
        gatePassed
      };
    }
  });

  const finalizeTool = tool({
    name: "finalize_report",
    description: "Generate the CapyShift Morning Report (HTML, Markdown, Slack payload).",
    inputSchema: { shiftId: "string", baristaNote: "string" },
    execute: async ({ baristaNote }) => {
      const state = loadState();
      const finishedAt = new Date().toISOString();
      const effects = logger.readEffects();
      const events = logger.readEvents();
      const lessons = await memory.listLessons();
      const finalState = saveState({
        finishedAt,
        baristaNote,
        simulateCrashLog,
        memoryLessonCount: lessons.length
      });

      const reportPaths = generateMorningReport({
        shiftDir,
        projectRoot: config.projectRoot,
        state: finalState,
        effects,
        events
      });

      logger.recordEffect("finalize_report", "generated_morning_report", reportPaths);
      logger.log("barista", `morning report ready -> ${reportPaths.htmlPath}`);
      return {
        shiftId,
        gatePassed: finalState.gatePassed,
        fixedCount: finalState.fixes.length,
        quarantinedCount: finalState.quarantined.length,
        ...reportPaths
      };
    }
  });

  const model = createBaristaModel();
  const tools = new ToolRegistry();
  for (const def of [scoutTool, triageTool, surgeonTool, gatekeeperTool, finalizeTool]) {
    tools.register(def);
  }
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model)
  });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [createBaristaSpec(model)],
    onEvent: createCheckpointSaver(shiftDir, logger)
  });
  const workflow = buildNightShiftWorkflow(model);

  const saved = resume ? readSavedCheckpoint(shiftDir) : null;
  if (saved) {
    logger.log(
      "system",
      `RESUMING shift ${shiftId} from superstep ${saved.checkpoint.superstep} -> next=[${saved.checkpoint.nextNodeIds.join(", ")}]`
    );
    return runner.resume(workflow, { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint });
  }

  logger.log("system", `starting CapyShift night shift ${shiftId} on ${config.targetRepo}`);
  return runner.run(workflow, { input: { shiftId } });
}
