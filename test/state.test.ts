import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, readdir, readFile, stat, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {
  attachmentsDir,
  attachmentFilePath,
  clearAllConversations,
  conversationTitle,
  conversationsDir,
  deleteConversation,
  friendlyError,
  isValidAttachmentId,
  isValidConversationId,
  latestMessagePreview,
  loadAttachmentData,
  loadConversation,
  loadConversations,
  loadState,
  pruneExpiredConversations,
  saveActiveConversation,
  saveAttachment,
  saveBlankActiveState,
  STATE_VERSION,
} from "../src/state.js";

test("v4 state round trips active conversation with 0600 files and 0700 directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-state-v4-"));
  const stateFile = join(root, "nested", "state.json");
  const now = "2026-12-07T01:00:00.000Z";

  await saveActiveConversation(
    {
      id: "conv-123",
      title: "Hello world",
      createdAt: now,
      updatedAt: now,
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{id: "m1", role: "user", text: "Hi"}],
    },
    stateFile,
  );

  const loaded = await loadState(stateFile);
  assert.equal(loaded?.version, STATE_VERSION);
  assert.equal(STATE_VERSION, 4);
  assert.equal(loaded?.conversationId, "conv-123");
  assert.equal(loaded?.title, "Hello world");
  assert.equal(loaded?.model, "deepseek/deepseek-v4.1-flash");
  assert.equal(loaded?.retention, "30d");
  assert.deepEqual(loaded?.messages, [{id: "m1", role: "user", text: "Hi"}]);

  const convDir = conversationsDir(stateFile);
  const convFile = join(convDir, "conv-123.json");
  assert.equal((await stat(join(root, "nested"))).mode & 0o777, 0o700);
  assert.equal((await stat(convDir)).mode & 0o777, 0o700);
  assert.equal((await stat(stateFile)).mode & 0o777, 0o600);
  assert.equal((await stat(convFile)).mode & 0o777, 0o600);

  const rawState = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, unknown>;
  assert.equal(rawState.version, 4);
  assert.equal(rawState.activeConversationId, "conv-123");
  assert.equal(rawState.retention, "30d");
  assert.equal("messages" in rawState, false);
});

test("blank active state persists selected model without creating conversation files", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-blank-"));
  const stateFile = join(root, "state.json");

  await saveBlankActiveState("moonshotai/kimi-k3", stateFile);
  const loaded = await loadState(stateFile);
  assert.equal(loaded?.version, 4);
  assert.equal(loaded?.conversationId, null);
  assert.equal(loaded?.model, "moonshotai/kimi-k3");
  assert.deepEqual(loaded?.messages, []);
  assert.deepEqual(await loadConversations(stateFile), []);
});

test("conversation ID validation blocks path traversal", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-traversal-"));
  const stateFile = join(root, "state.json");

  for (const badId of ["", "../escape", "sub/dir", "sub\\dir", ".hidden", ".."]) {
    assert.equal(isValidConversationId(badId), false);
    assert.equal(await loadConversation(badId, stateFile), null);
    await assert.rejects(
      saveActiveConversation(
        {
          id: badId,
          title: "Bad",
          createdAt: "2026-12-07T01:00:00.000Z",
          updatedAt: "2026-12-07T01:00:00.000Z",
          model: "deepseek/deepseek-v4.1-flash",
          messages: [{id: "m1", role: "user", text: "Hi"}],
        },
        stateFile,
      ),
      /invalid conversation/i,
    );
  }
  assert.equal(isValidConversationId("conv-abc-123"), true);
});

test("v3 state with non-OpenRouter model and Codex metadata migrates losslessly to v4", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-migrate-v3-"));
  const stateFile = join(root, "state.json");
  const updatedAt = "2026-12-06T12:00:00.000Z";

  await writeFile(
    stateFile,
    JSON.stringify({
      version: 3,
      threadId: "legacy-codex-thread",
      model: "gpt-6-luna",
      updatedAt,
      codexSyncedCount: 2,
      messages: [
        {id: "u1", role: "user", text: "Please help me explain https://example.com **quantum** tunneling!"},
        {id: "a1", role: "assistant", text: "Quantum tunneling is..."},
      ],
    }),
  );

  const loaded = await loadState(stateFile);
  assert.ok(loaded);
  assert.equal(loaded.version, 4);
  assert.ok(loaded.conversationId);
  assert.equal(loaded.model, "deepseek/deepseek-v4.1-flash");
  assert.equal(loaded.title, "Explain quantum tunneling");
  assert.equal(loaded.messages.length, 2);

  const rawState = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, unknown>;
  assert.equal(rawState.version, 4);
  assert.equal(rawState.activeConversationId, loaded.conversationId);
  assert.equal("threadId" in rawState, false);
  assert.equal("codexSyncedCount" in rawState, false);
  assert.equal("messages" in rawState, false);

  const convFiles = await readdir(conversationsDir(stateFile));
  assert.deepEqual(convFiles, [`${loaded.conversationId}.json`]);
  assert.equal((await stat(join(conversationsDir(stateFile), `${loaded.conversationId}.json`))).mode & 0o777, 0o600);
});

test("empty v3 state migrates to blank v4 state without creating a conversation file", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-migrate-empty-"));
  const stateFile = join(root, "state.json");

  await writeFile(
    stateFile,
    JSON.stringify({
      version: 3,
      threadId: "empty-thread",
      model: "moonshotai/kimi-k3",
      updatedAt: "2026-12-06T12:00:00.000Z",
      messages: [],
    }),
  );

  const loaded = await loadState(stateFile);
  assert.ok(loaded);
  assert.equal(loaded.version, 4);
  assert.equal(loaded.conversationId, null);
  assert.equal(loaded.model, "moonshotai/kimi-k3");
  assert.deepEqual(loaded.messages, []);
  assert.deepEqual(await loadConversations(stateFile), []);
});

test("conversationTitle strips URLs, markdown syntax, and polite prefixes", () => {
  assert.equal(
    conversationTitle("Hey, could you please tell me about https://openrouter.ai `prompt` **caching**?"),
    "About prompt caching",
  );
  assert.equal(conversationTitle("https://example.com   "), "New chat");
  assert.equal(conversationTitle("Please help me fix my Hyprland config!"), "Fix my Hyprland config");
});

test("loadConversations sorts newest first and deleteConversation clears active pointer", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-history-crud-"));
  const stateFile = join(root, "state.json");

  await saveActiveConversation(
    {
      id: "older",
      title: "Older chat",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{id: "u1", role: "user", text: "First"}],
    },
    stateFile,
  );
  await saveActiveConversation(
    {
      id: "newer",
      title: "Newer chat",
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:00:00.000Z",
      model: "moonshotai/kimi-k3",
      messages: [{id: "u2", role: "user", text: "Second"}],
    },
    stateFile,
  );

  const list = await loadConversations(stateFile);
  assert.deepEqual(list.map((c) => c.id), ["newer", "older"]);

  const deleted = await deleteConversation("newer", stateFile);
  assert.equal(deleted.removed, true);
  assert.equal(deleted.removedActive, true);

  const after = await loadState(stateFile);
  assert.equal(after?.conversationId, null);
  assert.deepEqual((await loadConversations(stateFile)).map((c) => c.id), ["older"]);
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

test("saveAttachment stores private 0600 files in 0700 dirs and blocks path traversal", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-att-"));
  const stateFile = join(root, "state.json");
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);

  const saved = await saveAttachment(
    {
      id: "att-1",
      mediaType: "image/png",
      width: 640,
      height: 480,
      byteSize: payload.length,
      fileName: "att-1.png",
      data: payload,
    },
    "conv-1",
    stateFile,
  );

  assert.deepEqual(saved, {
    id: "att-1",
    mediaType: "image/png",
    width: 640,
    height: 480,
    byteSize: payload.length,
    fileName: "att-1.png",
  });

  const filePath = attachmentFilePath("conv-1", saved, stateFile);
  assert.equal(filePath, join(attachmentsDir(stateFile), "conv-1", "att-1.png"));
  assert.equal((await stat(attachmentsDir(stateFile))).mode & 0o777, 0o700);
  assert.equal((await stat(join(attachmentsDir(stateFile), "conv-1"))).mode & 0o777, 0o700);
  assert.equal((await stat(filePath!)).mode & 0o777, 0o600);

  const loaded = await loadAttachmentData("conv-1", saved, stateFile);
  assert.deepEqual(loaded, payload);

  for (const badId of ["", "../escape", "a/b", "a\\b", ".hidden", ".."]) {
    assert.equal(isValidAttachmentId(badId), false);
    assert.equal(attachmentFilePath("conv-1", {...saved, id: badId}, stateFile), null);
    assert.equal(attachmentFilePath(badId, saved, stateFile), null);
    await assert.rejects(
      saveAttachment({...saved, id: badId, data: payload}, "conv-1", stateFile),
      /invalid attachment/i,
    );
    await assert.rejects(
      saveAttachment({...saved, data: payload}, badId, stateFile),
      /invalid attachment/i,
    );
  }
});

test("conversation JSON persists lightweight attachment metadata and auto-titles image-only messages", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-att-meta-"));
  const stateFile = join(root, "state.json");
  const now = "2026-12-07T01:00:00.000Z";

  assert.equal(conversationTitle("", 1), "Image");
  assert.equal(conversationTitle("   ", 3), "3 images");
  assert.equal(conversationTitle("Check this", 2), "Check this");

  const meta = {
    id: "img-1",
    mediaType: "image/jpeg",
    width: 800,
    height: 600,
    byteSize: 1234,
    fileName: "img-1.jpg",
  };
  await saveActiveConversation(
    {
      id: "conv-img",
      title: "",
      createdAt: now,
      updatedAt: now,
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{id: "u1", role: "user", text: "", attachments: [meta]}],
    },
    stateFile,
  );

  const loaded = await loadConversation("conv-img", stateFile);
  assert.equal(loaded?.title, "Image");
  assert.deepEqual(loaded?.messages[0]?.attachments, [meta]);
  assert.equal(latestMessagePreview(loaded!.messages), "Image");

  const rawJson = await readFile(join(conversationsDir(stateFile), "conv-img.json"), "utf8");
  assert.equal(rawJson.includes("base64"), false);
});

test("deleteConversation, pruneExpiredConversations, and clearAllConversations clean up attachment directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "omachatgpt-att-cleanup-"));
  const stateFile = join(root, "state.json");

  const seed = async (id: string, updatedAt: string) => {
    const meta = await saveAttachment(
      {
        id: `att-${id}`,
        mediaType: "image/jpeg",
        width: 100,
        height: 100,
        byteSize: 4,
        fileName: `att-${id}.jpg`,
        data: Buffer.from([1, 2, 3, 4]),
      },
      id,
      stateFile,
    );
    await saveActiveConversation(
      {
        id,
        title: `Chat ${id}`,
        createdAt: updatedAt,
        updatedAt,
        model: "deepseek/deepseek-v4.1-flash",
        messages: [{id: `u-${id}`, role: "user", text: "", attachments: [meta]}],
      },
      stateFile,
    );
  };

  await seed("conv-delete", "2026-12-07T01:00:00.000Z");
  await seed("conv-expired", "2026-10-01T01:00:00.000Z");
  await seed("conv-fresh", "2026-12-06T01:00:00.000Z");

  // 1. Delete single conversation
  await deleteConversation("conv-delete", stateFile);
  await assert.rejects(stat(join(attachmentsDir(stateFile), "conv-delete")), {code: "ENOENT"});
  assert.ok(await stat(join(attachmentsDir(stateFile), "conv-expired")));

  // 2. Prune expired (30d relative to 2026-12-07)
  const pruned = await pruneExpiredConversations("30d", stateFile, new Date("2026-12-07T12:00:00.000Z"));
  assert.deepEqual(pruned.removedConversationIds, ["conv-expired"]);
  await assert.rejects(stat(join(attachmentsDir(stateFile), "conv-expired")), {code: "ENOENT"});
  assert.ok(await stat(join(attachmentsDir(stateFile), "conv-fresh")));

  // 3. Clear all conversations
  const cleared = await clearAllConversations(stateFile);
  assert.equal(cleared.removedCount, 1);
  assert.equal(cleared.clearedActiveConversation, true);
  await assert.rejects(stat(join(attachmentsDir(stateFile), "conv-fresh")), {code: "ENOENT"});
  assert.deepEqual(await loadConversations(stateFile), []);
});
