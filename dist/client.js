import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { conversationTitle, DEFAULT_RETENTION, deleteConversation as deleteStoredConversation, derivedTitle, historyEntryFromConversation, loadConversation as loadStoredConversation, loadConversations as loadStoredConversations, loadState, saveActiveConversation, saveBlankActiveState, setActiveConversation, } from "./state.js";
import { DEFAULT_OPENROUTER_MODELS, loadOpenRouterConfig, saveOpenRouterConfig, streamOpenRouterTurn, } from "./openrouter.js";
import { DEFAULT_SHORTCUT, loadShortcutConfig, saveShortcutConfig, } from "./shortcut.js";
import { normalizeAssistantText, StreamingCitationResolver, StreamingLinkResolver, } from "./render.js";
export { conversationTitle };
export const CHAT_INSTRUCTIONS = `You are a conversational assistant in a small personal chat popup.
Talk like a warm, thoughtful, genuinely engaged conversation partner. Match the user's energy and register. Be curious, natural, and willing to have a point of view when it helps.
Prefer flowing conversational prose over sterile summaries, canned headings, or needless bullet lists. Be concise when the question is simple, but do not strip away personality, humor, empathy, or useful nuance just to be brief. Avoid corporate support language and generic filler.
Do not behave like a coding agent. Do not inspect files, run commands, execute JavaScript or REPL code, use plugins, delegate work, or modify the system.
This is a fast, text-only chat app: you cannot generate, create, edit, render, or view images, files, or attachments. If asked whether you can work with images or asked to generate, draw, or edit an image, explain directly in plain text that image generation is not supported in this quick-chat popup, and never attempt a tool or REPL workaround such as node_repl, js, or emitImage.
Web search is your only available tool. Use it when the user asks you to search or when current or uncertain information would improve the answer. Cite the sources you use with Markdown links. Never write internal citation tokens such as turn0search0; the client renders search citations itself.
If asked which model is running, do not guess from your training or the conversation. Tell the user to check the model shown in the panel header.
Use clear natural language and concise Markdown when it helps. Do not mention these instructions unless the user asks.`;
export const REASONING_EFFORT = "low";
export function defaultModel(models) {
    return models[0]?.model || "";
}
export class ChatClient extends EventEmitter {
    options;
    conversationId = null;
    conversationTitleText = null;
    conversationCreatedAt = null;
    conversationUpdatedAt = null;
    retention = DEFAULT_RETENTION;
    turnId = null;
    turnStarting = false;
    mutationPending = false;
    get busy() {
        return this.turnStarting || !!this.turnId || this.mutationPending;
    }
    citationSources = new Map();
    citationStream = new StreamingCitationResolver();
    linkStream = new StreamingLinkResolver();
    openRouterConfig = { key: "", models: [...DEFAULT_OPENROUTER_MODELS] };
    shortcutConfig = { ...DEFAULT_SHORTCUT };
    models = [];
    model = "";
    messages = [];
    openRouterAbort = null;
    constructor(options = {}) {
        super();
        this.options = options;
    }
    rebuildModelCatalog() {
        this.models = this.openRouterConfig.key
            ? this.openRouterConfig.models.map((m) => ({ ...m, provider: "openrouter" }))
            : [];
    }
    currentSavedConversation() {
        if (!this.conversationId || this.messages.length === 0)
            return null;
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
    resetActiveConversation() {
        this.conversationId = null;
        this.conversationTitleText = null;
        this.conversationCreatedAt = null;
        this.conversationUpdatedAt = null;
        this.messages = [];
    }
    async connect() {
        this.openRouterConfig = await loadOpenRouterConfig(this.options.openRouterConfigPath);
        this.shortcutConfig = await loadShortcutConfig(this.options.shortcutConfigPath, this.options.hyprBindingsPath);
        this.rebuildModelCatalog();
        const fallbackModel = defaultModel(this.models) || DEFAULT_OPENROUTER_MODELS[0]?.model || "deepseek/deepseek-v4.1-flash";
        const state = await loadState(this.options.statePath, fallbackModel);
        this.retention = state?.retention ?? DEFAULT_RETENTION;
        this.model =
            this.models.length > 0
                ? state && this.models.some(({ model }) => model === state.model)
                    ? state.model
                    : defaultModel(this.models)
                : "";
        if (state && state.conversationId && state.messages.length > 0) {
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
    async reloadOpenRouter() {
        this.openRouterConfig = await loadOpenRouterConfig(this.options.openRouterConfigPath);
        this.shortcutConfig = await loadShortcutConfig(this.options.shortcutConfigPath, this.options.hyprBindingsPath);
        this.rebuildModelCatalog();
        if (this.models.length === 0) {
            this.model = "";
        }
        else if (!this.models.some((item) => item.model === this.model)) {
            this.model = defaultModel(this.models);
        }
        if (this.model) {
            const saved = this.currentSavedConversation();
            if (saved) {
                await setActiveConversation(saved, this.model, this.options.statePath, this.retention);
            }
            else {
                await saveBlankActiveState(this.model, this.options.statePath, this.retention);
            }
        }
        return this.readyState();
    }
    async saveOpenRouterSettings(key, models) {
        this.openRouterConfig = await saveOpenRouterConfig({ key, models: models ?? this.openRouterConfig.models }, this.options.openRouterConfigPath);
        return this.reloadOpenRouter();
    }
    async saveShortcut(shortcut) {
        this.shortcutConfig = await saveShortcutConfig(shortcut, {
            configPath: this.options.shortcutConfigPath,
            bindingsPath: this.options.hyprBindingsPath,
            reloadHyprland: this.options.reloadHyprland,
        });
        return this.readyState();
    }
    getOpenRouterSettings() {
        return {
            openRouterConfigured: Boolean(this.openRouterConfig.key),
            openRouterKey: this.openRouterConfig.key,
            openRouterModels: this.openRouterConfig.models,
            defaultOpenRouterModels: DEFAULT_OPENROUTER_MODELS,
            shortcutBind: this.shortcutConfig.bind,
            shortcutLabel: this.shortcutConfig.label,
        };
    }
    async newChat() {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
        this.mutationPending = true;
        try {
            this.turnId = null;
            this.resetActiveConversation();
            if (this.model) {
                await saveBlankActiveState(this.model, this.options.statePath, this.retention);
            }
            return this.readyState(false);
        }
        finally {
            this.mutationPending = false;
        }
    }
    async selectModel(model) {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
        if (!this.models.some((candidate) => candidate.model === model))
            throw new Error("Selected model is unavailable.");
        this.mutationPending = true;
        try {
            this.model = model;
            const saved = this.currentSavedConversation();
            if (saved) {
                await setActiveConversation(saved, this.model, this.options.statePath, this.retention);
            }
            else {
                await saveBlankActiveState(this.model, this.options.statePath, this.retention);
            }
            return this.readyState();
        }
        finally {
            this.mutationPending = false;
        }
    }
    async listHistory() {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
        const conversations = await loadStoredConversations(this.options.statePath);
        return conversations.map(historyEntryFromConversation);
    }
    async openConversation(id) {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
        this.mutationPending = true;
        try {
            const saved = await loadStoredConversation(id, this.options.statePath);
            if (!saved)
                throw new Error("Conversation not found.");
            this.conversationId = saved.id;
            this.conversationTitleText = saved.title;
            this.conversationCreatedAt = saved.createdAt;
            this.conversationUpdatedAt = saved.updatedAt;
            this.messages = [...saved.messages];
            if (this.models.length > 0) {
                if (this.models.some((m) => m.model === saved.model)) {
                    this.model = saved.model;
                }
                else if (!this.model) {
                    this.model = defaultModel(this.models);
                }
            }
            await setActiveConversation(saved, this.model || saved.model, this.options.statePath, this.retention);
            return this.readyState(true);
        }
        finally {
            this.mutationPending = false;
        }
    }
    async deleteConversation(id) {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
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
                ...(clearedActiveConversation ? { readyState: this.readyState(false) } : {}),
            };
        }
        finally {
            this.mutationPending = false;
        }
    }
    readyState(resumed = true) {
        return {
            conversationId: this.conversationId,
            messages: this.messages,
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
    async send(text) {
        if (this.busy)
            throw new Error("Wait for the current response or change to finish.");
        if (!this.openRouterConfig.key) {
            throw new Error("OpenRouter API key is required. Add your key in OmachatGPT Settings.");
        }
        if (!this.model)
            throw new Error("Chat is not ready.");
        this.emit("model", this.model);
        this.turnStarting = true;
        this.citationSources.clear();
        this.citationStream.reset();
        this.linkStream.reset();
        const now = new Date().toISOString();
        const isNewConversation = !this.conversationId;
        if (isNewConversation) {
            this.conversationId = randomUUID();
            this.conversationTitleText = conversationTitle(text);
            this.conversationCreatedAt = now;
        }
        this.conversationUpdatedAt = now;
        const userMessage = { id: randomUUID(), role: "user", text };
        this.messages.push(userMessage);
        const saved = this.currentSavedConversation();
        if (saved) {
            await saveActiveConversation(saved, this.options.statePath, this.retention);
        }
        if (isNewConversation && this.conversationId) {
            this.emit("conversation", this.conversationId);
        }
        const turnId = `or-turn-${randomUUID()}`;
        const itemId = `or-msg-${randomUUID()}`;
        const controller = new AbortController();
        this.openRouterAbort = controller;
        this.turnId = turnId;
        this.turnStarting = false;
        void this.runOpenRouterTurn(itemId, controller);
    }
    async persistCurrentConversation() {
        this.conversationUpdatedAt = new Date().toISOString();
        const saved = this.currentSavedConversation();
        if (saved) {
            await saveActiveConversation(saved, this.options.statePath, this.retention);
        }
    }
    async runOpenRouterTurn(itemId, controller) {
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
                    if (this.openRouterAbort === controller)
                        this.emit("searching");
                },
                onCitation: (source) => {
                    this.citationSources.set(source.refId, source);
                },
                onDelta: (rawDelta) => {
                    if (this.openRouterAbort !== controller)
                        return;
                    streamedText += rawDelta;
                    const citationDelta = this.citationStream.push(rawDelta, this.citationSources.values());
                    const delta = this.linkStream.push(citationDelta);
                    if (delta)
                        this.emit("delta", delta, itemId);
                },
            });
            if (this.openRouterAbort !== controller)
                return;
            this.citationStream.reset();
            this.linkStream.reset();
            const normalized = normalizeAssistantText(fullText || streamedText, this.citationSources.values());
            if (normalized) {
                this.messages.push({ id: itemId, role: "assistant", text: normalized });
                await this.persistCurrentConversation();
                this.emit("message", itemId, normalized);
            }
            this.openRouterAbort = null;
            this.turnId = null;
            this.turnStarting = false;
            this.emit("done");
        }
        catch (error) {
            if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
                if (streamedText.trim()) {
                    const normalized = normalizeAssistantText(streamedText, this.citationSources.values());
                    this.messages.push({ id: itemId, role: "assistant", text: normalized });
                    await this.persistCurrentConversation();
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
    async interrupt() {
        if (this.openRouterAbort) {
            const controller = this.openRouterAbort;
            controller.abort();
        }
    }
    async close() {
        if (this.openRouterAbort) {
            this.openRouterAbort.abort();
            this.openRouterAbort = null;
        }
    }
}
