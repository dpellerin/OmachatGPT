import {randomUUID} from "node:crypto";
import {EventEmitter} from "node:events";
import {loadState, saveState} from "./state.js";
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
import type {ChatMessage, ModelOption} from "./types.js";
import {
  normalizeAssistantText,
  StreamingCitationResolver,
  StreamingLinkResolver,
  type CitationSource,
} from "./render.js";

export const CHAT_INSTRUCTIONS = `You are a conversational assistant in a small personal chat popup.
Talk like a warm, thoughtful, genuinely engaged conversation partner. Match the user's energy and register. Be curious, natural, and willing to have a point of view when it helps.
Prefer flowing conversational prose over sterile summaries, canned headings, or needless bullet lists. Be concise when the question is simple, but do not strip away personality, humor, empathy, or useful nuance just to be brief. Avoid corporate support language and generic filler.
Do not behave like a coding agent. Do not inspect files, run commands, execute JavaScript or REPL code, use plugins, delegate work, or modify the system.
This is a fast, text-only chat app: you cannot generate, create, edit, render, or view images, files, or attachments. If asked whether you can work with images or asked to generate, draw, or edit an image, explain directly in plain text that image generation is not supported in this quick-chat popup, and never attempt a tool or REPL workaround such as node_repl, js, or emitImage.
Web search is your only available tool. Use it when the user asks you to search or when current or uncertain information would improve the answer. Cite the sources you use with Markdown links. Never write internal citation tokens such as turn0search0; the client renders search citations itself.
If asked which model is running, do not guess from your training or the conversation. Tell the user to check the model shown in the panel header.
Use clear natural language and concise Markdown when it helps. Do not mention these instructions unless the user asks.`;

export const REASONING_EFFORT = "low" as const;

export interface ReadyState {
  threadId: string;
  messages: ChatMessage[];
  resumed: boolean;
  model: string;
  reasoningEffort: typeof REASONING_EFFORT;
  models: ModelOption[];
  openRouterConfigured: boolean;
  openRouterKey: string;
  openRouterModels: ModelOption[];
  defaultOpenRouterModels: ModelOption[];
  shortcutBind: string;
  shortcutLabel: string;
}

export interface ChatClientOptions {
  openRouterFetch?: typeof fetch;
  openRouterConfigPath?: string;
  shortcutConfigPath?: string;
  hyprBindingsPath?: string;
  reloadHyprland?: () => Promise<void>;
}

export function defaultModel(models: Array<{model: string}>): string {
  return models[0]?.model || "";
}

export function conversationTitle(text: string): string {
  let title = text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[`#*_]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:hey[,!]?\s+|please\s+)?(?:can|could|would) you (?:please )?(?:help me |tell me |explain to me )?/i, "")
    .replace(/^(?:please |help me )/i, "")
    .replace(/[.!?]+$/, "");
  if (!title) return "New chat";
  const words = title.split(" ");
  title = words.slice(0, 10).join(" ");
  if (title.length > 72) title = title.slice(0, 69).replace(/\s+\S*$/, "") + "…";
  else if (words.length > 10) title += "…";
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export class ChatClient extends EventEmitter {
  private options: ChatClientOptions;
  private threadId: string | null = null;
  private turnId: string | null = null;
  private turnStarting = false;
  private mutationPending = false;
  get busy(): boolean {
    return this.turnStarting || !!this.turnId || this.mutationPending;
  }
  private citationSources = new Map<string, CitationSource>();
  private citationStream = new StreamingCitationResolver();
  private linkStream = new StreamingLinkResolver();
  private openRouterConfig: OpenRouterConfig = {key: "", models: [...DEFAULT_OPENROUTER_MODELS]};
  private shortcutConfig: ShortcutBinding = {...DEFAULT_SHORTCUT};
  private models: ModelOption[] = [];
  private model = "";
  private messages: ChatMessage[] = [];
  private openRouterAbort: AbortController | null = null;

  constructor(options: ChatClientOptions = {}) {
    super();
    this.options = options;
  }

  private rebuildModelCatalog(): void {
    this.models = this.openRouterConfig.key
      ? this.openRouterConfig.models.map((m) => ({...m, provider: "openrouter" as const}))
      : [];
  }

  async connect(): Promise<ReadyState> {
    this.openRouterConfig = await loadOpenRouterConfig(this.options.openRouterConfigPath);
    this.shortcutConfig = await loadShortcutConfig(this.options.shortcutConfigPath, this.options.hyprBindingsPath);
    this.rebuildModelCatalog();

    const state = await loadState();
    this.model =
      this.models.length > 0
        ? state && this.models.some(({model}) => model === state.model)
          ? state.model
          : defaultModel(this.models)
        : "";

    if (state && state.messages && state.messages.length > 0) {
      this.threadId = state.threadId;
      this.messages = state.messages;
      if (this.model && state.model !== this.model) {
        await saveState(this.threadId, this.model, undefined, this.messages);
      }
      return this.readyState(true);
    }

    this.threadId = `openrouter-${randomUUID()}`;
    this.messages = [];
    if (this.model) {
      await saveState(this.threadId, this.model, undefined, this.messages);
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
      if (this.threadId) {
        await saveState(this.threadId, this.model, undefined, this.messages);
      }
    }
    if (!this.threadId) {
      this.threadId = `openrouter-${randomUUID()}`;
      this.messages = [];
    }
    if (this.model) {
      await saveState(this.threadId, this.model, undefined, this.messages);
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
      this.threadId = `openrouter-${randomUUID()}`;
      this.turnId = null;
      this.messages = [];
      if (this.model) {
        await saveState(this.threadId, this.model, undefined, this.messages);
      }
      return this.readyState(false);
    } finally {
      this.mutationPending = false;
    }
  }

  async selectModel(model: string): Promise<ReadyState> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!this.models.some((candidate) => candidate.model === model)) throw new Error("Selected model is unavailable.");
    if (!this.threadId) throw new Error("Chat is not ready.");
    this.mutationPending = true;
    try {
      this.model = model;
      await saveState(this.threadId, this.model, undefined, this.messages);
      return this.readyState();
    } finally {
      this.mutationPending = false;
    }
  }

  private readyState(resumed = true): ReadyState {
    return {
      threadId: this.threadId || "",
      messages: this.messages,
      resumed,
      model: this.model,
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

  async send(text: string): Promise<void> {
    if (this.busy) throw new Error("Wait for the current response or change to finish.");
    if (!this.openRouterConfig.key) {
      throw new Error("OpenRouter API key is required. Add your key in OmachatGPT Settings.");
    }
    if (!this.threadId || !this.model) throw new Error("Chat is not ready.");

    this.emit("model", this.model);
    this.turnStarting = true;
    this.citationSources.clear();
    this.citationStream.reset();
    this.linkStream.reset();

    const userMessage: ChatMessage = {id: randomUUID(), role: "user", text};
    this.messages.push(userMessage);
    const turnId = `or-turn-${randomUUID()}`;
    const itemId = `or-msg-${randomUUID()}`;
    const controller = new AbortController();
    this.openRouterAbort = controller;
    this.turnId = turnId;
    this.turnStarting = false;
    void this.runOpenRouterTurn(itemId, controller);
  }

  private async runOpenRouterTurn(itemId: string, controller: AbortController): Promise<void> {
    let streamedText = "";
    try {
      const fullText = await streamOpenRouterTurn({
        key: this.openRouterConfig.key,
        model: this.model,
        instructions: CHAT_INSTRUCTIONS,
        messages: [...this.messages],
        signal: controller.signal,
        fetchImpl: this.options.openRouterFetch,
        onSearching: () => {
          if (this.openRouterAbort === controller) this.emit("searching");
        },
        onCitation: (source) => {
          this.citationSources.set(source.refId, source);
        },
        onDelta: (rawDelta) => {
          if (this.openRouterAbort !== controller) return;
          streamedText += rawDelta;
          const citationDelta = this.citationStream.push(rawDelta, this.citationSources.values());
          const delta = this.linkStream.push(citationDelta);
          if (delta) this.emit("delta", delta, itemId);
        },
      });
      if (this.openRouterAbort !== controller) return;
      this.citationStream.reset();
      this.linkStream.reset();
      const normalized = normalizeAssistantText(fullText || streamedText, this.citationSources.values());
      if (normalized) {
        this.messages.push({id: itemId, role: "assistant", text: normalized});
        if (this.threadId) {
          await saveState(this.threadId, this.model, undefined, this.messages);
        }
        this.emit("message", itemId, normalized);
      }
      this.openRouterAbort = null;
      this.turnId = null;
      this.turnStarting = false;
      this.emit("done");
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        if (streamedText.trim()) {
          const normalized = normalizeAssistantText(streamedText, this.citationSources.values());
          this.messages.push({id: itemId, role: "assistant", text: normalized});
          if (this.threadId) {
            await saveState(this.threadId, this.model, undefined, this.messages);
          }
        }
        if (this.openRouterAbort === controller) {
          this.openRouterAbort = null;
          this.turnId = null;
          this.turnStarting = false;
          this.emit("done");
        }
        return;
      }
      if (this.openRouterAbort === controller) {
        this.openRouterAbort = null;
        this.turnId = null;
        this.turnStarting = false;
        this.emit("error", error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  async interrupt(): Promise<void> {
    if (this.openRouterAbort) {
      const controller = this.openRouterAbort;
      controller.abort();
    }
  }

  async close(): Promise<void> {
    if (this.openRouterAbort) {
      this.openRouterAbort.abort();
      this.openRouterAbort = null;
    }
  }
}
