import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function applyDeterministicFix(repoRoot, issue) {
  const targetPath = join(repoRoot, issue.file);
  const original = readFileSync(targetPath, "utf8");
  let updated = original;
  let summary = "";

  switch (issue.rule) {
    case "javascript:S3504":
      updated = updated.replace(/\bvar\s+totalCents\s*=/, "let totalCents =");
      summary = "Replaced var declaration with block-scoped let.";
      break;

    case "javascript:S1481":
      updated = updated.replace(/^\s*const\s+legacyTaxRate\s*=.*\r?\n/m, "");
      summary = "Removed unused local variable legacyTaxRate.";
      break;

    case "javascript:S1440":
      updated = updated.replace(/discountPercent\s*==\s*0/, "discountPercent === 0");
      summary = "Switched loose equality (==) to strict equality (===).";
      break;

    case "javascript:S2164":
      updated = updated.replace(
        /let totalCents = 0;[\s\S]*?return totalCents;/,
        [
          "let rawTotalCents = 0;",
          "  for (const item of lineItems) {",
          "    rawTotalCents += item.unitPriceCents * item.quantity;",
          "  }",
          "  return Math.round(rawTotalCents);"
        ].join("\n")
      );
      if (updated === original) {
        updated = updated.replace(
          /var totalCents = 0;[\s\S]*?return totalCents;/,
          [
            "let rawTotalCents = 0;",
            "  for (const item of lineItems) {",
            "    rawTotalCents += item.unitPriceCents * item.quantity;",
            "  }",
            "  return Math.round(rawTotalCents);"
          ].join("\n")
        );
      }
      summary = "Summed exact line-item cents before rounding once to eliminate cent drift.";
      break;

    case "javascript:S2245":
      if (!updated.includes('from "node:crypto"')) {
        updated = `import { randomBytes, timingSafeEqual } from "node:crypto";\n\n${updated}`;
      }
      updated = updated.replace(
        /return Math\.random\(\)\.toString\(36\)\.slice\(2\) \+ Math\.random\(\)\.toString\(36\)\.slice\(2\);/,
        'return randomBytes(24).toString("hex");'
      );
      summary = "Replaced Math.random() session token with crypto.randomBytes(24).";
      break;

    case "javascript:S2068":
      if (!updated.includes('from "node:crypto"')) {
        updated = `import { randomBytes, timingSafeEqual } from "node:crypto";\n\n${updated}`;
      }
      updated = updated.replace(
        /return expected === provided;/,
        [
          "const expectedBuf = Buffer.from(expected, \"utf8\");",
          "  const providedBuf = Buffer.from(provided, \"utf8\");",
          "  if (expectedBuf.length !== providedBuf.length) {",
          "    return false;",
          "  }",
          "  return timingSafeEqual(expectedBuf, providedBuf);"
        ].join("\n")
      );
      summary = "Replaced plain string equality with crypto.timingSafeEqual for webhook signature verification.";
      break;

    case "capyshift:FLAKY_TEST":
      updated = updated.replace(/\{\s*ttlMs:\s*5\s*\}/, "{ ttlMs: 50 }");
      summary = "Stabilized flaky cache TTL test by raising tight 5ms window above async delay.";
      break;

    default:
      return { changed: false, summary: `No safe automated patch for rule ${issue.rule}` };
  }

  if (updated === original) {
    return { changed: false, summary: `Rule ${issue.rule} already resolved in ${issue.file}` };
  }

  writeFileSync(targetPath, updated, "utf8");
  return {
    changed: true,
    file: issue.file,
    rule: issue.rule,
    summary
  };
}

const rawInput = await readStdin();
const payload = JSON.parse(rawInput);
const result = applyDeterministicFix(payload.repoRoot, payload.issue);
process.stdout.write(`${JSON.stringify(result)}\n`);
