import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function pad2(num) {
  return String(num).padStart(2, "0");
}

export function formatClock(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function createShiftLogger(shiftDir) {
  mkdirSync(shiftDir, { recursive: true });
  const logFile = join(shiftDir, "night-shift.log");
  const eventsFile = join(shiftDir, "events.jsonl");
  const effectsFile = join(shiftDir, "effects.jsonl");

  function log(role, message, meta = {}) {
    const now = new Date();
    const iso = now.toISOString();
    const clock = formatClock(now);
    const line = `${iso} [${clock}] ${role.padEnd(10)} ${message}`;
    appendFileSync(logFile, `${line}\n`, "utf8");
    appendFileSync(
      eventsFile,
      `${JSON.stringify({ timestamp: iso, clock, role, message, ...meta })}\n`,
      "utf8"
    );
    return line;
  }

  function recordEffect(stepId, action, details = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      stepId,
      action,
      ...details
    };
    appendFileSync(effectsFile, `${JSON.stringify(entry)}\n`, "utf8");
    return entry;
  }

  function readEffects() {
    if (!existsSync(effectsFile)) {
      return [];
    }
    return readFileSync(effectsFile, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  function readEvents() {
    if (!existsSync(eventsFile)) {
      return [];
    }
    return readFileSync(eventsFile, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  return {
    shiftDir,
    logFile,
    eventsFile,
    effectsFile,
    log,
    recordEffect,
    readEffects,
    readEvents
  };
}
