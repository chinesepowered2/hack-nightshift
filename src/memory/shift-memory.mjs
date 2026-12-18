import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";

export async function createShiftMemory(memoryFilePath) {
  mkdirSync(dirname(memoryFilePath), { recursive: true });
  const store = new FileMemoryStore(memoryFilePath);
  await store.load();

  async function rememberLesson({ id, kind, content, tags = [], metadata = {} }) {
    const now = new Date().toISOString();
    const record = {
      id,
      scope: "agent",
      agentId: "capyshift",
      kind,
      content,
      tags: ["capyshift", ...tags],
      importance: kind === "quarantine" ? 0.95 : 0.75,
      createdAt: now,
      updatedAt: now,
      metadata: {
        ...metadata,
        recordedAt: now
      }
    };
    await store.put(record);
    return record;
  }

  async function listLessons() {
    return store.list();
  }

  return {
    store,
    rememberLesson,
    listLessons
  };
}
