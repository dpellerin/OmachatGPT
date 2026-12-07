#!/usr/bin/env node
import {randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {performance} from "node:perf_hooks";
import {ChatClient, type ReadyState} from "./client.js";
import {OpenRouterError} from "./openrouter.js";
import {friendlyError} from "./state.js";
import type {ErrorDetails, HistoryRetention} from "./types.js";

type BridgeCommand =
  | {type: "send"; text?: string; itemId?: string; executionId?: string; attachmentIds?: string[]}
  | {type: "retry"; itemId?: string; executionId?: string}
  | {type: "stageImageFiles"; paths?: string[]; existingCount?: number}
  | {type: "pasteClipboardImage"; existingCount?: number}
  | {type: "copyImageToClipboard"; attachmentId?: string; conversationId?: string}
  | {type: "discardStagedImage"; attachmentId?: string}
  | {type: "newChat"}
  | {type: "selectModel"; model?: string}
  | {type: "listHistory"}
  | {type: "searchHistory"; query?: string}
  | {type: "openConversation"; conversationId?: string}
  | {type: "deleteConversation"; conversationId?: string}
  | {type: "previewRetentionPrune"; retention?: string}
  | {type: "setRetention"; retention?: string}
  | {type: "clearHistory"}
  | {type: "reloadConfig"}
  | {type: "saveOpenRouterConfig"; key?: string; models?: Array<{model: string; displayName?: string}> | string}
  | {type: "saveShortcut"; shortcut?: string}
  | {type: "interrupt"; executionId?: string}
  | {type: "close"};

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function extractDetails(error: unknown): ErrorDetails | undefined {
  if (error instanceof OpenRouterError) return error.details;
  if (error && typeof error === "object" && "details" in error) {
    const details = (error as {details?: unknown}).details;
    if (details && typeof details === "object" && typeof (details as ErrorDetails).summary === "string") {
      return details as ErrorDetails;
    }
  }
  return undefined;
}

function emitReady(
  ready: ReadyState,
  notice: string,
  extra: Record<string, unknown> = {},
): void {
  emit({
    type: "ready",
    conversationId: ready.conversationId,
    messages: ready.messages,
    notice,
    model: ready.model,
    retention: ready.retention,
    reasoningEffort: ready.reasoningEffort,
    models: ready.models,
    openRouterConfigured: ready.openRouterConfigured,
    openRouterKey: ready.openRouterKey,
    openRouterModels: ready.openRouterModels,
    defaultOpenRouterModels: ready.defaultOpenRouterModels,
    shortcutBind: ready.shortcutBind,
    shortcutLabel: ready.shortcutLabel,
    ...extra,
  });
}

const client = new ChatClient();
let turnStartedAt = 0;
let firstTokenSeen = false;
let activeExecutionId: string | null = null;
let pendingDelta = "";
let pendingItemId = "";
let pendingExecutionId = "";
let deltaTimer: NodeJS.Timeout | null = null;

function metric(name: string, startedAt: number, executionId?: string): void {
  if (startedAt <= 0) return;
  emit({
    type: "metric",
    name,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    ...(executionId ? {executionId} : {}),
  });
}

function clearPendingDelta(): void {
  if (deltaTimer) clearTimeout(deltaTimer);
  deltaTimer = null;
  pendingDelta = "";
  pendingItemId = "";
  pendingExecutionId = "";
}

function flushDelta(): void {
  if (deltaTimer) clearTimeout(deltaTimer);
  deltaTimer = null;
  if (!pendingDelta) return;
  if (pendingExecutionId && activeExecutionId && pendingExecutionId !== activeExecutionId) {
    clearPendingDelta();
    return;
  }
  if (!firstTokenSeen) {
    firstTokenSeen = true;
    metric("first-token", turnStartedAt, pendingExecutionId || undefined);
  }
  emit({
    type: "delta",
    delta: pendingDelta,
    itemId: pendingItemId,
    ...(pendingExecutionId ? {executionId: pendingExecutionId} : {}),
  });
  pendingDelta = "";
  pendingItemId = "";
  pendingExecutionId = "";
}

function isStaleExecution(executionId?: string): boolean {
  return Boolean(executionId && activeExecutionId && executionId !== activeExecutionId);
}

client.on("delta", (delta: string, itemId: string, executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  if ((pendingItemId && pendingItemId !== itemId) || (pendingExecutionId && executionId && pendingExecutionId !== executionId)) {
    flushDelta();
  }
  pendingItemId = itemId;
  pendingExecutionId = executionId || "";
  pendingDelta += delta;
  if (!deltaTimer) deltaTimer = setTimeout(flushDelta, 16);
});
client.on("message", (itemId: string, text: string, executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  flushDelta();
  emit({type: "message", itemId, text, ...(executionId ? {executionId} : {})});
});
client.on("replyPlaceholderRemoved", (itemId: string, executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  clearPendingDelta();
  emit({type: "replyPlaceholderRemoved", itemId, ...(executionId ? {executionId} : {})});
});
client.on("done", (executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  flushDelta();
  metric("response", turnStartedAt, executionId);
  if (!executionId || executionId === activeExecutionId) {
    activeExecutionId = null;
  }
  emit({type: "done", ...(executionId ? {executionId} : {})});
});
client.on("searching", (executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  emit({type: "searching", ...(executionId ? {executionId} : {})});
});
client.on("model", (model: string) => emit({type: "activeModel", model}));
client.on("conversation", (conversationId: string) => emit({type: "conversation", conversationId}));
client.on("error", (error: Error, executionId?: string) => {
  if (isStaleExecution(executionId)) return;
  flushDelta();
  if (!client.busy && (!executionId || executionId === activeExecutionId)) {
    activeExecutionId = null;
  }
  const errorDetails = extractDetails(error);
  emit({
    type: "error",
    message: friendlyError(error),
    busy: client.busy,
    ...(executionId ? {executionId} : {}),
    ...(errorDetails ? {errorDetails} : {}),
  });
});
client.on("fatal", (error: Error) => {
  flushDelta();
  const errorDetails = extractDetails(error);
  emit({type: "fatal", message: friendlyError(error), ...(errorDetails ? {errorDetails} : {})});
});

async function handle(command: BridgeCommand): Promise<void> {
  if (command.type === "send") {
    const text = String(command.text || "").trim();
    const attachmentIds = Array.isArray(command.attachmentIds)
      ? command.attachmentIds.map((id) => String(id || "")).filter(Boolean)
      : [];
    if (text || attachmentIds.length > 0) {
      const executionId = command.executionId ? String(command.executionId) : randomUUID();
      const itemId = command.itemId ? String(command.itemId) : randomUUID();
      activeExecutionId = executionId;
      turnStartedAt = performance.now();
      firstTokenSeen = false;
      try {
        await client.send(text, itemId, executionId, attachmentIds);
      } catch (error) {
        if (activeExecutionId === executionId) activeExecutionId = null;
        throw error;
      }
    }
    return;
  }
  if (command.type === "stageImageFiles") {
    const rawPaths = Array.isArray(command.paths)
      ? command.paths
          .map((p) => String(p || "").trim())
          .filter(Boolean)
          .map((p) => (p.startsWith("file://") ? decodeURIComponent(p.replace(/^file:\/\//, "")) : p))
      : [];
    const existingCount = typeof command.existingCount === "number" ? command.existingCount : 0;
    const result = await client.stageImageFiles(rawPaths, existingCount);
    emit({
      type: "imagesStaged",
      attachments: result.accepted,
      ...(result.notice ? {notice: result.notice} : {}),
    });
    return;
  }
  if (command.type === "pasteClipboardImage") {
    const existingCount = typeof command.existingCount === "number" ? command.existingCount : 0;
    const result = await client.pasteClipboardImage(existingCount);
    emit({
      type: "clipboardPasteResult",
      hasImage: result.hasImage,
      attachments: result.accepted,
      ...(result.notice ? {notice: result.notice} : {}),
    });
    return;
  }
  if (command.type === "copyImageToClipboard") {
    const attachmentId = String(command.attachmentId || "").trim();
    const conversationId = command.conversationId ? String(command.conversationId) : undefined;
    const result = await client.copyImageToClipboard(attachmentId, conversationId);
    emit({
      type: "imageCopied",
      copied: result.copied,
      notice: result.notice,
    });
    return;
  }
  if (command.type === "discardStagedImage") {
    const id = String(command.attachmentId || "").trim();
    if (id) client.discardStagedImage(id);
    return;
  }
  if (command.type === "retry") {
    const executionId = command.executionId ? String(command.executionId) : randomUUID();
    const itemId = command.itemId ? String(command.itemId) : undefined;
    activeExecutionId = executionId;
    turnStartedAt = performance.now();
    firstTokenSeen = false;
    try {
      await client.retry(itemId, executionId);
    } catch (error) {
      if (activeExecutionId === executionId) activeExecutionId = null;
      throw error;
    }
    return;
  }
  if (command.type === "newChat") {
    const ready = await client.newChat();
    emitReady(
      ready,
      ready.openRouterConfigured ? "New chat" : "Add an OpenRouter API key in Settings to start chatting.",
    );
    return;
  }
  if (command.type === "selectModel") {
    const ready = await client.selectModel(String(command.model || ""));
    emit({type: "modelSelected", model: ready.model});
    return;
  }
  if (command.type === "listHistory") {
    const history = await client.listHistory();
    emit({type: "history", history, query: ""});
    return;
  }
  if (command.type === "searchHistory") {
    const query = String(command.query || "");
    const history = await client.searchHistory(query);
    emit({type: "history", history, query});
    return;
  }
  if (command.type === "previewRetentionPrune") {
    const preview = await client.previewRetentionPrune(String(command.retention || "") as HistoryRetention);
    emit({
      type: "retentionPreview",
      retention: preview.retention,
      pruneCount: preview.pruneCount,
      isShorter: preview.isShorter,
      totalCount: preview.totalCount,
    });
    return;
  }
  if (command.type === "setRetention") {
    const result = await client.setRetention(String(command.retention || "") as HistoryRetention);
    if (result.clearedActiveConversation && result.readyState) {
      emitReady(
        result.readyState,
        result.readyState.openRouterConfigured
          ? "New chat"
          : "Add an OpenRouter API key in Settings to start chatting.",
        {clearedActiveConversation: true},
      );
    }
    emit({
      type: "retentionUpdated",
      retention: result.retention,
      removedCount: result.removedCount,
      removedConversationIds: result.removedConversationIds,
      clearedActiveConversation: result.clearedActiveConversation,
      history: result.history,
    });
    return;
  }
  if (command.type === "clearHistory") {
    const result = await client.clearHistory();
    emitReady(
      result.readyState,
      result.readyState.openRouterConfigured
        ? "New chat"
        : "Add an OpenRouter API key in Settings to start chatting.",
      {clearedActiveConversation: true},
    );
    emit({
      type: "historyCleared",
      removedCount: result.removedCount,
      removedConversationIds: result.removedConversationIds,
      history: result.history,
    });
    return;
  }
  if (command.type === "openConversation") {
    const ready = await client.openConversation(String(command.conversationId || ""));
    emitReady(
      ready,
      ready.openRouterConfigured ? "Ready" : "Add an OpenRouter API key in Settings to start chatting.",
    );
    return;
  }
  if (command.type === "deleteConversation") {
    const id = String(command.conversationId || "");
    const result = await client.deleteConversation(id);
    if (result.clearedActiveConversation && result.readyState) {
      emitReady(
        result.readyState,
        result.readyState.openRouterConfigured
          ? "New chat"
          : "Add an OpenRouter API key in Settings to start chatting.",
        {clearedActiveConversation: true},
      );
    }
    emit({
      type: "history",
      history: result.history,
      removedConversationId: id,
      clearedActiveConversation: result.clearedActiveConversation,
    });
    return;
  }
  if (command.type === "reloadConfig") {
    const ready = await client.reloadOpenRouter();
    emit({
      type: "modelsUpdated",
      model: ready.model,
      models: ready.models,
      openRouterConfigured: ready.openRouterConfigured,
      openRouterKey: ready.openRouterKey,
      openRouterModels: ready.openRouterModels,
      defaultOpenRouterModels: ready.defaultOpenRouterModels,
      shortcutBind: ready.shortcutBind,
      shortcutLabel: ready.shortcutLabel,
    });
    return;
  }
  if (command.type === "saveOpenRouterConfig") {
    const ready = await client.saveOpenRouterSettings(String(command.key || ""), command.models);
    emit({
      type: "modelsUpdated",
      model: ready.model,
      models: ready.models,
      openRouterConfigured: ready.openRouterConfigured,
      openRouterKey: ready.openRouterKey,
      openRouterModels: ready.openRouterModels,
      defaultOpenRouterModels: ready.defaultOpenRouterModels,
      shortcutBind: ready.shortcutBind,
      shortcutLabel: ready.shortcutLabel,
    });
    return;
  }
  if (command.type === "saveShortcut") {
    const ready = await client.saveShortcut(String(command.shortcut || ""));
    emit({
      type: "shortcutUpdated",
      shortcutBind: ready.shortcutBind,
      shortcutLabel: ready.shortcutLabel,
    });
    return;
  }
  if (command.type === "interrupt") {
    await client.interrupt(command.executionId ? String(command.executionId) : undefined);
    return;
  }
  if (command.type === "close") await shutdown("command");
}

let closing = false;
async function shutdown(reason: string): Promise<void> {
  if (closing) return;
  closing = true;
  flushDelta();
  if (process.env.OMACHATGPT_DEBUG) process.stderr.write(`bridge shutdown: ${reason}\n`);
  await client.close();
  process.exit(0);
}

const input = createInterface({input: process.stdin, crlfDelay: Infinity});
input.on("close", () => void shutdown("stdin EOF"));
input.on("line", (line) => {
  let command: BridgeCommand;
  try {
    command = JSON.parse(line) as BridgeCommand;
  } catch {
    emit({type: "error", message: "The chat interface sent an invalid request."});
    return;
  }
  void handle(command).catch((error: unknown) => {
    const errorDetails = extractDetails(error);
    emit({
      type: "error",
      message: friendlyError(error),
      busy: client.busy,
      ...(errorDetails ? {errorDetails} : {}),
    });
  });
});
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("uncaughtException", (error) => {
  emit({type: "fatal", message: friendlyError(error)});
  void shutdown("uncaughtException");
});
process.on("unhandledRejection", (error) => {
  emit({type: "fatal", message: friendlyError(error)});
  void shutdown("unhandledRejection");
});

try {
  const ready = await client.connect();
  emitReady(
    ready,
    !ready.openRouterConfigured
      ? "Add an OpenRouter API key in Settings to start chatting."
      : ready.resumed && ready.messages.length
        ? "Resumed previous chat"
        : "Ready",
  );
} catch (error) {
  const settings = client.getOpenRouterSettings();
  emit({
    type: "fatal",
    message: friendlyError(error),
    openRouterConfigured: settings.openRouterConfigured,
    openRouterKey: settings.openRouterKey,
    openRouterModels: settings.openRouterModels,
    defaultOpenRouterModels: settings.defaultOpenRouterModels,
    shortcutBind: settings.shortcutBind,
    shortcutLabel: settings.shortcutLabel,
  });
}
