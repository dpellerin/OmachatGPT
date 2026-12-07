import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, readFile, stat, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {friendlyError, loadState, saveState, STATE_VERSION} from "../src/state.js";

test("state round trips with private permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-test-"));
  const path = join(root, "nested", "state.json");
  await saveState("openrouter-123", "deepseek/deepseek-v4.1-flash", path, [{id: "m1", role: "user", text: "Hi"}]);
  const loaded = await loadState(path);
  assert.equal(loaded?.threadId, "openrouter-123");
  assert.equal(loaded?.version, STATE_VERSION);
  assert.deepEqual(loaded?.messages, [{id: "m1", role: "user", text: "Hi"}]);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.match(await readFile(path, "utf8"), /deepseek\/deepseek-v4\.1-flash/);
});

test("state retains a selected model", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-test-"));
  const path = join(root, "state.json");
  await saveState("openrouter-123", "moonshotai/kimi-k3", path);
  assert.equal((await loadState(path))?.model, "moonshotai/kimi-k3");
});

test("invalid state is ignored", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-test-"));
  assert.equal(await loadState(join(root, "missing.json")), null);
});

test("older chat policy state is not resumed", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-test-"));
  const path = join(root, "state.json");
  await writeFile(path, JSON.stringify({
    version: 1,
    threadId: "old-thread",
    model: "deepseek/deepseek-v4.1-flash",
    updatedAt: new Date().toISOString(),
  }));
  assert.equal(await loadState(path), null);
});

test("errors are translated into OpenRouter recovery actions", () => {
  assert.match(friendlyError(new Error("unauthorized")), /OpenRouter API key/i);
  assert.match(friendlyError(new Error("insufficient credit balance")), /out of credits/i);
  assert.match(friendlyError(new Error("rate limit exceeded")), /rate limit/i);
});
