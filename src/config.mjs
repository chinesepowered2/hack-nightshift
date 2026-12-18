import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function parseEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }
  const parsed = {};
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, "");
    parsed[key] = value;
  }
  return parsed;
}

function toPositiveInt(value, fallback) {
  const num = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function loadConfig(overrides = {}) {
  const projectRoot = resolve(overrides.projectRoot ?? process.cwd());
  const fileEnv = parseEnvFile(resolve(projectRoot, ".env"));
  const env = { ...fileEnv, ...process.env };

  const targetRepo = resolve(
    projectRoot,
    overrides.targetRepo ?? env.CAPYSHIFT_TARGET_REPO ?? "./demo-target"
  );
  const runsRoot = resolve(projectRoot, overrides.runsRoot ?? "runs");

  return {
    projectRoot,
    targetRepo,
    runsRoot,
    tirion: {
      enabled: (overrides.tirionEnabled ?? env.TIRION_ENABLED) === "1",
      bin: overrides.tirionBin ?? env.TIRION_BIN ?? "tirion",
      timeoutMs: toPositiveInt(overrides.tirionTimeoutMs ?? env.TIRION_TIMEOUT_MS, 120_000)
    },
    sonar: {
      hostUrl: (overrides.sonarHostUrl ?? env.SONAR_HOST_URL ?? "https://sonarcloud.io").replace(/\/+$/, ""),
      token: overrides.sonarToken ?? env.SONAR_TOKEN ?? "",
      projectKey: overrides.sonarProjectKey ?? env.SONAR_PROJECT_KEY ?? "",
      organization: overrides.sonarOrganization ?? env.SONAR_ORGANIZATION ?? ""
    },
    guardrails: {
      maxFilesPerFix: toPositiveInt(env.CAPYSHIFT_MAX_FILES_PER_FIX, 3),
      maxRetriesPerItem: toPositiveInt(env.CAPYSHIFT_MAX_RETRIES_PER_ITEM, 2),
      shiftHours: toPositiveInt(env.CAPYSHIFT_SHIFT_HOURS, 6)
    },
    webhookUrl: overrides.webhookUrl ?? env.MORNING_REPORT_WEBHOOK_URL ?? ""
  };
}
