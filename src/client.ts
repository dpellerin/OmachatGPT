import {randomUUID} from "node:crypto";
import {EventEmitter} from "node:events";
import {dirname} from "node:path";
import {pathToFileURL} from "node:url";
import {
  attachmentFilePath,
  clearAllConversations,
  conversationTitle,
  countExpiredConversations,
  countSavedConversations,
  DEFAULT_RETENTION,
  deleteConversation as deleteStoredConversation,
  derivedTitle,
  historyEntryFromConversation,
  isValidRetention,
  loadAttachmentData,
  loadConversation as loadStoredConversation,
  loadConversations as loadStoredConversations,
  loadState,
  pruneExpiredConversations,
  saveActiveConversation,
  saveAttachment,
  saveBlankActiveState,
  setActiveConversation,
} from "./state.js";
import {isRetentionShorter, searchConversations} from "./history.js";
import {
  ClipboardUnavailableError,
  ImageAttachmentLimits,
  ImageMagickUnavailableError,
  ImageNormalizationError,
  normalizeImageBatch,
  normalizeImageBuffer,
  readClipboardImages,
  writeImageToClipboard,
  type ClipboardRunner,
  type MagickRunner,
} from "./images.js";
import {
  DEFAULT_OPENROUTER_MODELS,
  loadOpenRouterConfig,
  saveOpenRouterConfig,
  streamOpenRouterTurn,
  type OpenRouterConfig,
} from "./openrouter.js";
import {
  DEFAULT_SHORTCUT,
  loadShortcutConfig,
  saveShortcutConfig,
  type ShortcutBinding,
} from "./shortcut.js";
import type {
  ChatMessage,
  DraftImageAttachment,
  HistoryEntry,
  HistoryRetention,
  ImageAttachment,
  ModelOption,
  SavedConversation,
  StagedImagePreview,
} from "./types.js";
import {
  normalizeAssistantText,
  StreamingCitationResolver,
  StreamingLinkResolver,
  type CitationSource,
} from "./render.js";

export {conversationTitle};

export const CHAT_INSTRUCTIONS = `You are a conversational assistant in a small personal chat popup.
Talk like a warm, thoughtful, genuinely engaged conversation partner. Match the user's energy and register. Be curious, natural, and willing to have a point of view when it helps.
Prefer flowing conversational prose over sterile summaries, canned headings, or needless bullet lists. Be concise when the question is simple, but do not strip away personality, humor, empathy, or useful nuance just to be brief. Avoid corporate support language and generic filler.
Do not behave like a coding agent. Do not inspect files, run commands, execute JavaScript or REPL code, use plugins, delegate work, or modify the system.
You cannot generate, create, draw, or edit images. If the user attaches images, inspect and answer about them naturally; if asked to generate, draw, or edit an image, explain directly in plain text that image generation is not supported in this quick-chat panel, and never attempt a tool or REPL workaround such as node_repl, js, or emitImage.
Web search is your only available tool. Use it when the user asks you to search or when current or uncertain information would improve the answer. Cite the sources you use with Markdown links. Never write internal citation tokens such as turn0search0; the client renders search citations itself.
If asked which model is running, do not guess from your training or the conversation. Tell the user to check the model shown in the panel header.
Use clear natural language and concise Markdown when it helps. Do not mention these instructions unless the user asks.`;

export const REASONING_EFFORT = "low" as const;

export interface ReadyState {
  conversationId: string | null;
  messages: ChatMessage[];
  resumed: boolean;
  model: string;
  retention: HistoryRetention;
  reasoningEffort: typeof REASONING_EFFORT;
  models: ModelOption[];
  openRouterConfigured: boolean;
  openRouterKey: string;
  openRouterModels: ModelOption[];
  defaultOpenRouterModels: ModelOption[];
  shortcutBind: string;
  shortcutLabel: string;
}

export interface DeleteConversationResult {
  removed: boolean;
  clearedActiveConversation: boolean;
  history: HistoryEntry[];
  readyState?: ReadyState;
}

export interface RetentionPreviewResult {
  retention: HistoryRetention;
  pruneCount: number;
  isShorter: boolean;
  totalCount: number;
}

export interface RetentionUpdateResult {
  retention: HistoryRetention;
  removedCount: number;
  removedConversationIds: string[];
  clearedActiveConversation: boolean;
  history: HistoryEntry[];
  readyState?: ReadyState;
}

export interface ClearHistoryResult {
  removedCount: number;
  removedConversationIds: string[];
  clearedActiveConversation: boolean;
  history: HistoryEntry[];
  readyState: ReadyState;
}

export interface ChatClientOptions {
  statePath?: string;
  openRouterFetch?: typeof fetch;
  openRouterConfigPath?: string;
  shortcutConfigPath?: string;
  hyprBindingsPath?: string;
  reloadHyprland?: () => Promise<void>;
  now?: () => Date;
  magickRunner?: MagickRunner;
  clipboardRunner?: ClipboardRunner;
}

export function defaultModel(models: Array<{model: string}>): string {
  return models[0]?.model || "";
}

interface ActiveExecution {
  id: string;
  itemId: string;
  controller: AbortController;
  streamedText: string;
  reasoning?: string;
}

export class ChatClient extends EventEmitter {
  private options: ChatClientOptions;
  private conversationId: string | null = null;
  private conversationTitleText: string | null = null;
  private conversationCreatedAt: string | null = null;
  private conversationUpdatedAt: string | null = null;
  private retention: HistoryRetention = DEFAULT_RETENTION;
  private activeExecution: ActiveExecution | null = null;
  private mutationPending = false;
  private closing = false;
  get busy(): boolean {
    return this.activeExecution !== null || this.mutationPending;
  }
  get activeExecutionId(): string | null {
    return this.activeExecution?.id ?? null;
  }
  private citationSources = new Map<string, CitationSource>();
  private citationStream = new StreamingCitationResolver();
  private linkStream = new StreamingLinkResolver();
  private openRouterConfig: OpenRouterConfig = {key: "", models: [...DEFAULT_OPENROUTER_MODELS]};
  private shortcutConfig: ShortcutBinding = {...DEFAULT_SHORTCUT};
  private models: ModelOption[] = [];
  private model = "";
  private messages: ChatMessage[] = [];
  private stagedAttachments = new Map<string, DraftImageAttachment>();

  constructor(options: ChatClientOptions = {}) {
    super();
    this.options = options;
  }

  private rebuildModelCatalog(): void {
    this.models = this.openRouterConfig.key
      ? this.openRouterConfig.models.map((m) => ({...m, provider: "openrouter" as const}))
      : [];
  }

  private currentSavedConversation(): SavedConversation | null {
    if (!this.conversationId || this.messages.length === 0) return null;
    const now = new Date().toISOString();
    const updatedAt = this.conversationUpdatedAt || now;
    const createdAt = this.conversationCreatedAt || updatedAt;
    const title = this.conversationTitleText || derivedTitle(this.messages);
    return {
      id: this.conversationId,
      title,
      createdAt,
      updatedAt,
      model: this.model || DEFAULT_OPENROUTER_MODELS[0]?.model || "deepseek/deepseek-v4.1-flash",
      messages: [...this.messages],
    };
  }

  private currentNow(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private fallbackModelSlug(): string {
    return this.model || defaultModel(this.models) || DEFAULT_OPENROUTER_MODELS[0]?.model || "deepseek/deepseek-v4.1-flash";
  }

  private resetActiveConversation(): void {
    this.conversationId = null;
    this.conversationTitleText = null;
    this.conversationCreatedAt = null;
    this.conversationUpdatedAt = null;
    this.messages = [];
  }

  async connect(): Promise<ReadyState> {
    this.openRouterConfig = await loadOpenRouterConfig(this.options.openRouterConfigPath);
    this.shortcutConfig = await loadShortcutConfig(this.options.shortcutConfigPath, this.options.hyprBindingsPath);
    this.rebuildModelCatalog();

    const fallbackModel = defaultModel(this.models) || DEFAULT_OPENROUTER_MODELS[0]?.model || "deepseek/deepseek-v4.1-flash";
    const state = await loadState(this.options.statePath, fallbackModel);
    this.retention = state?.retention ?? DEFAULT_RETENTION;
    const pruned = await pruneExpiredConversations(this.retention, this.currentNow(), this.options.statePath);
    this.model =
      this.models.length > 0
        ? state && this.models.some(({model}) => model === state.model)
          ? state.model
          : defaultModel(this.models)
        : "";

    if (!pruned.removedActive && state && state.conversationId && state.messages.length > 0) {
      this.conversationId = state.conversationId;
      this.conversationTitleText = state.title || derivedTitle(state.messages);
      this.conversationCreatedAt = state.createdAt || state.updatedAt;
      this.conversationUpdatedAt = state.updatedAt;
      this.messages = state.messages;
      if (this.model && state.model !== this.model) {
        const saved = this.currentSavedConversation();
        if (saved) {
          await setActiveConversation(saved, this.model, this.options.statePath, this.retention);
        }
      }
      return this.readyState(true);
    }

    this.resetActiveConversation();
    if (this.model) {
      await saveBlankActiveState(this.model, this.options.statePath, this.retention);
    }
    return this.readyState(false);
  }

  async reloadOpenRouter(): Promise<ReadyState> {
    this.openRouterConfig = await loadOpenRouterConfig(this.options.openRouterConfigPath);
    this.shortcutConfig = await loadShortcutConfig(this.options.shortcutConfigPath, this.options.hyprBindingsPath);
    this.rebuildModelCatalog();
    if (this.models.length === 0) {
      this.model = "";
    } else if (!this.models.some((item) => item.model === this.model)) {
      this.model = defaultModel(this.models);
    }
    if (this.model) {
      const saved = this.currentSavedConversation();
      if (saved) {
        await setActiveConversation(saved, this.model, this.options.statePath, this.retention);
      } else {
        await saveBlankActiveState(this.model, this.options.statePath, this.retention);
      }
    }
    return this.readyState();
  }

  async saveOpenRouterSettings(
    key: string,
    models?: Array<{model: string; displayName?: string}> | string,
  ): Promise<ReadyState> {
    this.openRouterConfig = await saveOpenRouterConfig(
      {key, models: models ?? this.openRouterConfig.models},
      this.options.openRouterConfigPath,
    );
    return this.reloadOpenRouter();
  }

  async saveShortcut(shortcut: string): Promise<ReadyState> {
    this.shortcutConfig = await saveShortcutConfig(shortcut, {
      configPath: this.options.shortcutConfigPath,
      bindingsPath: this.options.hyprBindingsPath,
      reloadHyprland: this.options.reloadHyprland,
    });
    return this.readyState();
  }

  getOpenRouterSettings(): {
    openRouterConfigured: boolean;
    openRouterKey: string;
    openRouterModels: ModelOption[];
    defaultOpenRouterModels: ModelOption[];
    shortcutBind: string;
    shortcutLabel: string;
  } {
    return {
      openRouterConfigured: Boolean(this.openRouterConfig.key),
      openRouterKey: this.openRouterConfig.key,
      openRouterModels: this.openRouterConfig.models,
      defaultOpenRouterModels: DEFAULT_OPENROUTER_MODELS,
      shortcutBind: this.shortcutConfig.bind,
      shortcutLabel: this.shortcutConfig.label,
    };
  }

  async newChat(): Promise<ReadyState> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    this.mutationPending = true;
    try {
      this.activeExecution = null;
      this.resetActiveConversation();
      if (this.model) {
        await saveBlankActiveState(this.model, this.options.statePath, this.retention);
      }
      return this.readyState(false);
    } finally {
      this.mutationPending = false;
    }
  }

  async selectModel(model: string): Promise<ReadyState> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!this.models.some((candidate) => candidate.model === model)) throw new Error("Selected model is unavailable.");
    this.mutationPending = true;
    try {
      this.model = model;
      const saved = this.currentSavedConversation();
      if (saved) {
        await setActiveConversation(saved, this.model, this.options.statePath, this.retention);
      } else {
        await saveBlankActiveState(this.model, this.options.statePath, this.retention);
      }
      return this.readyState();
    } finally {
      this.mutationPending = false;
    }
  }

  async listHistory(): Promise<HistoryEntry[]> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    const conversations = await loadStoredConversations(this.options.statePath);
    return conversations.map(historyEntryFromConversation);
  }

  async searchHistory(query: string): Promise<HistoryEntry[]> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    const conversations = await loadStoredConversations(this.options.statePath);
    return searchConversations(conversations, query);
  }

  async previewRetentionPrune(retention: HistoryRetention): Promise<RetentionPreviewResult> {
    if (!isValidRetention(retention)) {
      throw new Error("Invalid history retention policy.");
    }
    const now = this.currentNow();
    const [pruneCount, totalCount] = await Promise.all([
      countExpiredConversations(retention, now, this.options.statePath),
      countSavedConversations(this.options.statePath),
    ]);
    return {
      retention,
      pruneCount,
      isShorter: isRetentionShorter(retention, this.retention),
      totalCount,
    };
  }

  async setRetention(retention: HistoryRetention): Promise<RetentionUpdateResult> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!isValidRetention(retention)) {
      throw new Error("Invalid history retention policy.");
    }
    this.mutationPending = true;
    try {
      const now = this.currentNow();
      this.retention = retention;
      const pruned = await pruneExpiredConversations(this.retention, now, this.options.statePath);
      const clearedActiveConversation =
        pruned.removedActive || Boolean(this.conversationId && pruned.removedIds.includes(this.conversationId));
      if (clearedActiveConversation) {
        this.resetActiveConversation();
        await saveBlankActiveState(this.fallbackModelSlug(), this.options.statePath, this.retention, now.toISOString());
      } else {
        const saved = this.currentSavedConversation();
        if (saved) {
          await setActiveConversation(saved, this.model || saved.model, this.options.statePath, this.retention);
        } else {
          await saveBlankActiveState(this.fallbackModelSlug(), this.options.statePath, this.retention, now.toISOString());
        }
      }
      const conversations = await loadStoredConversations(this.options.statePath);
      return {
        retention: this.retention,
        removedCount: pruned.removedIds.length,
        removedConversationIds: pruned.removedIds,
        clearedActiveConversation,
        history: conversations.map(historyEntryFromConversation),
        ...(clearedActiveConversation ? {readyState: this.readyState(false)} : {}),
      };
    } finally {
      this.mutationPending = false;
    }
  }

  async clearHistory(): Promise<ClearHistoryResult> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    this.mutationPending = true;
    try {
      const now = this.currentNow();
      const cleared = await clearAllConversations(this.options.statePath, now);
      const clearedActiveConversation =
        cleared.removedActive || this.conversationId !== null || this.messages.length > 0;
      this.resetActiveConversation();
      await saveBlankActiveState(this.fallbackModelSlug(), this.options.statePath, this.retention, now.toISOString());
      return {
        removedCount: cleared.removedIds.length,
        removedConversationIds: cleared.removedIds,
        clearedActiveConversation,
        history: [],
        readyState: this.readyState(false),
      };
    } finally {
      this.mutationPending = false;
    }
  }

  async openConversation(id: string): Promise<ReadyState> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    this.mutationPending = true;
    try {
      const saved = await loadStoredConversation(id, this.options.statePath);
      if (!saved) throw new Error("Conversation not found.");
      this.conversationId = saved.id;
      this.conversationTitleText = saved.title;
      this.conversationCreatedAt = saved.createdAt;
      this.conversationUpdatedAt = saved.updatedAt;
      this.messages = [...saved.messages];
      if (this.models.length > 0) {
        if (this.models.some((m) => m.model === saved.model)) {
          this.model = saved.model;
        } else if (!this.model) {
          this.model = defaultModel(this.models);
        }
      }
      await setActiveConversation(saved, this.model || saved.model, this.options.statePath, this.retention);
      return this.readyState(true);
    } finally {
      this.mutationPending = false;
    }
  }

  async deleteConversation(id: string): Promise<DeleteConversationResult> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    this.mutationPending = true;
    try {
      const deleted = await deleteStoredConversation(id, this.options.statePath);
      const clearedActiveConversation = deleted.removedActive || this.conversationId === id;
      if (clearedActiveConversation) {
        this.resetActiveConversation();
        if (this.model) {
          await saveBlankActiveState(this.model, this.options.statePath, this.retention);
        }
      }
      const conversations = await loadStoredConversations(this.options.statePath);
      const history = conversations.map(historyEntryFromConversation);
      return {
        removed: deleted.removed,
        clearedActiveConversation,
        history,
        ...(clearedActiveConversation ? {readyState: this.readyState(false)} : {}),
      };
    } finally {
      this.mutationPending = false;
    }
  }

  private hydrateVisibleMessage(message: ChatMessage): ChatMessage {
    const {reasoning: _reasoning, ...visible} = message;
    if (!visible.attachments?.length || !this.conversationId) {
      return visible;
    }
    return {
      ...visible,
      attachments: visible.attachments.map((att) => {
        const filePath = attachmentFilePath(this.conversationId!, att, this.options.statePath);
        return {
          ...att,
          previewUrl: filePath ? pathToFileURL(filePath).href : "",
        };
      }),
    };
  }

  private readyState(resumed = true): ReadyState {
    return {
      conversationId: this.conversationId,
      messages: this.messages.map((message) => this.hydrateVisibleMessage(message)),
      resumed,
      model: this.model,
      retention: this.retention,
      reasoningEffort: REASONING_EFFORT,
      models: this.models,
      openRouterConfigured: Boolean(this.openRouterConfig.key),
      openRouterKey: this.openRouterConfig.key,
      openRouterModels: this.openRouterConfig.models,
      defaultOpenRouterModels: DEFAULT_OPENROUTER_MODELS,
      shortcutBind: this.shortcutConfig.bind,
      shortcutLabel: this.shortcutConfig.label,
    };
  }

  private beginExecution(executionId: string): ActiveExecution {
    this.emit("model", this.model);
    this.citationSources.clear();
    this.citationStream.reset();
    this.linkStream.reset();

    const execution: ActiveExecution = {
      id: executionId,
      itemId: `or-msg-${randomUUID()}`,
      controller: new AbortController(),
      streamedText: "",
    };
    this.activeExecution = execution;
    void this.runOpenRouterTurn(execution);
    return execution;
  }

  private stageDraftPreview(draft: DraftImageAttachment): StagedImagePreview {
    this.stagedAttachments.set(draft.id, draft);
    return {
      id: draft.id,
      mediaType: draft.mediaType,
      width: draft.width,
      height: draft.height,
      byteSize: draft.byteSize,
      fileName: draft.fileName,
      previewUrl: `data:${draft.mediaType};base64,${draft.data.toString("base64")}`,
    };
  }

  async stageImageFiles(
    filePaths: string[],
    existingCount = 0,
  ): Promise<{accepted: StagedImagePreview[]; notice: string | null}> {
    let batch;
    try {
      batch = await normalizeImageBatch(filePaths, existingCount, {
        runner: this.options.magickRunner,
      });
    } catch (error) {
      if (error instanceof ImageMagickUnavailableError) {
        return {accepted: [], notice: error.message};
      }
      throw error;
    }
    const accepted = batch.accepted.map((draft) => this.stageDraftPreview(draft));
    return {accepted, notice: batch.notice};
  }

  async pasteClipboardImage(
    existingCount = 0,
  ): Promise<{hasImage: boolean; accepted: StagedImagePreview[]; notice: string | null}> {
    let clipboard;
    try {
      clipboard = await readClipboardImages({clipboardRunner: this.options.clipboardRunner});
    } catch (error) {
      if (error instanceof ClipboardUnavailableError) {
        return {hasImage: false, accepted: [], notice: error.message};
      }
      return {hasImage: false, accepted: [], notice: null};
    }

    if (clipboard.kind === "none") {
      return {hasImage: false, accepted: [], notice: null};
    }

    if (clipboard.kind === "filePaths") {
      const staged = await this.stageImageFiles(clipboard.filePaths, existingCount);
      return {hasImage: true, accepted: staged.accepted, notice: staged.notice};
    }

    if (existingCount >= ImageAttachmentLimits.maxAttachmentsPerMessage) {
      return {
        hasImage: true,
        accepted: [],
        notice: `Skipped 1 over max ${ImageAttachmentLimits.maxAttachmentsPerMessage} per message.`,
      };
    }

    try {
      const draft = await normalizeImageBuffer(clipboard.data, {
        mediaType: clipboard.mediaType,
        runner: this.options.magickRunner,
        tempParentDir: this.options.statePath ? dirname(this.options.statePath) : undefined,
      });
      return {hasImage: true, accepted: [this.stageDraftPreview(draft)], notice: null};
    } catch (error) {
      if (error instanceof ImageMagickUnavailableError) {
        return {hasImage: true, accepted: [], notice: error.message};
      }
      if (error instanceof ImageNormalizationError && error.code === "exceedsByteSizeLimit") {
        return {hasImage: true, accepted: [], notice: "Skipped 1 over 5 MB."};
      }
      return {hasImage: true, accepted: [], notice: "Skipped 1 unreadable image."};
    }
  }

  async copyImageToClipboard(
    attachmentId: string,
    conversationId?: string,
  ): Promise<{copied: boolean; notice: string}> {
    const id = String(attachmentId || "").trim();
    if (!id) {
      return {copied: false, notice: "Image file is unavailable."};
    }

    let data: Buffer | null = null;
    let mediaType = "image/png";

    const staged = this.stagedAttachments.get(id);
    if (staged) {
      data = staged.data;
      mediaType = staged.mediaType;
    } else {
      const convId = conversationId || this.conversationId;
      if (convId) {
        let matched: ImageAttachment | undefined;
        for (const msg of this.messages) {
          matched = msg.attachments?.find((att) => att.id === id);
          if (matched) break;
        }
        if (matched) {
          mediaType = matched.mediaType;
          data = await loadAttachmentData(convId, matched, this.options.statePath);
        }
      }
    }

    if (!data || data.length === 0) {
      return {copied: false, notice: "Image file is unavailable."};
    }

    try {
      await writeImageToClipboard(data, mediaType, {
        clipboardRunner: this.options.clipboardRunner,
      });
      return {copied: true, notice: "Image copied"};
    } catch (error) {
      if (error instanceof ClipboardUnavailableError) {
        return {copied: false, notice: error.message};
      }
      return {copied: false, notice: "Could not copy image to clipboard."};
    }
  }

  discardStagedImage(attachmentId: string): void {
    this.stagedAttachments.delete(attachmentId);
  }

  async send(
    text: string,
    userMessageId: string = randomUUID(),
    executionId: string = randomUUID(),
    attachmentIds: string[] = [],
  ): Promise<{executionId: string; userMessageId: string}> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!this.openRouterConfig.key) {
      throw new Error("OpenRouter API key is required. Add your key in OmachatGPT Settings.");
    }
    if (!this.model) throw new Error("Chat is not ready.");

    const draftsToAttach: DraftImageAttachment[] = [];
    for (const id of attachmentIds.slice(0, ImageAttachmentLimits.maxAttachmentsPerMessage)) {
      const draft = this.stagedAttachments.get(id);
      if (draft) draftsToAttach.push(draft);
    }
    if (!text.trim() && draftsToAttach.length === 0) {
      throw new Error("Enter a message or attach an image to send.");
    }

    this.mutationPending = true;
    try {
      const now = new Date().toISOString();
      const isNewConversation = !this.conversationId;
      if (isNewConversation) {
        this.conversationId = randomUUID();
        this.conversationTitleText = conversationTitle(text, draftsToAttach.length);
        this.conversationCreatedAt = now;
      }
      this.conversationUpdatedAt = now;

      const savedAttachments: ImageAttachment[] = [];
      for (const draft of draftsToAttach) {
        const meta = await saveAttachment(draft, this.conversationId!, this.options.statePath);
        savedAttachments.push(meta);
        this.stagedAttachments.delete(draft.id);
      }

      const userMessage: ChatMessage = {
        id: userMessageId,
        role: "user",
        text,
        ...(savedAttachments.length > 0 ? {attachments: savedAttachments} : {}),
      };
      this.messages.push(userMessage);
      const saved = this.currentSavedConversation();
      if (saved) {
        await saveActiveConversation(saved, this.options.statePath, this.retention);
      }
      if (isNewConversation && this.conversationId) {
        this.emit("conversation", this.conversationId);
      }
      this.beginExecution(executionId);
      return {executionId, userMessageId};
    } finally {
      this.mutationPending = false;
    }
  }

  async retry(
    userMessageId?: string,
    executionId: string = randomUUID(),
  ): Promise<{executionId: string; userMessageId: string}> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!this.openRouterConfig.key) {
      throw new Error("OpenRouter API key is required. Add your key in OmachatGPT Settings.");
    }
    if (!this.model) throw new Error("Chat is not ready.");

    const last = this.messages.at(-1);
    if (!last || last.role !== "user" || (userMessageId && last.id !== userMessageId)) {
      throw new Error("There is no failed message to retry.");
    }
    this.beginExecution(executionId);
    return {executionId, userMessageId: last.id};
  }

  private async persistCurrentConversation(): Promise<void> {
    this.conversationUpdatedAt = new Date().toISOString();
    const saved = this.currentSavedConversation();
    if (saved) {
      await saveActiveConversation(saved, this.options.statePath, this.retention);
    }
  }

  private async runOpenRouterTurn(execution: ActiveExecution): Promise<void> {
    const executionId = execution.id;
    try {
      const conversationId = this.conversationId;
      const fullText = await streamOpenRouterTurn({
        key: this.openRouterConfig.key,
        model: this.model,
        instructions: CHAT_INSTRUCTIONS,
        messages: [...this.messages],
        signal: execution.controller.signal,
        fetchImpl: this.options.openRouterFetch,
        attachmentDataLoader: (attachment) =>
          conversationId ? loadAttachmentData(conversationId, attachment, this.options.statePath) : null,
        onSearching: () => {
          if (this.activeExecution?.id === executionId) {
            this.emit("searching", executionId);
          }
        },
        onCitation: (source) => {
          if (this.activeExecution?.id === executionId) {
            this.citationSources.set(source.refId, source);
          }
        },
        onReasoning: (reasoning) => {
          if (this.activeExecution?.id === executionId) {
            execution.reasoning = reasoning || undefined;
          }
        },
        onDelta: (rawDelta) => {
          if (this.activeExecution?.id !== executionId) return;
          execution.streamedText += rawDelta;
          const citationDelta = this.citationStream.push(rawDelta, this.citationSources.values());
          const delta = this.linkStream.push(citationDelta);
          if (delta) this.emit("delta", delta, execution.itemId, executionId);
        },
      });
      await this.finishTurn(executionId, {type: "completed", fullText});
    } catch (error) {
      if (execution.controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        await this.finishTurn(executionId, {type: "stopped"});
        return;
      }
      await this.finishTurn(executionId, {
        type: "failed",
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
  }

  private async finishTurn(
    executionId: string,
    outcome: {type: "completed"; fullText: string} | {type: "stopped"} | {type: "failed"; error: Error},
  ): Promise<void> {
    if (!this.activeExecution || this.activeExecution.id !== executionId) return;
    const execution = this.activeExecution;
    this.activeExecution = null;

    if (outcome.type === "stopped") {
      execution.controller.abort();
    }

    this.citationStream.reset();
    this.linkStream.reset();

    if (outcome.type === "failed") {
      if (!this.closing) {
        this.emit("error", outcome.error, executionId);
      }
      return;
    }

    const rawText = outcome.type === "completed" ? outcome.fullText || execution.streamedText : execution.streamedText;
    const reasoning = outcome.type === "completed" ? execution.reasoning : undefined;
    const normalized = normalizeAssistantText(rawText, this.citationSources.values());
    if (normalized) {
      this.messages.push({
        id: execution.itemId,
        role: "assistant",
        text: normalized,
        ...(reasoning ? {reasoning} : {}),
      });
    }

    this.mutationPending = true;
    try {
      await this.persistCurrentConversation();
    } finally {
      this.mutationPending = false;
    }

    if (this.closing) return;
    if (normalized) {
      this.emit("message", execution.itemId, normalized, executionId);
    } else if (execution.streamedText.length > 0) {
      this.emit("replyPlaceholderRemoved", execution.itemId, executionId);
    }
    this.emit("done", executionId);
  }

  async interrupt(executionId?: string): Promise<void> {
    if (!this.activeExecution) return;
    if (executionId && this.activeExecution.id !== executionId) return;
    await this.finishTurn(this.activeExecution.id, {type: "stopped"});
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.activeExecution) {
      await this.finishTurn(this.activeExecution.id, {type: "stopped"});
    }
  }
}
