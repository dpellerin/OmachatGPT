import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {ChatClient} from "../src/client.js";
import {saveOpenRouterConfig} from "../src/openrouter.js";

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
    assert.equal(persisted.model, "deepseek/deepseek-v4.1-flash");
    assert.equal("codexSyncedCount" in persisted, false);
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
