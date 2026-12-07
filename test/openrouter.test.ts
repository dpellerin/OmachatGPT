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

test("streamOpenRouterTurn sends ephemeral cache_control on non-empty message lists and omits it when empty", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
    return sseResponse([{choices: [{delta: {content: "Cached reply"}}]}]);
  };

  await streamOpenRouterTurn({
    key: "test-key",
    model: "deepseek/deepseek-v4.1-flash",
    instructions: "Be helpful.",
    messages: [{id: "u1", role: "user", text: "Hello"}],
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  await streamOpenRouterTurn({
    key: "test-key",
    model: "deepseek/deepseek-v4.1-flash",
    instructions: "Be helpful.",
    messages: [],
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0]?.cache_control, {type: "ephemeral"});
  assert.equal("cache_control" in (bodies[1] || {}), false);
});

test("streamOpenRouterTurn retries once without cache_control on 400/422 errors mentioning cache_control", async () => {
  for (const status of [400, 422] as const) {
    const bodies: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({error: {message: "Unknown field: cache_control is not supported"}}),
          {status, headers: {"Content-Type": "application/json"}},
        );
      }
      return sseResponse([{choices: [{delta: {content: `Recovered ${status}`}}]}]);
    };

    const deltas: string[] = [];
    const result = await streamOpenRouterTurn({
      key: "test-key",
      model: "deepseek/deepseek-v4.1-flash",
      instructions: "Be helpful.",
      messages: [{id: "u1", role: "user", text: "Hi"}],
      signal: new AbortController().signal,
      onDelta: (d) => deltas.push(d),
      onSearching: () => {},
      fetchImpl: fakeFetch,
    });

    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0]?.cache_control, {type: "ephemeral"});
    assert.equal("cache_control" in (bodies[1] || {}), false);
    assert.ok(Array.isArray(bodies[1]?.tools));
    assert.equal(deltas.join(""), `Recovered ${status}`);
    assert.equal(result, `Recovered ${status}`);
  }
});

test("streamOpenRouterTurn captures delta.reasoning and delta.reasoning_content only for reflection/beam-* models", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
    return sseResponse([
      {choices: [{delta: {reasoning: "Private thought 1. "}}]},
      {choices: [{delta: {reasoning_content: "Private thought 2."}}]},
      {choices: [{delta: {content: "Visible answer"}}]},
    ]);
  };

  const beamDeltas: string[] = [];
  let beamReasoning = "";
  const beamResult = await streamOpenRouterTurn({
    key: "test-key",
    model: "reflection/beam-1",
    instructions: "Be helpful.",
    messages: [{id: "u1", role: "user", text: "Think quietly"}],
    signal: new AbortController().signal,
    onDelta: (d) => beamDeltas.push(d),
    onSearching: () => {},
    onReasoning: (r) => {
      beamReasoning = r;
    },
    fetchImpl: fakeFetch,
  });

  const nonBeamDeltas: string[] = [];
  let nonBeamReasoning = "unchanged";
  const nonBeamResult = await streamOpenRouterTurn({
    key: "test-key",
    model: "deepseek/deepseek-v4.1-flash",
    instructions: "Be helpful.",
    messages: [{id: "u1", role: "user", text: "Think quietly"}],
    signal: new AbortController().signal,
    onDelta: (d) => nonBeamDeltas.push(d),
    onSearching: () => {},
    onReasoning: (r) => {
      nonBeamReasoning = r;
    },
    fetchImpl: fakeFetch,
  });

  assert.deepEqual(bodies[0]?.reasoning, {effort: "low", exclude: false});
  assert.equal(beamReasoning, "Private thought 1. Private thought 2.");
  assert.equal(beamDeltas.join(""), "Visible answer");
  assert.equal(beamResult, "Visible answer");

  assert.deepEqual(bodies[1]?.reasoning, {effort: "low", exclude: true});
  assert.equal(nonBeamReasoning, "");
  assert.equal(nonBeamDeltas.join(""), "Visible answer");
  assert.equal(nonBeamResult, "Visible answer");
});

test("streamOpenRouterTurn replays Beam reasoning only to reflection/beam-* models and quotes earlier non-Beam turns", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
    return sseResponse([{choices: [{delta: {content: "Follow-up"}}]}]);
  };

  const conversation = [
    {id: "u1", role: "user" as const, text: "First question"},
    {id: "a1", role: "assistant" as const, text: "Non-beam answer"},
    {id: "u2", role: "user" as const, text: "Second question"},
    {id: "a2", role: "assistant" as const, text: "Beam answer", reasoning: "secret beam chain"},
    {id: "u3", role: "user" as const, text: "Third question"},
  ];

  await streamOpenRouterTurn({
    key: "test-key",
    model: "reflection/beam-1",
    instructions: "Be helpful.",
    messages: conversation,
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  await streamOpenRouterTurn({
    key: "test-key",
    model: "deepseek/deepseek-v4.1-flash",
    instructions: "Be helpful.",
    messages: conversation,
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  const beamMessages = bodies[0]?.messages as Array<Record<string, unknown>>;
  assert.equal(beamMessages.length, 4);
  assert.equal(beamMessages[0]?.role, "system");
  assert.equal(beamMessages[1]?.role, "user");
  assert.equal(
    beamMessages[1]?.content,
    "[Earlier conversation, supplied as context only:\nUser: First question\n\nAssistant: Non-beam answer\nEnd of earlier conversation.]\n\nSecond question",
  );
  assert.deepEqual(beamMessages[2], {
    role: "assistant",
    content: "Beam answer",
    reasoning: "secret beam chain",
  });
  assert.deepEqual(beamMessages[3], {
    role: "user",
    content: "Third question",
  });

  const nonBeamMessages = bodies[1]?.messages as Array<Record<string, unknown>>;
  assert.equal(nonBeamMessages.length, 6);
  for (const msg of nonBeamMessages) {
    assert.equal("reasoning" in msg, false);
  }
  assert.equal(nonBeamMessages[4]?.content, "Beam answer");
});

test("streamOpenRouterTurn enforces multi-turn replay budget (all current + up to 3 earlier within 10 MB) and missing-file placeholders", async () => {
  const mkAtt = (id: string, byteSize = 100, mediaType = "image/jpeg") => ({
    id,
    mediaType,
    width: 100,
    height: 100,
    byteSize,
    fileName: `${id}.${mediaType === "image/png" ? "png" : "jpg"}`,
  });

  const dataMap = new Map<string, Buffer>([
    ["old-1", Buffer.from("old-1")],
    ["old-2", Buffer.from("old-2")],
    ["old-3", Buffer.from("old-3")],
    ["old-4", Buffer.from("old-4")],
    // "old-missing" intentionally absent
    ["cur-1", Buffer.from("cur-1")],
    ["cur-2", Buffer.from("cur-2")],
    ["cur-3", Buffer.from("cur-3")],
    ["cur-4", Buffer.from("cur-4")],
  ]);

  let sentMessages: Array<{role: string; content: unknown}> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as {
      messages: Array<{role: string; content: unknown}>;
    };
    sentMessages = body.messages;
    return sseResponse([{choices: [{delta: {content: "Looked at images"}}]}]);
  };

  await streamOpenRouterTurn({
    key: "test-key",
    model: "google/gemma-4-26b-a4b-it",
    instructions: "System",
    messages: [
      {
        id: "u1",
        role: "user",
        text: "First",
        attachments: [mkAtt("old-1"), mkAtt("old-2")],
      },
      {id: "a1", role: "assistant", text: "Reply 1"},
      {
        id: "u2",
        role: "user",
        text: "Second",
        attachments: [mkAtt("old-3"), mkAtt("old-missing"), mkAtt("old-4")],
      },
      {id: "a2", role: "assistant", text: "Reply 2"},
      {
        id: "u3",
        role: "user",
        text: "",
        attachments: [mkAtt("cur-1"), mkAtt("cur-2"), mkAtt("cur-3"), mkAtt("cur-4")],
      },
    ],
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
    attachmentDataLoader: async (att) => dataMap.get(att.id) ?? null,
  });

  // sentMessages[0] is system; [1] is u1; [3] is u2; [5] is u3
  const u1Parts = sentMessages[1]?.content as Array<Record<string, unknown>>;
  assert.deepEqual(u1Parts[0], {type: "text", text: "First"});
  // old-1 is 4th earlier image -> omitted; old-2 is 3rd most recent earlier -> included
  assert.deepEqual(u1Parts[1], {type: "text", text: "[Earlier image omitted]"});
  assert.equal(u1Parts[2]?.type, "image_url");

  const u2Parts = sentMessages[3]?.content as Array<Record<string, unknown>>;
  assert.deepEqual(u2Parts[0], {type: "text", text: "Second"});
  // old-3 included, old-missing unavailable (does not consume 3-image cap!), old-4 included
  assert.equal(u2Parts[1]?.type, "image_url");
  assert.deepEqual(u2Parts[2], {type: "text", text: "[Image unavailable]"});
  assert.equal(u2Parts[3]?.type, "image_url");

  // Current turn u3 has empty text -> no empty text part, all 4 current images sent
  const u3Parts = sentMessages[5]?.content as Array<Record<string, unknown>>;
  assert.equal(u3Parts.length, 4);
  assert.ok(u3Parts.every((p) => p.type === "image_url"));
});

test("streamOpenRouterTurn trims earlier images once 10 MB combined replay budget is exceeded", async () => {
  const mkAtt = (id: string, byteSize: number) => ({
    id,
    mediaType: "image/jpeg",
    width: 100,
    height: 100,
    byteSize,
    fileName: `${id}.jpg`,
  });

  const sixMB = Buffer.alloc(6 * 1024 * 1024);
  const fiveMB = Buffer.alloc(5 * 1024 * 1024);
  const oneKB = Buffer.alloc(1024);

  const dataMap = new Map<string, Buffer>([
    ["earliest", oneKB],
    ["recent-big", fiveMB],
    ["current-big", sixMB],
  ]);

  let sentMessages: Array<{role: string; content: unknown}> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as {
      messages: Array<{role: string; content: unknown}>;
    };
    sentMessages = body.messages;
    return sseResponse([{choices: [{delta: {content: "ok"}}]}]);
  };

  await streamOpenRouterTurn({
    key: "test-key",
    model: "google/gemma-4-26b-a4b-it",
    instructions: "System",
    messages: [
      {id: "u1", role: "user", text: "Old", attachments: [mkAtt("earliest", oneKB.length), mkAtt("recent-big", fiveMB.length)]},
      {id: "a1", role: "assistant", text: "Reply"},
      {id: "u2", role: "user", text: "Now", attachments: [mkAtt("current-big", sixMB.length)]},
    ],
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
    attachmentDataLoader: async (att) => dataMap.get(att.id) ?? null,
  });

  const u1Parts = sentMessages[1]?.content as Array<Record<string, unknown>>;
  // 6 MB current + 5 MB recent-big > 10 MB -> recent-big omitted, budget exhausted so earliest also omitted
  assert.deepEqual(u1Parts[1], {type: "text", text: "[Earlier image omitted]"});
  assert.deepEqual(u1Parts[2], {type: "text", text: "[Earlier image omitted]"});

  const u2Parts = sentMessages[3]?.content as Array<Record<string, unknown>>;
  assert.equal(u2Parts[1]?.type, "image_url");
});

test("extractOpenRouterError detects HTTP 400/422 vision-unsupported errors and streamOpenRouterTurn does not retry without tools", async () => {
  const err400 = extractOpenRouterError(
    400,
    JSON.stringify({error: {message: "No endpoints found that support image input"}}),
  );
  assert.equal(err400.isVisionUnsupported, true);
  assert.equal(err400.details.isVisionUnsupported, true);
  assert.equal(
    err400.message,
    "This model doesn’t support image inputs. Switch to a vision-capable OpenRouter model and click Retry.",
  );

  const err422 = extractOpenRouterError(
    422,
    JSON.stringify({error: {message: "image_url is not supported for text-only model"}}),
  );
  assert.equal(err422.isVisionUnsupported, true);

  let fetchCalls = 0;
  const fakeFetch: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({error: {message: "This model does not support image inputs"}}),
      {status: 400, headers: {"Content-Type": "application/json"}},
    );
  };

  await assert.rejects(
    streamOpenRouterTurn({
      key: "test-key",
      model: "deepseek/deepseek-v4.1-flash",
      instructions: "System",
      messages: [{id: "u1", role: "user", text: "What is this?"}],
      signal: new AbortController().signal,
      onDelta: () => {},
      onSearching: () => {},
      fetchImpl: fakeFetch,
    }),
    (err: unknown) => err instanceof OpenRouterError && err.isVisionUnsupported === true,
  );
  assert.equal(fetchCalls, 1);
});

test("switching into a Beam model quotes earlier image attachments as [Earlier image omitted]", async () => {
  let sentMessages: Array<{role: string; content: unknown}> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as {
      messages: Array<{role: string; content: unknown}>;
    };
    sentMessages = body.messages;
    return sseResponse([{choices: [{delta: {content: "Beam reply"}}]}]);
  };

  const att = (id: string) => ({
    id,
    mediaType: "image/png" as const,
    width: 100,
    height: 100,
    byteSize: 512,
    fileName: `${id}.png`,
  });

  await streamOpenRouterTurn({
    key: "test-key",
    model: "reflection/beam-1",
    instructions: "System",
    messages: [
      {id: "u1", role: "user", text: "", attachments: [att("img-1")]},
      {id: "a1", role: "assistant", text: "Looks like a chart."},
      {id: "u2", role: "user", text: "Compare these two", attachments: [att("img-2"), att("img-3")]},
      {id: "a2", role: "assistant", text: "Here is the comparison."},
      {id: "u3", role: "user", text: "Follow up on Beam"},
    ],
    signal: new AbortController().signal,
    onDelta: () => {},
    onSearching: () => {},
    fetchImpl: fakeFetch,
  });

  assert.equal(sentMessages.length, 2);
  const userContent = String(sentMessages[1]?.content ?? "");
  assert.ok(userContent.includes("User: [Earlier image omitted]"), `expected image-only placeholder, got: ${userContent}`);
  assert.ok(
    userContent.includes("User: Compare these two\n[Earlier image omitted]\n[Earlier image omitted]"),
    `expected captioned image placeholders, got: ${userContent}`,
  );
  assert.ok(userContent.includes("Follow up on Beam"));
});
