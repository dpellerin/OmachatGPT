import assert from "node:assert/strict";
import test from "node:test";
import {mkdir, mkdtemp, readdir, readFile, stat, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {ChatClient} from "../src/client.js";
import {OpenRouterError, saveOpenRouterConfig} from "../src/openrouter.js";
import {attachmentsDir, loadState, saveActiveConversation} from "../src/state.js";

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

test("unconfigured startup succeeds with empty model catalog and blocks send", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-unconfigured-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  const shortcutPath = join(stateDir, "shortcut.json");
  const bindingsPath = join(stateDir, "bindings.lua");

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: shortcutPath,
    hyprBindingsPath: bindingsPath,
  });

  try {
    const ready = await client.connect();
    assert.equal(ready.openRouterConfigured, false);
    assert.deepEqual(ready.models, []);
    assert.equal(ready.model, "");
    await assert.rejects(client.send("Hello"), /OpenRouter API key/i);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("saving an OpenRouter API key hot-reloads the model catalog and enables streaming", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-hotreload-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  const shortcutPath = join(stateDir, "shortcut.json");
  const bindingsPath = join(stateDir, "bindings.lua");

  const requests: Array<{auth: string | null; body: Record<string, unknown>}> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    requests.push({
      auth: headers.get("Authorization"),
      body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
    });
    return sseResponse([
      {choices: [{delta: {content: "Hello "}}]},
      {choices: [{delta: {content: "from OpenRouter!"}}]},
    ]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: shortcutPath,
    hyprBindingsPath: bindingsPath,
    openRouterFetch: fakeFetch,
  });

  try {
    const initial = await client.connect();
    assert.equal(initial.openRouterConfigured, false);
    assert.deepEqual(initial.models, []);

    const updated = await client.saveOpenRouterSettings("sk-or-test-key", [
      {model: "moonshotai/kimi-k3", displayName: "Kimi K3"},
      {model: "qwen/qwen3.8-flash", displayName: "Qwen 3.8 Flash"},
    ]);
    assert.equal(updated.openRouterConfigured, true);
    assert.equal(updated.model, "moonshotai/kimi-k3");
    assert.deepEqual(
      updated.models.map((m) => m.model),
      ["moonshotai/kimi-k3", "qwen/qwen3.8-flash"],
    );

    const deltas: string[] = [];
    const messages: string[] = [];
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    client.on("delta", (d: string) => deltas.push(d));
    client.on("message", (_id: string, text: string) => messages.push(text));

    await client.send("Say hi");
    await done;

    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.auth, "Bearer sk-or-test-key");
    assert.equal(requests[0]?.body.model, "moonshotai/kimi-k3");
    assert.equal(deltas.join(""), "Hello from OpenRouter!");
    assert.equal(messages.at(-1), "Hello from OpenRouter!");

    const cleared = await client.saveOpenRouterSettings("");
    assert.equal(cleared.openRouterConfigured, false);
    assert.deepEqual(cleared.models, []);
    assert.equal(cleared.model, "");
    await assert.rejects(client.send("Should fail"), /OpenRouter API key/i);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("mid-conversation model switching preserves transcript context across OpenRouter models", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-switch-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig(
    {
      key: "sk-or-test-key",
      models: [
        {model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash"},
        {model: "moonshotai/kimi-k3", displayName: "Kimi K3"},
      ],
    },
    cfgPath,
  );

  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    bodies.push(body);
    return sseResponse([
      {choices: [{delta: {content: bodies.length === 1 ? "Paris is the capital." : "Yes, Paris in France."}}]},
    ]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    const ready = await client.connect();
    assert.equal(ready.model, "deepseek/deepseek-v4.1-flash");

    let done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("What is the capital of France?");
    await done;

    const switched = await client.selectModel("moonshotai/kimi-k3");
    assert.equal(switched.model, "moonshotai/kimi-k3");
    assert.equal(switched.messages.length, 2);

    done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Which country is that in?");
    await done;

    assert.equal(bodies.length, 2);
    assert.equal(bodies[1]?.model, "moonshotai/kimi-k3");
    const sentMessages = bodies[1]?.messages as Array<{role: string; content: string}>;
    assert.deepEqual(
      sentMessages.slice(1),
      [
        {role: "user", content: "What is the capital of France?"},
        {role: "assistant", content: "Paris is the capital."},
        {role: "user", content: "Which country is that in?"},
      ],
    );

    const fresh = await client.newChat();
    assert.equal(fresh.model, "moonshotai/kimi-k3");
    assert.deepEqual(fresh.messages, []);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("resuming legacy v3 state falls back from Codex slug to default OpenRouter model", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-legacy-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  await writeFile(
    join(stateDir, "state.json"),
    JSON.stringify({
      version: 3,
      threadId: "legacy-codex-thread",
      model: "gpt-6-luna",
      updatedAt: new Date().toISOString(),
      codexSyncedCount: 2,
      messages: [
        {id: "u1", role: "user", text: "Hello"},
        {id: "a1", role: "assistant", text: "Hi there!"},
      ],
    }),
  );

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
  });

  try {
    const ready = await client.connect();
    assert.equal(ready.resumed, true);
    assert.equal(ready.model, "deepseek/deepseek-v4.1-flash");
    assert.equal(ready.messages.length, 2);

    const persisted = JSON.parse(await readFile(join(stateDir, "state.json"), "utf8")) as Record<string, unknown>;
    assert.equal(persisted.version, 4);
    assert.equal(persisted.model, "deepseek/deepseek-v4.1-flash");
    assert.equal(typeof persisted.activeConversationId, "string");
    assert.equal("codexSyncedCount" in persisted, false);
    assert.equal("threadId" in persisted, false);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("OpenRouter streaming supports two-pass web search, citations, and Unicode math", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-websearch-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const fetchCalls: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    fetchCalls.push(body);
    if (fetchCalls.length === 1) {
      return sseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: {name: "web_search", arguments: '{"query":"Fresno weather"}'},
                  },
                ],
              },
            },
          ],
        },
      ]);
    }
    return sseResponse([
      {choices: [{delta: {content: "Sunny, $x^2 + \\alpha$."}}]},
      {
        choices: [
          {
            delta: {
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {url: "https://weather.example.com/fresno", title: "Fresno Forecast"},
                },
              ],
            },
          },
        ],
      },
    ]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    let searched = false;
    const messages: string[] = [];
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    client.on("searching", () => {
      searched = true;
    });
    client.on("message", (_id: string, text: string) => messages.push(text));

    await client.send("Weather in Fresno?");
    await done;

    assert.equal(searched, true);
    assert.equal(fetchCalls.length, 2);
    assert.deepEqual(fetchCalls[1]?.plugins, [{id: "web", max_results: 5}]);
    assert.match(messages.at(-1) || "", /x² \+ α/);
    assert.match(messages.at(-1) || "", /\[Fresno Forecast\]\(https:\/\/weather\.example\.com\/fresno\)/);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("stopping before the first token keeps only the submitted user message in transcript and saved state", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-stop-pretoken-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  let requestAborted = false;
  let fetchStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    fetchStarted = resolve;
  });

  const fakeFetch: typeof fetch = (_input, init) => {
    fetchStarted();
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        requestAborted = true;
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    let doneCount = 0;
    const messagesEmitted: string[] = [];
    const done = new Promise<void>((resolve) => {
      client.on("done", () => {
        doneCount += 1;
        resolve();
      });
    });
    client.on("message", (_id: string, text: string) => messagesEmitted.push(text));

    await client.send("Cancel me before any token arrives", "user-msg-1");
    assert.equal(client.busy, true);
    await started;

    await client.interrupt();
    await done;

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(requestAborted, true);
    assert.equal(client.busy, false);
    assert.equal(doneCount, 1);
    assert.deepEqual(messagesEmitted, []);

    const persisted = await loadState(join(stateDir, "state.json"));
    assert.ok(persisted);
    assert.deepEqual(persisted.messages, [
      {id: "user-msg-1", role: "user", text: "Cancel me before any token arrives"},
    ]);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("stopping mid-stream keeps submitted message and partial reply in transcript and saved state", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-stop-midstream-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const fakeFetch: typeof fetch = async (_input, init) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({choices: [{delta: {content: "Partial answer so far"}}]})}\n\n`),
        );
      },
    });
    init?.signal?.addEventListener("abort", () => {
      try {
        streamController.error(Object.assign(new Error("Aborted"), {name: "AbortError"}));
      } catch {
        // Already closed.
      }
    });
    return new Response(stream, {status: 200, headers: {"Content-Type": "text/event-stream"}});
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    let doneCount = 0;
    const messagesEmitted: string[] = [];
    const firstDelta = new Promise<void>((resolve) => client.once("delta", () => resolve()));
    const done = new Promise<void>((resolve) => {
      client.on("done", () => {
        doneCount += 1;
        resolve();
      });
    });
    client.on("message", (_id: string, text: string) => messagesEmitted.push(text));

    await client.send("Tell me a story", "user-msg-2");
    await firstDelta;

    await client.interrupt();
    await done;
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(doneCount, 1);
    assert.equal(client.busy, false);
    assert.deepEqual(messagesEmitted, ["Partial answer so far"]);

    const persisted = await loadState(join(stateDir, "state.json"));
    assert.ok(persisted);
    assert.equal(persisted.messages.length, 2);
    assert.deepEqual(persisted.messages[0], {id: "user-msg-2", role: "user", text: "Tell me a story"});
    assert.equal(persisted.messages[1]?.role, "assistant");
    assert.equal(persisted.messages[1]?.text, "Partial answer so far");
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("retired execution late callbacks cannot mutate transcript or saved state", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-retired-exec-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  let resolveFirstFetch!: (res: Response) => void;
  let fetchCount = 0;
  const fakeFetch: typeof fetch = (_input, _init) => {
    fetchCount += 1;
    if (fetchCount === 1) {
      // Ignores abort signal and resolves late with stale text!
      return new Promise<Response>((resolve) => {
        resolveFirstFetch = resolve;
      });
    }
    return Promise.resolve(sseResponse([{choices: [{delta: {content: "Fresh reply"}}]}]));
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    const firstDone = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("First prompt", "u1");
    await client.interrupt();
    await firstDone;

    // Now start a second turn while the first fetch resolves late with stale data.
    const emittedDeltas: string[] = [];
    const emittedMessages: string[] = [];
    client.on("delta", (d: string) => emittedDeltas.push(d));
    client.on("message", (_id: string, text: string) => emittedMessages.push(text));

    resolveFirstFetch(sseResponse([{choices: [{delta: {content: "STALE LEAK"}}]}]));
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(emittedDeltas, []);
    assert.deepEqual(emittedMessages, []);

    const secondDone = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Second prompt", "u2");
    await secondDone;

    assert.equal(emittedDeltas.join(""), "Fresh reply");
    assert.deepEqual(emittedMessages, ["Fresh reply"]);

    const persisted = await loadState(join(stateDir, "state.json"));
    assert.ok(persisted);
    assert.deepEqual(
      persisted.messages.map((m) => ({role: m.role, text: m.text})),
      [
        {role: "user", text: "First prompt"},
        {role: "user", text: "Second prompt"},
        {role: "assistant", text: "Fresh reply"},
      ],
    );
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("retry retries a failed turn in place without duplicating the user message", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-retry-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
    if (bodies.length === 1) {
      return new Response(
        JSON.stringify({
          error: {
            message: "Upstream error",
            metadata: {provider_name: "Together", error_type: "server_error", provider_code: "503"},
          },
        }),
        {status: 503, headers: {"Content-Type": "application/json"}},
      );
    }
    return sseResponse([{choices: [{delta: {content: "Recovered reply"}}]}]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    const errorReceived = new Promise<Error>((resolve) => client.once("error", resolve));
    await client.send("Retry me", "user-retry-1");
    const err = await errorReceived;
    assert.ok(err instanceof OpenRouterError);
    assert.equal(err.details.status, 503);
    assert.equal(err.details.provider, "Together");
    assert.equal(client.busy, false);

    // Retrying with wrong ID rejects.
    await assert.rejects(client.retry("wrong-id"), /no failed message to retry/i);

    const done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.retry("user-retry-1");
    await done;

    assert.equal(bodies.length, 2);
    const secondMessages = bodies[1]?.messages as Array<{role: string; content: string}>;
    assert.deepEqual(secondMessages.slice(1), [{role: "user", content: "Retry me"}]);

    const persisted = await loadState(join(stateDir, "state.json"));
    assert.ok(persisted);
    assert.equal(persisted.messages.length, 2);
    assert.deepEqual(persisted.messages[0], {id: "user-retry-1", role: "user", text: "Retry me"});
    assert.equal(persisted.messages[1]?.text, "Recovered reply");

    // Once completed, retrying again rejects because the last message is an assistant reply.
    await assert.rejects(client.retry("user-retry-1"), /no failed message to retry/i);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("empty conversations are not saved; first message auto-titles and History CRUD works", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-history-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  let turnCount = 0;
  const fakeFetch: typeof fetch = async () => {
    turnCount++;
    return sseResponse([{choices: [{delta: {content: `Reply #${turnCount}`}}]}]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    const initial = await client.connect();
    assert.equal(initial.conversationId, null);
    assert.deepEqual(await client.listHistory(), []);

    await client.newChat();
    await client.newChat();
    assert.deepEqual(await client.listHistory(), []);

    const assignedIds: string[] = [];
    client.on("conversation", (id: string) => assignedIds.push(id));

    let done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Please help me plan a trip to Kyoto!");
    await done;

    assert.equal(assignedIds.length, 1);
    const firstId = assignedIds[0]!;
    let history = await client.listHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0]?.id, firstId);
    assert.equal(history[0]?.title, "Plan a trip to Kyoto");
    assert.equal(history[0]?.preview, "Reply #1");

    const blank = await client.newChat();
    assert.equal(blank.conversationId, null);
    assert.deepEqual(blank.messages, []);

    // Wait a tick so updatedAt is strictly newer for Conv B.
    await new Promise((r) => setTimeout(r, 15));

    done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Best espresso beans for pour-over");
    await done;

    const secondId = assignedIds[1]!;
    assert.notEqual(secondId, firstId);

    history = await client.listHistory();
    assert.deepEqual(history.map((h) => h.id), [secondId, firstId]);

    const reopened = await client.openConversation(firstId);
    assert.equal(reopened.conversationId, firstId);
    assert.equal(reopened.messages.length, 2);
    assert.equal(reopened.messages[0]?.text, "Please help me plan a trip to Kyoto!");

    const deleted = await client.deleteConversation(firstId);
    assert.equal(deleted.removed, true);
    assert.equal(deleted.clearedActiveConversation, true);
    assert.equal(deleted.readyState?.conversationId, null);
    assert.deepEqual(deleted.readyState?.messages, []);
    assert.deepEqual(deleted.history.map((h) => h.id), [secondId]);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("History remains accessible when no OpenRouter API key is configured", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-unconfigured-history-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");

  await writeFile(
    join(stateDir, "state.json"),
    JSON.stringify({
      version: 3,
      threadId: "legacy-thread",
      model: "deepseek/deepseek-v4.1-flash",
      updatedAt: "2026-12-06T12:00:00.000Z",
      messages: [
        {id: "u1", role: "user", text: "Saved before key removal"},
        {id: "a1", role: "assistant", text: "Still readable!"},
      ],
    }),
  );

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
  });

  try {
    const ready = await client.connect();
    assert.equal(ready.openRouterConfigured, false);
    assert.ok(ready.conversationId);
    assert.equal(ready.messages.length, 2);

    const history = await client.listHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0]?.title, "Saved before key removal");

    await client.newChat();
    const reopened = await client.openConversation(history[0]!.id);
    assert.equal(reopened.messages.length, 2);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("History operations are blocked while a turn is active", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-turn-gate-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  let releaseTurn!: () => void;
  const turnGate = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });

  const fakeFetch: typeof fetch = async () => {
    await turnGate;
    return sseResponse([{choices: [{delta: {content: "Done"}}]}]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Hold on");

    await assert.rejects(client.listHistory(), /wait for the current response/i);
    await assert.rejects(client.searchHistory("hold"), /wait for the current response/i);
    await assert.rejects(client.openConversation("any"), /wait for the current response/i);
    await assert.rejects(client.deleteConversation("any"), /wait for the current response/i);
    await assert.rejects(client.setRetention("7d"), /wait for the current response/i);
    await assert.rejects(client.clearHistory(), /wait for the current response/i);

    releaseTurn();
    await done;

    const history = await client.listHistory();
    assert.equal(history.length, 1);
  } finally {
    releaseTurn();
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient prunes expired conversations on startup, previews retention shortening, and clears all history", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-retention-client-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const stateFile = join(stateDir, "state.json");
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const now = new Date("2026-12-07T00:00:00.000Z");

  // 45 days old -> expired under default 30d
  await saveActiveConversation(
    {
      id: "expired-on-startup",
      title: "Ancient conversation",
      createdAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-20T00:00:00.000Z",
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{id: "m0", role: "user", text: "Old message"}],
    },
    stateFile,
    "30d",
  );
  // 15 days old -> survives 30d, pruned if shortened to 7d
  await saveActiveConversation(
    {
      id: "mid-age",
      title: "Kyoto ramen notes",
      createdAt: "2026-11-22T00:00:00.000Z",
      updatedAt: "2026-11-22T00:00:00.000Z",
      model: "deepseek/deepseek-v4.1-flash",
      messages: [
        {id: "m1", role: "user", text: "Where to eat ramen in Kyoto?"},
        {id: "m2", role: "assistant", text: "Try Ichiran or Gogyo.", reasoning: "Hidden Beam thoughts about sushi"},
      ],
    },
    stateFile,
    "30d",
  );
  // 2 days old -> survives 7d
  await saveActiveConversation(
    {
      id: "recent-conv",
      title: "Recent chat",
      createdAt: "2026-12-05T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{id: "m3", role: "user", text: "Hello recent"}],
    },
    stateFile,
    "30d",
  );

  await mkdir(join(attachmentsDir(stateFile), "recent-conv"), {recursive: true});
  await writeFile(join(attachmentsDir(stateFile), "recent-conv", "shot.png"), "png");

  const client = new ChatClient({
    statePath: stateFile,
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    now: () => now,
  });

  try {
    const ready = await client.connect();
    assert.equal(ready.retention, "30d");
    assert.equal(ready.conversationId, "recent-conv");

    // Startup pruned expired-on-startup automatically
    const afterStartup = await client.listHistory();
    assert.deepEqual(afterStartup.map((h) => h.id), ["recent-conv", "mid-age"]);

    // Search excludes Beam reasoning ("sushi") and finds visible match ("ramen")
    assert.deepEqual(await client.searchHistory("sushi"), []);
    const found = await client.searchHistory("kyoto ramen");
    assert.deepEqual(found.map((h) => h.id), ["mid-age"]);
    assert.equal(found[0]?.firstMatchingMessageId, "m1");

    // Pre-flight preview of shortening to 7d reports exact count without deleting
    const preview = await client.previewRetentionPrune("7d");
    assert.equal(preview.retention, "7d");
    assert.equal(preview.isShorter, true);
    assert.equal(preview.pruneCount, 1);
    assert.equal((await client.listHistory()).length, 2);

    // Applying 7d prunes mid-age and persists retention in v4 state
    const updated = await client.setRetention("7d");
    assert.equal(updated.retention, "7d");
    assert.equal(updated.removedCount, 1);
    assert.deepEqual(updated.removedConversationIds, ["mid-age"]);
    assert.equal(updated.clearedActiveConversation, false);
    assert.deepEqual(updated.history.map((h) => h.id), ["recent-conv"]);
    assert.equal((await loadState(stateFile))?.retention, "7d");

    // Clear All removes remaining conversation, attachments, and resets active conversation
    const cleared = await client.clearHistory();
    assert.equal(cleared.removedCount, 1);
    assert.equal(cleared.clearedActiveConversation, true);
    assert.equal(cleared.readyState.conversationId, null);
    assert.deepEqual(cleared.readyState.messages, []);
    assert.equal(cleared.readyState.retention, "7d");
    assert.deepEqual(cleared.history, []);
    assert.deepEqual(await readdir(attachmentsDir(stateFile)), []);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient retries once without cache_control on 422 rejection and keeps it disabled for web-search second pass", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-cache-fallback-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) {
      return new Response(JSON.stringify({error: {message: "cache_control is not supported"}}), {
        status: 422,
        headers: {"Content-Type": "application/json"},
      });
    }
    if (bodies.length === 2) {
      return sseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: {name: "web_search", arguments: '{"query":"latest news"}'},
                  },
                ],
              },
            },
          ],
        },
      ]);
    }
    return sseResponse([{choices: [{delta: {content: "Searched without cache_control."}}]}]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    await client.connect();
    const messages: string[] = [];
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    client.on("message", (_id: string, text: string) => messages.push(text));

    await client.send("Any news?");
    await done;

    assert.equal(bodies.length, 3);
    assert.deepEqual(bodies[0]?.cache_control, {type: "ephemeral"});
    assert.equal("cache_control" in (bodies[1] || {}), false);
    assert.equal("cache_control" in (bodies[2] || {}), false);
    assert.deepEqual(bodies[2]?.plugins, [{id: "web", max_results: 5}]);
    assert.equal(messages.at(-1), "Searched without cache_control.");
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient persists private Beam reasoning across reload, replays only to Beam, quotes non-Beam turns, and hides it from UI and History", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-beam-continuity-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig(
    {
      key: "sk-or-test-key",
      models: [
        {model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek"},
        {model: "reflection/beam-1", displayName: "Beam 1"},
      ],
    },
    cfgPath,
  );

  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) {
      return sseResponse([{choices: [{delta: {content: "DeepSeek initial reply"}}]}]);
    }
    if (bodies.length === 2) {
      return sseResponse([
        {choices: [{delta: {reasoning: "Beam private step 1. "}}]},
        {choices: [{delta: {reasoning_content: "Beam private step 2."}}]},
        {choices: [{delta: {content: "Beam visible reply"}}]},
      ]);
    }
    if (bodies.length === 3) {
      return sseResponse([
        {choices: [{delta: {reasoning: "Beam follow-up thought"}}]},
        {choices: [{delta: {content: "Beam second reply"}}]},
      ]);
    }
    return sseResponse([{choices: [{delta: {content: "Back on DeepSeek"}}]}]);
  };

  const client1 = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  const emittedDeltas: string[] = [];
  const emittedMessages: string[] = [];

  try {
    await client1.connect();
    client1.on("delta", (delta: string) => emittedDeltas.push(delta));
    client1.on("message", (_id: string, text: string) => emittedMessages.push(text));

    // Turn 1: non-Beam model
    let done = new Promise<void>((resolve) => client1.once("done", resolve));
    await client1.send("Start on DeepSeek");
    await done;

    // Switch to Beam mid-conversation -> Turn 2
    await client1.selectModel("reflection/beam-1");
    done = new Promise<void>((resolve) => client1.once("done", resolve));
    await client1.send("Continue on Beam");
    await done;

    // Verify Turn 2 quoted the earlier non-Beam turn into user context
    const turn2Messages = bodies[1]?.messages as Array<Record<string, unknown>>;
    assert.equal(turn2Messages.length, 2);
    assert.equal(
      turn2Messages[1]?.content,
      "[Earlier conversation, supplied as context only:\nUser: Start on DeepSeek\n\nAssistant: DeepSeek initial reply\nEnd of earlier conversation.]\n\nContinue on Beam",
    );
    assert.deepEqual(bodies[1]?.reasoning, {effort: "low", exclude: false});

    // Verify private reasoning was never emitted to Transcript UI or History preview
    assert.doesNotMatch(emittedDeltas.join(""), /Beam private step/);
    assert.doesNotMatch(emittedMessages.join("\n"), /Beam private step/);
    const history = await client1.listHistory();
    assert.equal(history.length, 1);
    assert.doesNotMatch(history[0]?.preview || "", /Beam private step/);
    assert.equal(history[0]?.preview, "Beam visible reply");
  } finally {
    await client1.close();
  }

  // Reconnect a fresh ChatClient from disk and verify reasoning persisted on disk,
  // is stripped from ReadyState.messages, replayed on Beam Turn 3, and excluded on non-Beam Turn 4.
  const client2 = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
  });

  try {
    const ready = await client2.connect();
    assert.equal(ready.messages.length, 4);
    for (const msg of ready.messages) {
      assert.equal("reasoning" in msg, false);
    }

    // Check saved conversation file on disk contains persisted reasoning on assistant message
    const saved = await loadState(join(stateDir, "state.json"));
    assert.equal(saved?.messages[3]?.reasoning, "Beam private step 1. Beam private step 2.");

    // Turn 3: still on Beam -> replays persisted reasoning on Turn 2 assistant message
    let done = new Promise<void>((resolve) => client2.once("done", resolve));
    await client2.send("Follow up on Beam");
    await done;

    const turn3Messages = bodies[2]?.messages as Array<Record<string, unknown>>;
    assert.equal(turn3Messages.length, 4);
    assert.deepEqual(turn3Messages[2], {
      role: "assistant",
      content: "Beam visible reply",
      reasoning: "Beam private step 1. Beam private step 2.",
    });

    // Turn 4: switch back to non-Beam -> reasoning MUST NOT be sent
    const switched = await client2.selectModel("deepseek/deepseek-v4.1-flash");
    for (const msg of switched.messages) {
      assert.equal("reasoning" in msg, false);
    }
    done = new Promise<void>((resolve) => client2.once("done", resolve));
    await client2.send("Back to DeepSeek");
    await done;

    assert.deepEqual(bodies[3]?.reasoning, {effort: "low", exclude: true});
    const turn4Messages = bodies[3]?.messages as Array<Record<string, unknown>>;
    for (const msg of turn4Messages) {
      assert.equal("reasoning" in msg, false);
    }
  } finally {
    await client2.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient stages images, sends image-only message with auto-title, persists private attachments, and cleans up on delete", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-client-img-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const imgFile = join(stateDir, "shot.png");
  await writeFile(imgFile, Buffer.from("fake-png-file"));
  const badFile = join(stateDir, "notes.pdf");
  await writeFile(badFile, Buffer.from("fake-pdf"));

  const sentBodies: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    sentBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
    return sseResponse([{choices: [{delta: {content: "Nice screenshot!"}}]}]);
  };

  const fakeMagick = async (args: string[]) => {
    if (args[0] === "identify") return Buffer.from("800 600 False\n");
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
    magickRunner: fakeMagick,
  });

  try {
    await client.connect();
    const staged = await client.stageImageFiles([imgFile, badFile], 0);
    assert.equal(staged.accepted.length, 1);
    assert.equal(staged.accepted[0]?.mediaType, "image/png");
    assert.ok(staged.accepted[0]?.previewUrl.startsWith("data:image/png;base64,"));
    assert.equal(staged.notice, "Skipped 1 unsupported file.");

    let conversationId = "";
    client.once("conversation", (id: string) => {
      conversationId = id;
    });
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("", "u-img-1", "exec-img-1", [staged.accepted[0]!.id]);
    await done;

    assert.ok(conversationId);
    const history = await client.listHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0]?.title, "Image");

    // Verify attachment file is persisted with 0600 permissions under attachments/<conv-id>/<att-id>.png
    const attPath = join(stateDir, "attachments", conversationId, staged.accepted[0]!.fileName);
    assert.equal((await stat(attPath)).mode & 0o777, 0o600);

    // Verify OpenRouter received image_url data URL
    const sentMessages = sentBodies[0]?.messages as Array<{role: string; content: unknown}>;
    const userParts = sentMessages[1]?.content as Array<Record<string, unknown>>;
    assert.equal(userParts.length, 1);
    assert.equal(userParts[0]?.type, "image_url");

    // Deleting conversation cleans up attachment directory
    await client.deleteConversation(conversationId);
    await assert.rejects(stat(join(stateDir, "attachments", conversationId)), {code: "ENOENT"});
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("vision-unsupported HTTP 400 error allows switching to a vision-capable model and clicking Retry without re-attaching", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-vision-retry-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig(
    {
      key: "sk-or-test-key",
      models: [
        {model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash"},
        {model: "google/gemma-4-26b-a4b-it", displayName: "Gemma 4 26B A4B"},
      ],
    },
    cfgPath,
  );

  const imgFile = join(stateDir, "photo.jpg");
  await writeFile(imgFile, Buffer.from("fake-jpg"));

  const modelsRequested: string[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as {
      model: string;
      messages: Array<{role: string; content: unknown}>;
    };
    modelsRequested.push(body.model);
    if (body.model === "deepseek/deepseek-v4.1-flash") {
      return new Response(
        JSON.stringify({error: {message: "No endpoints found that support image input"}}),
        {status: 400, headers: {"Content-Type": "application/json"}},
      );
    }
    // Verify image is still present on Retry!
    const userContent = body.messages[1]?.content;
    assert.ok(Array.isArray(userContent));
    assert.ok(userContent.some((p: Record<string, unknown>) => p.type === "image_url"));
    return sseResponse([{choices: [{delta: {content: "I can see the photo now!"}}]}]);
  };

  const fakeMagick = async (args: string[]) => {
    if (args[0] === "identify") return Buffer.from("400 300 True\n");
    return Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
    magickRunner: fakeMagick,
  });

  try {
    await client.connect();
    const staged = await client.stageImageFiles([imgFile], 0);
    const failedError = new Promise<Error>((resolve) => client.once("error", resolve));

    await client.send("Describe this", "u-v1", "exec-v1", [staged.accepted[0]!.id]);
    const err = await failedError;
    assert.ok(err instanceof OpenRouterError);
    assert.equal(err.isVisionUnsupported, true);
    assert.match(err.message, /switch to a vision-capable OpenRouter model and click Retry/i);

    // Switch to vision-capable model and Retry without re-attaching
    await client.selectModel("google/gemma-4-26b-a4b-it");
    const messages: string[] = [];
    client.on("message", (_id: string, text: string) => messages.push(text));
    const done = new Promise<void>((resolve) => client.once("done", resolve));

    await client.retry("u-v1", "exec-v2");
    await done;

    assert.deepEqual(modelsRequested, ["deepseek/deepseek-v4.1-flash", "google/gemma-4-26b-a4b-it"]);
    assert.equal(messages.at(-1), "I can see the photo now!");
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient.pasteClipboardImage stages raw PNG, text/uri-list files, and falls back for plain text", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-client-paste-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const imgFile = join(stateDir, "dropped.png");
  const badFile = join(stateDir, "readme.txt");
  await writeFile(imgFile, Buffer.from("fake-png"));
  await writeFile(badFile, Buffer.from("text"));

  let clipboardMode: "png" | "uri" | "text" = "png";
  const fakeClipboard = async (_command: "wl-paste" | "wl-copy", args: string[]) => {
    if (args.includes("--list-types")) {
      if (clipboardMode === "png") return Buffer.from("image/png\ntext/plain\n");
      if (clipboardMode === "uri") return Buffer.from("text/uri-list\n");
      return Buffer.from("text/plain;charset=utf-8\n");
    }
    if (args.includes("image/png")) {
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    }
    if (args.includes("text/uri-list")) {
      return Buffer.from(`file://${imgFile}\nfile://${badFile}\n`);
    }
    return Buffer.alloc(0);
  };

  const fakeMagick = async (args: string[]) => {
    if (args[0] === "identify") return Buffer.from("320 240 False\n");
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x09, 0x08]);
  };

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    magickRunner: fakeMagick,
    clipboardRunner: fakeClipboard,
  });

  try {
    await client.connect();

    // 1. Raw PNG on clipboard
    clipboardMode = "png";
    const pngPaste = await client.pasteClipboardImage(0);
    assert.equal(pngPaste.hasImage, true);
    assert.equal(pngPaste.accepted.length, 1);
    assert.equal(pngPaste.accepted[0]?.mediaType, "image/png");
    assert.ok(pngPaste.accepted[0]?.previewUrl.startsWith("data:image/png;base64,"));
    assert.equal(pngPaste.notice, null);

    // 2. text/uri-list with one valid image + one unsupported file
    clipboardMode = "uri";
    const uriPaste = await client.pasteClipboardImage(1);
    assert.equal(uriPaste.hasImage, true);
    assert.equal(uriPaste.accepted.length, 1);
    assert.equal(uriPaste.notice, "Skipped 1 unsupported file.");

    // 3. Plain text on clipboard -> hasImage: false so Composer falls through to normal text paste
    clipboardMode = "text";
    const textPaste = await client.pasteClipboardImage(0);
    assert.equal(textPaste.hasImage, false);
    assert.deepEqual(textPaste.accepted, []);
    assert.equal(textPaste.notice, null);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("ChatClient.copyImageToClipboard copies saved attachment via wl-copy and readyState hydrates file previewUrl", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-client-copyimg-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const imgFile = join(stateDir, "chart.png");
  await writeFile(imgFile, Buffer.from("fake-png"));
  const encodedBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xde, 0xad, 0xbe, 0xef]);

  const copiedCalls: Array<{command: string; args: string[]; stdin?: Buffer}> = [];
  const fakeClipboard = async (command: "wl-paste" | "wl-copy", args: string[], stdin?: Buffer) => {
    copiedCalls.push({command, args, stdin});
    return Buffer.alloc(0);
  };
  const fakeMagick = async (args: string[]) => {
    if (args[0] === "identify") return Buffer.from("400 300 False\n");
    return encodedBytes;
  };
  const fakeFetch: typeof fetch = async () =>
    sseResponse([{choices: [{delta: {content: "Looks good."}}]}]);

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
    magickRunner: fakeMagick,
    clipboardRunner: fakeClipboard,
  });

  try {
    await client.connect();
    const staged = await client.stageImageFiles([imgFile], 0);
    const attachmentId = staged.accepted[0]!.id;
    let conversationId = "";
    client.once("conversation", (id: string) => {
      conversationId = id;
    });
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("", "u-copy-1", "exec-copy-1", [attachmentId]);
    await done;

    // Reopen conversation and verify readyState hydrates previewUrl as file:// URL
    const reopened = await client.openConversation(conversationId);
    const savedAtt = reopened.messages[0]?.attachments?.[0];
    assert.ok(savedAtt);
    assert.ok(savedAtt.previewUrl?.startsWith("file://"));
    assert.ok(savedAtt.previewUrl?.endsWith(savedAtt.fileName));

    // Copy saved image to Wayland clipboard
    const copyRes = await client.copyImageToClipboard(attachmentId);
    assert.equal(copyRes.copied, true);
    assert.equal(copyRes.notice, "Image copied");
    assert.equal(copiedCalls.length, 1);
    assert.equal(copiedCalls[0]?.command, "wl-copy");
    assert.deepEqual(copiedCalls[0]?.args, ["--type", "image/png"]);
    assert.deepEqual(copiedCalls[0]?.stdin, encodedBytes);

    // Missing attachment returns non-blocking unavailable notice
    const missingRes = await client.copyImageToClipboard("nonexistent-att");
    assert.equal(missingRes.copied, false);
    assert.match(missingRes.notice, /unavailable/i);
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});

test("Missing magick or wl-clipboard degrades gracefully with non-blocking notices while text chat works", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "omachatgpt-client-missing-bins-"));
  process.env.OMACHATGPT_STATE_DIR = stateDir;
  const cfgPath = join(stateDir, "openrouter.json");
  await saveOpenRouterConfig({key: "sk-or-test-key"}, cfgPath);

  const imgFile = join(stateDir, "photo.png");
  await writeFile(imgFile, Buffer.from("fake-png"));

  const enoentMagick = async () => {
    const err = new Error("spawn magick ENOENT") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  };
  const enoentClipboard = async (command: "wl-paste" | "wl-copy") => {
    const err = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  };
  const fakeFetch: typeof fetch = async () =>
    sseResponse([{choices: [{delta: {content: "Text chat still works!"}}]}]);

  const client = new ChatClient({
    openRouterConfigPath: cfgPath,
    shortcutConfigPath: join(stateDir, "shortcut.json"),
    hyprBindingsPath: join(stateDir, "bindings.lua"),
    openRouterFetch: fakeFetch,
    magickRunner: enoentMagick,
    clipboardRunner: enoentClipboard,
  });

  try {
    await client.connect();

    // 1. Missing magick on stageImageFiles returns empty accepted + notice (does not throw)
    const staged = await client.stageImageFiles([imgFile], 0);
    assert.deepEqual(staged.accepted, []);
    assert.match(staged.notice || "", /imagemagick|magick/i);

    // 2. Missing wl-paste on pasteClipboardImage falls back cleanly with notice
    const pasted = await client.pasteClipboardImage(0);
    assert.equal(pasted.hasImage, false);
    assert.deepEqual(pasted.accepted, []);
    assert.match(pasted.notice || "", /wl-clipboard/i);

    // 3. Text chat continues working unaffected
    const replies: string[] = [];
    client.on("message", (_id: string, text: string) => replies.push(text));
    const done = new Promise<void>((resolve) => client.once("done", resolve));
    await client.send("Hello without images", "u-text-1", "exec-text-1");
    await done;
    assert.equal(replies.at(-1), "Text chat still works!");
  } finally {
    await client.close();
    delete process.env.OMACHATGPT_STATE_DIR;
  }
});
