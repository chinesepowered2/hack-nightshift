import { readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "./config.mjs";
import { runNightShift } from "./agents/crew.mjs";

function parseArgs(argv) {
  const args = { command: "run", resume: false, shiftId: null, repo: null, hangAt: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--resume") {
      args.resume = true;
    } else if (token === "--shift-id" && argv[i + 1]) {
      args.shiftId = argv[++i];
    } else if (token === "--repo" && argv[i + 1]) {
      args.repo = argv[++i];
    } else if (token === "--hang-at" && argv[i + 1]) {
      args.hangAt = argv[++i];
    } else if (!token.startsWith("--")) {
      positional.push(token);
    }
  }
  if (positional[0]) {
    args.command = positional[0];
  }
  return args;
}

function findLatestShiftId(runsRoot) {
  if (!existsSync(runsRoot)) {
    return null;
  }
  const dirs = readdirSync(runsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();
  return dirs[0] ?? null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig({
    targetRepo: args.repo ? resolve(args.repo) : undefined
  });

  if (args.command === "report") {
    const latest = args.shiftId ?? findLatestShiftId(config.runsRoot);
    if (!latest) {
      console.log("No shifts found in runs/. Run `pnpm run shift` first.");
      return;
    }
    const htmlPath = join(config.runsRoot, latest, "morning-report.html");
    const mdPath = join(config.runsRoot, latest, "morning-report.md");
    console.log(`Latest shift: ${latest}`);
    console.log(`  HTML report : ${htmlPath}`);
    console.log(`  Markdown    : ${mdPath}`);
    return;
  }

  let shiftId = args.shiftId;
  if (!shiftId && args.resume) {
    shiftId = findLatestShiftId(config.runsRoot);
  }
  if (!shiftId) {
    shiftId = `shift-${Date.now()}`;
  }

  const result = await runNightShift({
    config,
    shiftId,
    resume: args.resume,
    hangAtStep: args.hangAt
  });

  console.log("\n=== CapyShift Complete ===");
  console.log(`  Shift ID          : ${shiftId}`);
  console.log(`  Status            : ${result.status}`);
  console.log(`  Fixes Applied     : ${result.output?.fixedCount ?? 0}`);
  console.log(`  Quarantined Items : ${result.output?.quarantinedCount ?? 0}`);
  console.log(`  SonarQube Gate    : ${result.output?.gatePassed ? "PASSED" : "FAILED"}`);
  console.log(`  Morning Report    : ${result.output?.htmlPath ?? "(none)"}`);
}

await main();
