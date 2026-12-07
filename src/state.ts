import {randomUUID} from "node:crypto";
import {chmod, mkdir, readdir, readFile, rename, rm, unlink, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {homedir} from "node:os";
import {DEFAULT_OPENROUTER_MODELS} from "./openrouter.js";
import type {
  ActiveStateRecord,
  ChatMessage,
  DraftImageAttachment,
  HistoryEntry,
  HistoryRetention,
  ImageAttachment,
  PersistedState,
  SavedConversation,
} from "./types.js";

export const STATE_VERSION = 4;
const LEGACY_STATE_VERSION = 3;
export const DEFAULT_RETENTION: HistoryRetention = "30d";
const VALID_RETENTIONS = new Set<HistoryRetention>(["7d", "30d", "90d", "1y", "forever"]);
const MAX_PREVIEW_LENGTH = 160;

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OMACHATGPT_STATE_DIR) return env.OMACHATGPT_STATE_DIR;
  if (env.SPEEDCHAT_STATE_DIR) return env.SPEEDCHAT_STATE_DIR;
  const root = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(root, "omachatgpt");
}

export function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), "state.json");
}

export function conversationsDir(path = statePath()): string {
  return join(dirname(path), "conversations");
}

export function attachmentsDir(path = statePath()): string {
  return join(dirname(path), "attachments");
}

export function isValidConversationId(id: string): boolean {
  return Boolean(
    id &&
      !id.includes("/") &&
      !id.includes("\\") &&
      !id.startsWith(".") &&
      id !== "..",
  );
}

export function isValidAttachmentId(id: string): boolean {
  return isValidConversationId(id);
}

export function attachmentFileName(attachment: Pick<ImageAttachment, "id" | "mediaType">): string {
  const ext = attachment.mediaType === "image/png" ? "png" : "jpg";
  return `${attachment.id}.${ext}`;
}

export function attachmentFilePath(
  conversationId: string,
  attachment: Pick<ImageAttachment, "id" | "mediaType">,
  path = statePath(),
): string | null {
  if (!isValidConversationId(conversationId) || !isValidAttachmentId(attachment.id)) {
    return null;
  }
  return join(attachmentsDir(path), conversationId, attachmentFileName(attachment));
}

export async function saveAttachment(
  attachment: DraftImageAttachment,
  conversationId: string,
  path = statePath(),
): Promise<ImageAttachment> {
  const destPath = attachmentFilePath(conversationId, attachment, path);
  if (!destPath) {
    throw new Error("Invalid attachment identifier.");
  }
  const rootDir = dirname(path);
  const attRoot = attachmentsDir(path);
  const convDir = dirname(destPath);
  await ensurePrivateDir(rootDir);
  await ensurePrivateDir(attRoot);
  await ensurePrivateDir(convDir);
  await writePrivateBufferAtomic(destPath, attachment.data);
  return {
    id: attachment.id,
    mediaType: attachment.mediaType,
    width: attachment.width,
    height: attachment.height,
    byteSize: attachment.data.length,
    fileName: attachmentFileName(attachment),
  };
}

export async function loadAttachmentData(
  conversationId: string,
  attachment: Pick<ImageAttachment, "id" | "mediaType">,
  path = statePath(),
): Promise<Buffer | null> {
  const filePath = attachmentFilePath(conversationId, attachment, path);
  if (!filePath) return null;
  try {
    return await readFile(filePath);
  } catch {
    return null;
  }
}

function conversationFilePath(id: string, path = statePath()): string | null {
  if (!isValidConversationId(id)) return null;
  return join(conversationsDir(path), `${id}.json`);
}

function isOpenRouterModel(model: string): boolean {
  return typeof model === "string" && model.includes("/");
}

function normalizeRetention(value: unknown): HistoryRetention {
  if (typeof value === "string" && VALID_RETENTIONS.has(value as HistoryRetention)) {
    return value as HistoryRetention;
  }
  return DEFAULT_RETENTION;
}

function parseAttachments(raw: unknown): ImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const parsed: ImageAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<ImageAttachment>;
    if (
      typeof candidate.id !== "string" ||
      !isValidAttachmentId(candidate.id) ||
      typeof candidate.mediaType !== "string" ||
      !candidate.mediaType ||
      typeof candidate.width !== "number" ||
      candidate.width <= 0 ||
      typeof candidate.height !== "number" ||
      candidate.height <= 0 ||
      typeof candidate.byteSize !== "number" ||
      candidate.byteSize < 0
    ) {
      continue;
    }
    parsed.push({
      id: candidate.id,
      mediaType: candidate.mediaType,
      width: candidate.width,
      height: candidate.height,
      byteSize: candidate.byteSize,
      fileName:
        typeof candidate.fileName === "string" && candidate.fileName
          ? candidate.fileName
          : attachmentFileName({id: candidate.id, mediaType: candidate.mediaType}),
    });
  }
  return parsed;
}

function parseMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is ChatMessage =>
      Boolean(
        m &&
          typeof m === "object" &&
          typeof (m as ChatMessage).id === "string" &&
          ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant") &&
          typeof (m as ChatMessage).text === "string",
      ))
    .map((m) => {
      const attachments = m.role === "user" ? parseAttachments(m.attachments) : [];
      return {
        id: m.id,
        role: m.role,
        text: m.text,
        ...(attachments.length > 0 ? {attachments} : {}),
        ...(m.role === "assistant" && typeof m.reasoning === "string" && m.reasoning.length > 0
          ? {reasoning: m.reasoning}
          : {}),
      };
    });
}

export function imageFallbackLabel(count: number): string {
  return count === 1 ? "Image" : `${count} images`;
}

export function conversationTitle(text: string, attachmentCount = 0): string {
  let title = text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[`#*_]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:hey[,!]?\s+|please\s+)?(?:can|could|would) you (?:please )?(?:help me |tell me |explain to me )?/i, "")
    .replace(/^(?:(?:please|help me)\s+)+/i, "")
    .replace(/[.!?]+$/, "");
  if (!title) {
    return attachmentCount > 0 ? imageFallbackLabel(attachmentCount) : "New chat";
  }
  const words = title.split(" ");
  title = words.slice(0, 10).join(" ");
  if (title.length > 72) title = title.slice(0, 69).replace(/\s+\S*$/, "") + "…";
  else if (words.length > 10) title += "…";
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function derivedTitle(messages: ChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  return firstUser ? conversationTitle(firstUser.text, firstUser.attachments?.length ?? 0) : "New chat";
}

export function latestMessagePreview(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    const collapsed = message.text.replace(/\s+/g, " ").trim();
    if (collapsed) {
      if (collapsed.length <= MAX_PREVIEW_LENGTH) return collapsed;
      const sliced = collapsed.slice(0, MAX_PREVIEW_LENGTH - 1);
      const trimmed = sliced.replace(/\s+\S*$/, "");
      return `${trimmed || sliced}…`;
    }
    const attachmentCount = message.attachments?.length ?? 0;
    if (attachmentCount > 0) {
      return imageFallbackLabel(attachmentCount);
    }
  }
  return "";
}

export function historyEntryFromConversation(conversation: SavedConversation): HistoryEntry {
  return {
    id: conversation.id,
    title: conversation.title,
    updatedAt: conversation.updatedAt,
    preview: latestMessagePreview(conversation.messages),
    model: conversation.model,
    messageCount: conversation.messages.length,
  };
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, {recursive: true, mode: 0o700});
  await chmod(dir, 0o700);
}

async function writePrivateBufferAtomic(filePath: string, data: Buffer): Promise<void> {
  const dir = dirname(filePath);
  await ensurePrivateDir(dir);
  const temporary = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(temporary, data, {mode: 0o600});
    await chmod(temporary, 0o600);
    await rename(temporary, filePath);
    await chmod(filePath, 0o600);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

async function writePrivateJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await writePrivateBufferAtomic(filePath, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, "utf8"));
}

async function readConversationFile(filePath: string): Promise<SavedConversation | null> {
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as Partial<SavedConversation>;
    if (
      typeof raw.id !== "string" ||
      !isValidConversationId(raw.id) ||
      typeof raw.model !== "string" ||
      !raw.model ||
      typeof raw.updatedAt !== "string" ||
      !raw.updatedAt
    ) {
      return null;
    }
    const messages = parseMessages(raw.messages);
    if (messages.length === 0) return null;
    const rawTitle = typeof raw.title === "string" ? raw.title.trim() : "";
    const title = rawTitle || derivedTitle(messages);
    const createdAt = typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : raw.updatedAt;
    return {
      id: raw.id,
      title,
      createdAt,
      updatedAt: raw.updatedAt,
      model: raw.model,
      messages,
    };
  } catch {
    return null;
  }
}

async function readActiveStateRecord(path = statePath()): Promise<ActiveStateRecord | null> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Partial<ActiveStateRecord>;
    if (raw.version !== STATE_VERSION || typeof raw.updatedAt !== "string" || !raw.updatedAt) {
      return null;
    }
    const activeConversationId =
      typeof raw.activeConversationId === "string" && isValidConversationId(raw.activeConversationId)
        ? raw.activeConversationId
        : null;
    return {
      version: STATE_VERSION,
      activeConversationId,
      model: typeof raw.model === "string" ? raw.model : "",
      retention: normalizeRetention(raw.retention),
      updatedAt: raw.updatedAt,
    };
  } catch {
    return null;
  }
}

async function migrateLegacyV3(
  raw: Record<string, unknown>,
  path: string,
  defaultModelSlug: string,
): Promise<PersistedState | null> {
  const rawModel = typeof raw.model === "string" ? raw.model.trim() : "";
  const model = isOpenRouterModel(rawModel) ? rawModel : defaultModelSlug;
  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : new Date().toISOString();
  const messages = parseMessages(raw.messages);

  if (messages.length === 0) {
    await saveBlankActiveState(model, path, DEFAULT_RETENTION, updatedAt);
    return {
      version: STATE_VERSION,
      conversationId: null,
      model,
      retention: DEFAULT_RETENTION,
      updatedAt,
      messages: [],
    };
  }

  const record: SavedConversation = {
    id: randomUUID(),
    title: derivedTitle(messages),
    createdAt: updatedAt,
    updatedAt,
    model,
    messages,
  };
  await saveActiveConversation(record, path, DEFAULT_RETENTION);
  return {
    version: STATE_VERSION,
    conversationId: record.id,
    title: record.title,
    createdAt: record.createdAt,
    model: record.model,
    retention: DEFAULT_RETENTION,
    updatedAt: record.updatedAt,
    messages: record.messages,
  };
}

export async function loadState(
  path = statePath(),
  defaultModelSlug = DEFAULT_OPENROUTER_MODELS[0]?.model || "deepseek/deepseek-v4.1-flash",
): Promise<PersistedState | null> {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }

  if (raw.version === LEGACY_STATE_VERSION) {
    return migrateLegacyV3(raw, path, defaultModelSlug);
  }
  if (raw.version !== STATE_VERSION || typeof raw.updatedAt !== "string" || !raw.updatedAt) {
    return null;
  }

  const retention = normalizeRetention(raw.retention);
  const rawModel = typeof raw.model === "string" ? raw.model : "";
  const activeId =
    typeof raw.activeConversationId === "string" && isValidConversationId(raw.activeConversationId)
      ? raw.activeConversationId
      : null;

  if (activeId) {
    const saved = await loadConversation(activeId, path);
    if (saved) {
      return {
        version: STATE_VERSION,
        conversationId: saved.id,
        title: saved.title,
        createdAt: saved.createdAt,
        model: isOpenRouterModel(rawModel) ? rawModel : saved.model,
        retention,
        updatedAt: saved.updatedAt,
        messages: saved.messages,
      };
    }
  }

  return {
    version: STATE_VERSION,
    conversationId: null,
    model: rawModel,
    retention,
    updatedAt: raw.updatedAt,
    messages: [],
  };
}

export async function saveActiveConversation(
  record: SavedConversation,
  path = statePath(),
  retention: HistoryRetention = DEFAULT_RETENTION,
): Promise<void> {
  const destPath = conversationFilePath(record.id, path);
  if (!destPath) {
    throw new Error("Invalid conversation identifier.");
  }
  if (record.messages.length === 0) {
    throw new Error("Cannot persist an empty conversation.");
  }
  const activeRecord: ActiveStateRecord = {
    version: STATE_VERSION,
    activeConversationId: record.id,
    model: record.model,
    retention,
    updatedAt: record.updatedAt,
  };
  await writePrivateJsonAtomic(destPath, record);
  await writePrivateJsonAtomic(path, activeRecord);
}

export async function setActiveConversation(
  record: SavedConversation,
  model: string,
  path = statePath(),
  retention: HistoryRetention = DEFAULT_RETENTION,
): Promise<void> {
  if (!isValidConversationId(record.id)) {
    throw new Error("Invalid conversation identifier.");
  }
  const activeRecord: ActiveStateRecord = {
    version: STATE_VERSION,
    activeConversationId: record.id,
    model,
    retention,
    updatedAt: record.updatedAt,
  };
  await writePrivateJsonAtomic(path, activeRecord);
}

export async function saveBlankActiveState(
  model: string,
  path = statePath(),
  retention: HistoryRetention = DEFAULT_RETENTION,
  updatedAt = new Date().toISOString(),
): Promise<void> {
  const activeRecord: ActiveStateRecord = {
    version: STATE_VERSION,
    activeConversationId: null,
    model,
    retention,
    updatedAt,
  };
  await writePrivateJsonAtomic(path, activeRecord);
}

export async function loadConversation(id: string, path = statePath()): Promise<SavedConversation | null> {
  const filePath = conversationFilePath(id, path);
  if (!filePath) return null;
  return readConversationFile(filePath);
}

export async function loadConversations(path = statePath()): Promise<SavedConversation[]> {
  const dir = conversationsDir(path);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return [];
  }
  const conversations: SavedConversation[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const record = await readConversationFile(join(dir, name));
    if (record) conversations.push(record);
  }
  conversations.sort((lhs, rhs) => {
    const lTime = Date.parse(lhs.updatedAt);
    const rTime = Date.parse(rhs.updatedAt);
    if (!Number.isNaN(lTime) && !Number.isNaN(rTime) && lTime !== rTime) {
      return rTime - lTime;
    }
    if (lhs.updatedAt !== rhs.updatedAt) {
      return lhs.updatedAt < rhs.updatedAt ? 1 : -1;
    }
    return lhs.id.localeCompare(rhs.id);
  });
  return conversations;
}

export async function deleteConversation(
  id: string,
  path = statePath(),
): Promise<{removed: boolean; removedActive: boolean}> {
  const filePath = conversationFilePath(id, path);
  if (!filePath) {
    return {removed: false, removedActive: false};
  }
  const active = await readActiveStateRecord(path);
  let removed = false;
  try {
    await unlink(filePath);
    removed = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await rm(join(attachmentsDir(path), id), {recursive: true, force: true}).catch(() => undefined);

  const removedActive = active?.activeConversationId === id;
  if (removedActive && active) {
    await saveBlankActiveState(active.model, path, active.retention);
  }
  return {removed, removedActive};
}

export function retentionDays(retention: HistoryRetention): number | null {
  switch (retention) {
    case "7d":
      return 7;
    case "30d":
      return 30;
    case "90d":
      return 90;
    case "1y":
      return 365;
    case "forever":
      return null;
  }
}

export function isConversationExpired(
  updatedAt: string,
  retention: HistoryRetention,
  now = new Date(),
): boolean {
  const days = retentionDays(retention);
  if (days === null) return false;
  const parsed = Date.parse(updatedAt);
  if (Number.isNaN(parsed)) return false;
  const cutoff = now.getTime() - days * 86_400_000;
  return parsed < cutoff;
}

export async function pruneExpiredConversations(
  retention: HistoryRetention,
  path = statePath(),
  now = new Date(),
): Promise<{removedCount: number; removedConversationIds: string[]; clearedActiveConversation: boolean}> {
  const days = retentionDays(retention);
  if (days === null) {
    return {removedCount: 0, removedConversationIds: [], clearedActiveConversation: false};
  }
  const conversations = await loadConversations(path);
  const active = await readActiveStateRecord(path);
  const removedConversationIds: string[] = [];
  let clearedActiveConversation = false;

  for (const conv of conversations) {
    if (!isConversationExpired(conv.updatedAt, retention, now)) continue;
    const filePath = conversationFilePath(conv.id, path);
    if (filePath) {
      await unlink(filePath).catch(() => undefined);
    }
    await rm(join(attachmentsDir(path), conv.id), {recursive: true, force: true}).catch(() => undefined);
    removedConversationIds.push(conv.id);
    if (active?.activeConversationId === conv.id) {
      clearedActiveConversation = true;
    }
  }

  if (clearedActiveConversation && active) {
    await saveBlankActiveState(active.model, path, retention);
  }
  return {
    removedCount: removedConversationIds.length,
    removedConversationIds,
    clearedActiveConversation,
  };
}

export async function clearAllConversations(
  path = statePath(),
): Promise<{removedCount: number; clearedActiveConversation: boolean}> {
  const conversations = await loadConversations(path);
  const active = await readActiveStateRecord(path);
  for (const conv of conversations) {
    const filePath = conversationFilePath(conv.id, path);
    if (filePath) {
      await unlink(filePath).catch(() => undefined);
    }
    await rm(join(attachmentsDir(path), conv.id), {recursive: true, force: true}).catch(() => undefined);
  }
  await rm(attachmentsDir(path), {recursive: true, force: true}).catch(() => undefined);
  const clearedActiveConversation = Boolean(active?.activeConversationId);
  if (active) {
    await saveBlankActiveState(active.model, path, active.retention);
  }
  return {
    removedCount: conversations.length,
    clearedActiveConversation,
  };
}

export function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/openrouter api key/i.test(message)) {
    return message.replace(/\s+/g, " ").trim();
  }
  if (/unauthorized|invalid.*key|authentication/i.test(message)) {
    return "OpenRouter API key is missing or invalid. Check your key in OmachatGPT Settings.";
  }
  if (/insufficient.*credit|balance|out of credits/i.test(message)) {
    return "Your OpenRouter account is out of credits. Top up at openrouter.ai and try again.";
  }
  if (/rate.?limit|quota/i.test(message)) {
    return "OpenRouter rate limit reached. Wait a moment or try another model.";
  }
  return message.replace(/\s+/g, " ").trim() || "Something went wrong.";
}
