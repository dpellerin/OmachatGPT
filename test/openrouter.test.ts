import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {
  DEFAULT_OPENROUTER_MODELS,
  loadOpenRouterConfig,
  parseOpenRouterModels,
  saveOpenRouterConfig,
  streamOpenRouterTurn,
} from "../src/openrouter.js";

function sseResponse(events: Array<Record<string, unknown>>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {status: 200, headers: {"Content-Type": "text/event-stream"}});
}

test("default OpenRouter lineup contains the latest fast conversational open-weight models", () => {
  assert.deepEqual(
    DEFAULT_OPENROUTER_MODELS.map((m) => m.model),
    [
      "deepseek/deepseek-v4.1-flash",
      "mistralai/mistral-large-4-0",
      "qwen/qwen3.8-flash",
      "moonshotai/kimi-k3",
      "z-ai/glm-5.3-flashx",
      "google/gemma-4-26b-a4b-it",
      "deepseek/deepseek-v4-pro-0813",
    ],
  );
  assert.ok(DEFAULT_OPENROUTER_MODELS.every((m) => m.provider === "openrouter"));
});

test("parseOpenRouterModels supports custom slug | name lines and deduplicates", () => {
  const parsed = parseOpenRouterModels(
    "deepseek/deepseek-v4.1-flash | DeepSeek Flash\nqwen/qwen3.8-flash\ndeepseek/deepseek-v4.1-flash | Duplicate",
  );
  assert.deepEqual(parsed, [
    {model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek Flash", provider: "openrouter"},
    {model: "qwen/qwen3.8-flash", displayName: "Qwen 3.8 Flash", provider: "openrouter"},
  ]);
});

test("openrouter config round-trips with 0600 file permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-or-cfg-"));
  const cfgPath = join(root, "openrouter.json");
  await saveOpenRouterConfig(
    {
      key: "test-key-value",
      models: [{model: "moonshotai/kimi-k3", displayName: "Kimi K3"}],
    },
    cfgPath,
  );
  assert.equal((await stat(cfgPath)).mode & 0o777, 0o600);
  const loaded = await loadOpenRouterConfig(cfgPath, {});
  assert.equal(loaded.key, "test-key-value");
  assert.equal(loaded.models.length, 1);
  assert.equal(loaded.models[0]?.model, "moonshotai/kimi-k3");
});

test("streamOpenRouterTurn retries without tools when a provider rejects tool definitions", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) {
      return new Response(JSON.stringify({error: {message: "tools are not supported by this model"}}), {
        status: 400,
        headers: {"Content-Type": "application/json"},
      });
    }
    return sseResponse([{choices: [{delta: {content: "Plain reply"}}]}]);
  };

  const deltas: string[] = [];
  const result = await streamOpenRouterTurn({
    key: "test-key",
    model: "google/gemma-4-26b-a4b-it",
    instructions: "Be helpful.",
    messages: [{id: "u1", role: "user", text: "Hi"}],
    signal: new AbortController().signal,
    onDelta: (d) => deltas.push(d),
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  assert.equal(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0]?.tools));
  assert.equal("tools" in (bodies[1] || {}), false);
  assert.equal(deltas.join(""), "Plain reply");
  assert.equal(result, "Plain reply");
});
