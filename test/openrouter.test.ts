import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {
  DEFAULT_OPENROUTER_MODELS,
  extractOpenRouterError,
  loadOpenRouterConfig,
  OpenRouterError,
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

test("extractOpenRouterError surfaces friendly recovery messages and structured diagnostics", () => {
  const badKey = extractOpenRouterError(401, JSON.stringify({error: {message: "Invalid API key"}}));
  assert.ok(badKey instanceof OpenRouterError);
  assert.match(badKey.message, /OpenRouter API key is missing or invalid/i);
  assert.equal(badKey.status, 401);
  assert.equal(badKey.details.status, 401);
  assert.equal(badKey.details.upstreamMessage, "Invalid API key");
  assert.match(badKey.details.summary, /HTTP status: 401/);

  const noCredits = extractOpenRouterError(402, JSON.stringify({error: {message: "Insufficient credits"}}));
  assert.match(noCredits.message, /out of credits/i);
  assert.equal(noCredits.details.status, 402);

  const rateLimited = extractOpenRouterError(
    429,
    JSON.stringify({
      error: {
        message: "Rate limit exceeded",
        metadata: {
          provider_name: "DeepInfra",
          error_type: "rate_limit_error",
          provider_code: "429_rpm",
          raw: JSON.stringify({error: {message: "Requests per minute limit reached"}}),
        },
      },
    }),
  );
  assert.match(rateLimited.message, /rate limit reached/i);
  assert.equal(rateLimited.details.status, 429);
  assert.equal(rateLimited.details.provider, "DeepInfra");
  assert.equal(rateLimited.details.errorType, "rate_limit_error");
  assert.equal(rateLimited.details.providerCode, "429_rpm");
  assert.equal(rateLimited.details.upstreamMessage, "Requests per minute limit reached");
  assert.match(rateLimited.details.summary, /Provider: DeepInfra/);
  assert.match(rateLimited.details.summary, /Error type: rate_limit_error/);
  assert.match(rateLimited.details.summary, /Provider code: 429_rpm/);
  assert.match(rateLimited.details.summary, /Requests per minute limit reached/);

  const echoedJson = extractOpenRouterError(
    502,
    JSON.stringify({
      error: {
        message: "Provider returned error",
        metadata: {
          provider_name: "UpstreamX",
          raw: JSON.stringify({echoedPrompt: "secret user text"}),
        },
      },
    }),
  );
  assert.equal(echoedJson.message, "Provider returned error");
  assert.equal(echoedJson.details.provider, "UpstreamX");
  assert.doesNotMatch(echoedJson.details.summary, /secret user text/);
});

test("streamOpenRouterTurn throws OpenRouterError with structured details on HTTP error", async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: {
          message: "Upstream overloaded",
          metadata: {
            provider_name: "Together",
            error_type: "server_error",
            provider_code: "503_busy",
            raw: JSON.stringify({message: "Model temporarily overloaded"}),
          },
        },
      }),
      {status: 503, headers: {"Content-Type": "application/json"}},
    );

  await assert.rejects(
    streamOpenRouterTurn({
      key: "test-key",
      model: "deepseek/deepseek-v4.1-flash",
      instructions: "Be helpful.",
      messages: [{id: "u1", role: "user", text: "Hi"}],
      signal: new AbortController().signal,
      onDelta: () => {},
      onSearching: () => {},
      fetchImpl: fakeFetch,
    }),
    (err: unknown) => {
      assert.ok(err instanceof OpenRouterError);
      assert.equal(err.details.status, 503);
      assert.equal(err.details.provider, "Together");
      assert.equal(err.details.errorType, "server_error");
      assert.equal(err.details.providerCode, "503_busy");
      assert.equal(err.details.upstreamMessage, "Model temporarily overloaded");
      return true;
    },
  );
});
