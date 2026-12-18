import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx"]);

function collectSourceFiles(rootDir, currentDir = rootDir, acc = []) {
  if (!existsSync(currentDir)) {
    return acc;
  }
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".capyshift")) {
      continue;
    }
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(rootDir, fullPath, acc);
    } else if ([...JS_EXTENSIONS].some((ext) => entry.name.endsWith(ext))) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function scanFileForSonarRules(repoRoot, filePath) {
  const relPath = relative(repoRoot, filePath);
  const content = readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  const findings = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;

    if (/\bvar\s+\w+\s*=/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S3504`,
        rule: "javascript:S3504",
        type: "CODE_SMELL",
        severity: "MINOR",
        file: relPath,
        line: lineNum,
        message: "Unexpected var, use let or const instead.",
        risk: "low",
        autoFixable: true
      });
    }

    if (/const\s+legacyTaxRate\s*=/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S1481`,
        rule: "javascript:S1481",
        type: "CODE_SMELL",
        severity: "MINOR",
        file: relPath,
        line: lineNum,
        message: "Remove unused local variable 'legacyTaxRate'.",
        risk: "low",
        autoFixable: true
      });
    }

    if (/discountPercent\s*==\s*0/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S1440`,
        rule: "javascript:S1440",
        type: "CODE_SMELL",
        severity: "MAJOR",
        file: relPath,
        line: lineNum,
        message: "Use '===' instead of '==' for strict equality.",
        risk: "low",
        autoFixable: true
      });
    }

    if (/totalCents\s*\+=\s*Math\.round\(item\.unitPriceCents\s*\*\s*item\.quantity\)/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S2164`,
        rule: "javascript:S2164",
        type: "BUG",
        severity: "CRITICAL",
        file: relPath,
        line: lineNum,
        message: "Rounding each line item before summing causes cent-level drift.",
        risk: "low",
        autoFixable: true
      });
    }

    if (/Math\.random\(\)\.toString\(36\)/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S2245`,
        rule: "javascript:S2245",
        type: "SECURITY_HOTSPOT",
        severity: "HIGH",
        file: relPath,
        line: lineNum,
        message: "Make sure that using this pseudorandom number generator is safe; use crypto.randomBytes.",
        risk: "medium",
        autoFixable: true
      });
    }

    if (/return\s+expected\s*===\s*provided/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S2068`,
        rule: "javascript:S2068",
        type: "SECURITY_HOTSPOT",
        severity: "HIGH",
        file: relPath,
        line: lineNum,
        message: "Use constant-time comparison (crypto.timingSafeEqual) for webhook signatures.",
        risk: "medium",
        autoFixable: true
      });
    }

    if (/CAPYSHIFT_QUARANTINE_ZONE/.test(line)) {
      findings.push({
        key: `local:${relPath}:${lineNum}:S3776`,
        rule: "javascript:S3776",
        type: "CODE_SMELL",
        severity: "CRITICAL",
        file: relPath,
        line: lineNum,
        message: "High cognitive complexity in multi-tenant billing schema migration (requires human approval).",
        risk: "high",
        autoFixable: false,
        quarantineReason: "Touches multi-tenant billing schema & overdraft policy — exceeds autonomous blast-radius guardrail."
      });
    }

    if (/ttlMs:\s*5\b/.test(line) && relPath.includes("test")) {
      findings.push({
        key: `local:${relPath}:${lineNum}:FLAKY-TIMER`,
        rule: "capyshift:FLAKY_TEST",
        type: "FLAKY_TEST",
        severity: "MAJOR",
        file: relPath,
        line: lineNum,
        message: "Flaky timing test: 5ms TTL races against 8ms async delay.",
        risk: "low",
        autoFixable: true
      });
    }
  });

  return findings;
}

export async function fetchSonarCloudIssues(sonarConfig) {
  if (!sonarConfig.token || !sonarConfig.projectKey) {
    return null;
  }
  const auth = Buffer.from(`${sonarConfig.token}:`).toString("base64");
  const base = sonarConfig.hostUrl;
  const key = encodeURIComponent(sonarConfig.projectKey);

  const [issuesRes, gateRes] = await Promise.all([
    fetch(`${base}/api/issues/search?componentKeys=${key}&resolved=false&ps=50`, {
      headers: { Authorization: `Basic ${auth}` }
    }),
    fetch(`${base}/api/qualitygates/project_status?projectKey=${key}`, {
      headers: { Authorization: `Basic ${auth}` }
    })
  ]);

  if (!issuesRes.ok || !gateRes.ok) {
    throw new Error(`SonarQube Cloud API error (${issuesRes.status}/${gateRes.status})`);
  }

  const issuesJson = await issuesRes.json();
  const gateJson = await gateRes.json();

  const issues = (issuesJson.issues ?? []).map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    type: issue.type,
    severity: issue.severity,
    file: (issue.component ?? "").split(":").pop() ?? issue.component,
    line: issue.line ?? 1,
    message: issue.message,
    risk: issue.severity === "BLOCKER" ? "high" : "low",
    autoFixable: issue.severity !== "BLOCKER"
  }));

  return {
    source: "sonarqube-cloud",
    qualityGate: gateJson.projectStatus?.status ?? "UNKNOWN",
    issues
  };
}

export async function scanRepositoryWithSonar(repoRoot, sonarConfig) {
  if (sonarConfig?.token && sonarConfig?.projectKey) {
    try {
      const remote = await fetchSonarCloudIssues(sonarConfig);
      if (remote) {
        return remote;
      }
    } catch {
      // Fall back cleanly to local Sonar rule scanner if remote API is unreachable
    }
  }

  const files = collectSourceFiles(repoRoot);
  const issues = files.flatMap((file) => scanFileForSonarRules(repoRoot, file));
  const blockingIssues = issues.filter(
    (item) => item.autoFixable && (item.type === "BUG" || item.type === "SECURITY_HOTSPOT" || item.type === "FLAKY_TEST")
  );
  const qualityGate = blockingIssues.length === 0 ? "OK" : "ERROR";

  return {
    source: "local-sonar-engine",
    qualityGate,
    issues,
    counts: summarizeIssues(issues)
  };
}

export function summarizeIssues(issues) {
  return {
    total: issues.length,
    bugs: issues.filter((i) => i.type === "BUG").length,
    securityHotspots: issues.filter((i) => i.type === "SECURITY_HOTSPOT").length,
    codeSmells: issues.filter((i) => i.type === "CODE_SMELL").length,
    flakyTests: issues.filter((i) => i.type === "FLAKY_TEST").length,
    quarantined: issues.filter((i) => !i.autoFixable).length
  };
}
