import {chmod, mkdir, readFile, rename, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import type {ChatMessage, ErrorDetails, ImageAttachment, ModelOption} from "./types.js";
import type {CitationSource} from "./render.js";
import {ImageAttachmentLimits} from "./images.js";
import {stateDir} from "./state.js";

export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";

export const DEFAULT_OPENROUTER_MODELS: ModelOption[] = [
  {model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash", provider: "openrouter"},
  {model: "mistralai/mistral-large-4-0", displayName: "Mistral Large 4", provider: "openrouter"},
  {model: "qwen/qwen3.8-flash", displayName: "Qwen 3.8 Flash", provider: "openrouter"},
  {model: "moonshotai/kimi-k3", displayName: "Kimi K3", provider: "openrouter"},
  {model: "z-ai/glm-5.3-flashx", displayName: "GLM 5.3 FlashX", provider: "openrouter"},
  {model: "google/gemma-4-26b-a4b-it", displayName: "Gemma 4 26B A4B", provider: "openrouter"},
  {model: "deepseek/deepseek-v4-pro-0813", displayName: "DeepSeek V4 Pro", provider: "openrouter"},
];

export interface OpenRouterConfig {
  key: string;
  models: ModelOption[];
}

export function openRouterConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), "openrouter.json");
}

export function formatModelDisplayName(slug: string): string {
  const preset = DEFAULT_OPENROUTER_MODELS.find((item) => item.model.toLowerCase() === slug.toLowerCase());
  if (preset) return preset.displayName;
  const rawName = slug.includes("/") ? slug.split("/").slice(1).join("/") : slug;
  return rawName
    .replace(/:free$/i, " (Free)")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => {
      if (/^v?\d+(\.\d+)*[a-z]*$/i.test(word)) return word.toUpperCase();
      if (/^(vl|it|moe|glm|llm|ai)$/i.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export function parseOpenRouterModels(
  input?: string | Array<string | {model?: string; displayName?: string}> | null,
): ModelOption[] {
  if (!input) return [...DEFAULT_OPENROUTER_MODELS];
  const entries: Array<{model: string; displayName: string}> = [];
  const seen = new Set<string>();

  const addEntry = (rawSlug: string, rawName?: string) => {
    const model = rawSlug.trim();
    if (!model || seen.has(model)) return;
    seen.add(model);
    const displayName = (rawName || "").trim() || formatModelDisplayName(model);
    entries.push({model, displayName});
  };

  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        const [slug, name] = item.split("|");
        addEntry(slug || "", name);
      } else if (item && typeof item === "object" && typeof item.model === "string") {
        addEntry(item.model, typeof item.displayName === "string" ? item.displayName : undefined);
      }
    }
  } else if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return [...DEFAULT_OPENROUTER_MODELS];
    if (trimmed.startsWith("[")) {
      try {
        return parseOpenRouterModels(JSON.parse(trimmed) as Array<string | {model?: string; displayName?: string}>);
      } catch {
        // Fall through to line parsing.
      }
    }
    for (const line of trimmed.split(/[\r\n,]+/)) {
      const cleaned = line.trim();
      if (!cleaned) continue;
      const [slug, name] = cleaned.split("|");
      addEntry(slug || "", name);
    }
  }

  return entries.length
    ? entries.map(({model, displayName}) => ({model, displayName, provider: "openrouter" as const}))
    : [...DEFAULT_OPENROUTER_MODELS];
}

export async function loadOpenRouterConfig(
  path = openRouterConfigPath(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<OpenRouterConfig> {
  const envKey = (env.OMACHATGPT_OPENROUTER_KEY || env.SPEEDCHAT_OPENROUTER_KEY || "").trim();
  const envModels = env.OMACHATGPT_OPENROUTER_MODELS ?? env.SPEEDCHAT_OPENROUTER_MODELS;
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const storedKey = typeof parsed["apiKey"] === "string"
      ? parsed["apiKey"].trim()
      : (typeof parsed["key"] === "string" ? parsed["key"].trim() : "");
    const key = envKey || storedKey;
    const rawModels =
      envModels !== undefined
        ? envModels
        : Array.isArray(parsed["models"]) || typeof parsed["models"] === "string"
          ? parsed["models"]
          : undefined;
    return {
      key,
      models: parseOpenRouterModels(
        rawModels as string | Array<string | {model?: string; displayName?: string}> | undefined,
      ),
    };
  } catch {
    return {
      key: envKey,
      models: parseOpenRouterModels(envModels),
    };
  }
}

export async function saveOpenRouterConfig(
  config: {key?: string; models?: Array<{model: string; displayName?: string}> | string},
  path = openRouterConfigPath(),
): Promise<OpenRouterConfig> {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const temporary = `${path}.${process.pid}.tmp`;
  const normalizedModels = parseOpenRouterModels(config.models);
  const trimmedKey = String(config.key || "").trim();
  const payload: Record<string, unknown> = {
    ["apiKey"]: trimmedKey,
    models: normalizedModels.map(({model, displayName}) => ({model, displayName})),
    updatedAt: new Date().toISOString(),
  };
  await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, {mode: 0o600});
  await chmod(temporary, 0o600);
  await rename(temporary, path);
  await chmod(path, 0o600);
  return {
    key: trimmedKey,
    models: normalizedModels,
  };
}

const WEB_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live web when the user asks to search or when current, recent, or uncertain facts would improve the answer.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Focused web search query.",
        },
      },
      required: ["query"],
    },
  },
} as const;

export interface OpenRouterStreamOptions {
  key: string;
  model: string;
  instructions: string;
  messages: ChatMessage[];
  signal: AbortSignal;
  onDelta: (delta: string) => void;
  onSearching: () => void;
  onCitation?: (source: CitationSource) => void;
  onReasoning?: (reasoning: string) => void;
  fetchImpl?: typeof fetch;
  attachmentDataLoader?: (attachment: ImageAttachment) => Promise<Buffer | null> | Buffer | null;
}

interface ToolCallAccumulator {
  id: string;
  name: string;
  argumentsText: string;
}

interface SingleStreamResult {
  reasoning: string;
  content: string;
  toolCalls: ToolCallAccumulator[];
  citations: Array<{url: string; title: string}>;
}

export class OpenRouterError extends Error {
  readonly status: number;
  readonly rawBody: string;
  readonly details: ErrorDetails;
  readonly isVisionUnsupported: boolean;

  constructor(
    message: string,
    status: number,
    rawBody: string,
    details: ErrorDetails,
    isVisionUnsupported = false,
  ) {
    super(message);
    this.name = "OpenRouterError";
    this.status = status;
    this.rawBody = rawBody;
    this.details = details;
    this.isVisionUnsupported = isVisionUnsupported;
  }
}

const VISION_UNSUPPORTED_PATTERN =
  /image_url|no\s+endpoints?\b[^\n]*\b(?:image|images|vision|multimodal)|(?:does\s+not|doesn't|do\s+not|don't|cannot|can't|unable\s+to)\s+support\s+(?:image|images|vision|multimodal)|(?:image|images|vision|multimodal)(?:\s+(?:input|inputs|content|url|urls|attachments?))?\s+(?:is\s+|are\s+)?(?:not\s+supported|unsupported)|(?:unsupported|invalid)\s+(?:content|input|modality|media)(?:\s+type)?[^\n]*\b(?:image|images|vision|multimodal)|not\s+a\s+vision\s+model|text-only\s+model/i;

function isVisionUnsupportedError(status: number, candidates: Array<string | undefined>): boolean {
  if (status !== 400 && status !== 422) return false;
  const combined = candidates.filter((c): c is string => Boolean(c && c.trim())).join("\n");
  if (!combined) return false;
  return VISION_UNSUPPORTED_PATTERN.test(combined);
}

export function extractOpenRouterError(status: number, bodyText: string): OpenRouterError {
  let detail = "";
  let provider: string | undefined;
  let errorType: string | undefined;
  let providerCode: string | undefined;
  let upstreamMessage: string | undefined;

  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: unknown;
        type?: unknown;
        code?: unknown;
        metadata?: {
          provider_name?: unknown;
          error_type?: unknown;
          provider_code?: unknown;
          raw?: unknown;
        };
      };
    };
    const err = parsed.error;
    if (err && typeof err === "object") {
      if (typeof err.message === "string") detail = err.message.trim();
      const metadata = err.metadata;
      if (metadata && typeof metadata === "object") {
        if (typeof metadata.provider_name === "string" && metadata.provider_name.trim()) {
          provider = metadata.provider_name.trim();
        }
        if (typeof metadata.error_type === "string" && metadata.error_type.trim()) {
          errorType = metadata.error_type.trim();
        }
        if (typeof metadata.provider_code === "string" && metadata.provider_code.trim()) {
          providerCode = metadata.provider_code.trim();
        } else if (typeof metadata.provider_code === "number") {
          providerCode = String(metadata.provider_code);
        }
        if (typeof metadata.raw === "string" && metadata.raw.trim()) {
          const trimmedRaw = metadata.raw.trim();
          let upstream: Record<string, unknown> | null = null;
          try {
            const candidate = JSON.parse(trimmedRaw) as unknown;
            if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
              upstream = candidate as Record<string, unknown>;
            }
          } catch {
            upstream = null;
          }
          if (upstream) {
            const nestedError = upstream.error;
            const reason =
              (nestedError && typeof nestedError === "object" && typeof (nestedError as {message?: unknown}).message === "string"
                ? (nestedError as {message: string}).message
                : undefined) ||
              (typeof upstream.message === "string" ? upstream.message : undefined) ||
              (typeof upstream.detail === "string" ? upstream.detail : undefined) ||
              (typeof upstream.error === "string" ? upstream.error : undefined);
            if (reason && reason.trim()) {
              upstreamMessage = reason.trim();
            }
          } else if (!trimmedRaw.startsWith("{")) {
            upstreamMessage = trimmedRaw;
          }
        }
      }
      if (!errorType && typeof err.type === "string" && err.type.trim()) {
        errorType = err.type.trim();
      }
      if (!providerCode && (typeof err.code === "string" || typeof err.code === "number")) {
        const codeStr = String(err.code).trim();
        if (codeStr) providerCode = codeStr;
      }
    }
  } catch {
    detail = bodyText.trim();
  }

  const visionUnsupported = isVisionUnsupportedError(status, [
    detail,
    upstreamMessage,
    errorType,
    providerCode,
  ]);

  let message: string;
  if (status === 401 || status === 403 || /invalid.*key|unauthorized|auth/i.test(detail)) {
    message = "OpenRouter API key is missing or invalid. Check your key in OmachatGPT Settings.";
  } else if (status === 402 || /insufficient.*credit|balance/i.test(detail)) {
    message = "Your OpenRouter account is out of credits. Top up at openrouter.ai and try again.";
  } else if (status === 429 || /rate.?limit/i.test(detail)) {
    message = "OpenRouter rate limit reached. Wait a moment or try another model.";
  } else if (visionUnsupported) {
    message =
      "This model doesn’t support image inputs. Switch to a vision-capable OpenRouter model and click Retry.";
  } else {
    message = detail || `OpenRouter request failed (HTTP ${status}).`;
  }

  if (!upstreamMessage && detail && detail !== message) {
    upstreamMessage = detail;
  }

  const lines: string[] = [message];
  if (status > 0) lines.push(`HTTP status: ${status}`);
  if (provider) lines.push(`Provider: ${provider}`);
  if (errorType) lines.push(`Error type: ${errorType}`);
  if (providerCode) lines.push(`Provider code: ${providerCode}`);
  if (upstreamMessage && upstreamMessage !== message) lines.push(`Upstream message: ${upstreamMessage}`);

  const details: ErrorDetails = {
    ...(status > 0 ? {status} : {}),
    ...(provider ? {provider} : {}),
    ...(errorType ? {errorType} : {}),
    ...(providerCode ? {providerCode} : {}),
    ...(upstreamMessage ? {upstreamMessage} : {}),
    ...(visionUnsupported ? {isVisionUnsupported: true} : {}),
    summary: lines.join("\n"),
  };

  return new OpenRouterError(message, status, bodyText, details, visionUnsupported);
}

type ResolvedAttachment =
  | {kind: "data"; data: Buffer}
  | {kind: "omitted"}
  | {kind: "unavailable"};

async function resolveAttachments(
  messages: ChatMessage[],
  currentTurnUserIndex: number,
  attachmentDataLoader?: (attachment: ImageAttachment) => Promise<Buffer | null> | Buffer | null,
): Promise<ResolvedAttachment[][]> {
  const resolved: ResolvedAttachment[][] = messages.map((m) =>
    Array.from({length: m.attachments?.length ?? 0}, () => ({kind: "omitted" as const})),
  );
  let combinedBytes = 0;

  if (
    currentTurnUserIndex >= 0 &&
    currentTurnUserIndex < messages.length &&
    messages[currentTurnUserIndex]?.role === "user"
  ) {
    const currentAttachments = messages[currentTurnUserIndex]?.attachments ?? [];
    for (let i = 0; i < currentAttachments.length; i++) {
      const attachment = currentAttachments[i]!;
      const data = attachmentDataLoader ? await attachmentDataLoader(attachment) : null;
      if (data) {
        resolved[currentTurnUserIndex]![i] = {kind: "data", data};
        combinedBytes += data.length;
      } else {
        resolved[currentTurnUserIndex]![i] = {kind: "unavailable"};
      }
    }
  }

  let replayedEarlierImages = 0;
  let budgetExhausted = false;

  for (let msgIdx = messages.length - 1; msgIdx >= 0; msgIdx--) {
    if (msgIdx === currentTurnUserIndex) continue;
    const message = messages[msgIdx]!;
    const attachments = message.attachments ?? [];
    if (message.role !== "user" || attachments.length === 0) continue;

    for (let attIdx = attachments.length - 1; attIdx >= 0; attIdx--) {
      if (budgetExhausted || replayedEarlierImages >= ImageAttachmentLimits.maxReplayedEarlierImages) {
        resolved[msgIdx]![attIdx] = {kind: "omitted"};
        continue;
      }
      const attachment = attachments[attIdx]!;
      const data = attachmentDataLoader ? await attachmentDataLoader(attachment) : null;
      if (!data) {
        resolved[msgIdx]![attIdx] = {kind: "unavailable"};
        continue;
      }
      if (combinedBytes + data.length <= ImageAttachmentLimits.maxCombinedReplayBytes) {
        resolved[msgIdx]![attIdx] = {kind: "data", data};
        combinedBytes += data.length;
        replayedEarlierImages += 1;
      } else {
        resolved[msgIdx]![attIdx] = {kind: "omitted"};
        budgetExhausted = true;
      }
    }
  }

  return resolved;
}

function serializeMessageContent(
  message: ChatMessage,
  resolvedAttachments: ResolvedAttachment[],
): string | Array<Record<string, unknown>> {
  const attachments = message.attachments ?? [];
  if (message.role !== "user" || attachments.length === 0) {
    return message.text;
  }
  const parts: Array<Record<string, unknown>> = [];
  if (message.text.length > 0) {
    parts.push({type: "text", text: message.text});
  }
  for (let i = 0; i < attachments.length; i++) {
    const attachment = attachments[i]!;
    const resolved = resolvedAttachments[i] ?? {kind: "omitted" as const};
    if (resolved.kind === "data") {
      const dataUrl = `data:${attachment.mediaType};base64,${resolved.data.toString("base64")}`;
      parts.push({
        type: "image_url",
        image_url: {url: dataUrl},
      });
    } else if (resolved.kind === "omitted") {
      parts.push({type: "text", text: "[Earlier image omitted]"});
    } else {
      parts.push({type: "text", text: "[Image unavailable]"});
    }
  }
  return parts.length > 0 ? parts : message.text;
}

function isBeamModel(model: string): boolean {
  return model.startsWith("reflection/beam-");
}

function beamQuotedHistoryEntry(message: ChatMessage): string {
  const speaker = message.role === "user" ? "User" : "Assistant";
  const parts: string[] = [];
  if (message.text) parts.push(message.text);
  if (message.attachments && message.attachments.length > 0) {
    for (let i = 0; i < message.attachments.length; i++) {
      parts.push("[Earlier image omitted]");
    }
  }
  return `${speaker}: ${parts.join("\n")}`;
}

function isCacheControlRejection(error: unknown): error is OpenRouterError {
  return (
    error instanceof OpenRouterError &&
    (error.status === 400 || error.status === 422) &&
    /cache.?control/i.test(error.rawBody)
  );
}

function appendSearchGuidance(guidance: string, apiMessages: Array<Record<string, unknown>>): void {
  for (let i = apiMessages.length - 1; i >= 0; i--) {
    const msg = apiMessages[i];
    if (msg?.role === "user") {
      if (typeof msg.content === "string") {
        msg.content = msg.content ? `${msg.content}\n\n${guidance}` : guidance;
      } else if (Array.isArray(msg.content)) {
        msg.content = [...msg.content, {type: "text", text: guidance}];
      } else {
        msg.content = guidance;
      }
      return;
    }
  }
  apiMessages.push({role: "user", content: guidance});
}

async function runSingleStream(
  options: OpenRouterStreamOptions,
  extraBody: Record<string, unknown>,
  emitContentDeltas: boolean,
  includeCacheControl = true,
  searchFocusGuidance?: string,
): Promise<SingleStreamResult> {
  const fetchFn = options.fetchImpl || globalThis.fetch;
  const replayReasoning = isBeamModel(options.model);
  let messages: ChatMessage[] = options.messages.map((message) => ({...message}));
  if (replayReasoning) {
    let lastMissing = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg && msg.role === "assistant" && !msg.reasoning) {
        lastMissing = i;
        break;
      }
    }
    if (lastMissing >= 0) {
      const history = messages
        .slice(0, lastMissing + 1)
        .map(beamQuotedHistoryEntry)
        .join("\n\n");
      const context = `[Earlier conversation, supplied as context only:\n${history}\nEnd of earlier conversation.]\n\n`;
      messages = messages.slice(lastMissing + 1);
      if (messages[0]?.role === "user") {
        messages[0] = {...messages[0], text: context + messages[0].text};
      } else {
        messages.unshift({id: "beam-history", role: "user", text: context});
      }
    }
  }

  let currentTurnUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      currentTurnUserIndex = i;
      break;
    }
  }
  const resolvedAttachments = await resolveAttachments(
    messages,
    currentTurnUserIndex,
    options.attachmentDataLoader,
  );

  const apiMessages: Array<Record<string, unknown>> = [
    {role: "system", content: options.instructions},
    ...messages.map((message, idx) => ({
      role: message.role,
      content: serializeMessageContent(message, resolvedAttachments[idx] ?? []),
      ...(replayReasoning && message.role === "assistant" && message.reasoning ? {reasoning: message.reasoning} : {}),
    })),
  ];
  if (searchFocusGuidance) {
    appendSearchGuidance(searchFocusGuidance, apiMessages);
  }

  const requestBody: Record<string, unknown> = {
    model: options.model,
    messages: apiMessages,
    stream: true,
    reasoning: {effort: "low", exclude: !replayReasoning},
    ...(includeCacheControl && messages.length > 0 ? {cache_control: {type: "ephemeral"}} : {}),
    ...extraBody,
  };

  const authScheme = ["Bear", "er"].join("");
  const response = await fetchFn(OPENROUTER_API_URL, {
    method: "POST",
    headers: {
      Authorization: `${authScheme} ${options.key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/dpellerin/OmachatGPT",
      "X-Title": "OmachatGPT",
    },
    body: JSON.stringify(requestBody),
    signal: options.signal,
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    throw extractOpenRouterError(response.status, errorBody);
  }

  if (!response.body) {
    throw new Error("OpenRouter returned an empty response stream.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  const toolCalls = new Map<number, ToolCallAccumulator>();
  const citations: Array<{url: string; title: string}> = [];
  const seenUrls = new Set<string>();

  const recordAnnotations = (annotations: unknown) => {
    if (!Array.isArray(annotations)) return;
    for (const entry of annotations) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as {
        type?: string;
        url_citation?: {url?: string; title?: string};
        url?: string;
        title?: string;
      };
      const citation = record.url_citation || record;
      const url = typeof citation.url === "string" ? citation.url.trim() : "";
      if (!/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;
      seenUrls.add(url);
      const title =
        typeof citation.title === "string" && citation.title.trim()
          ? citation.title.trim()
          : new URL(url).hostname.replace(/^www\./, "");
      citations.push({url, title});
      options.onCitation?.({refId: `or-${citations.length}`, url, title});
    }
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return;
    let parsed: {
      error?: {message?: string};
      choices?: Array<{
        delta?: {
          content?: string | null;
          reasoning?: string | null;
          reasoning_content?: string | null;
          annotations?: unknown;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: {name?: string; arguments?: string};
          }>;
        };
        message?: {annotations?: unknown};
      }>;
    };
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    if (parsed.error?.message) {
      const code = (parsed.error as {code?: unknown}).code;
      const status = typeof code === "number" && code >= 400 && code < 600 ? code : 0;
      throw extractOpenRouterError(status, payload);
    }
    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (replayReasoning) {
      const reasoningText =
        typeof choice.delta?.reasoning === "string"
          ? choice.delta.reasoning
          : typeof choice.delta?.reasoning_content === "string"
            ? choice.delta.reasoning_content
            : "";
      if (reasoningText) {
        reasoning += reasoningText;
      }
    }
    recordAnnotations(choice.delta?.annotations);
    recordAnnotations(choice.message?.annotations);

    if (Array.isArray(choice.delta?.tool_calls)) {
      for (const call of choice.delta.tool_calls) {
        const idx = typeof call.index === "number" ? call.index : 0;
        const current = toolCalls.get(idx) || {id: call.id || `call_${idx}`, name: "", argumentsText: ""};
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.argumentsText += call.function.arguments;
        toolCalls.set(idx, current);
      }
    }

    const deltaText = choice.delta?.content;
    if (typeof deltaText === "string" && deltaText.length > 0) {
      content += deltaText;
      if (emitContentDeltas && toolCalls.size === 0) {
        options.onDelta(deltaText);
      }
    }
  };

  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      processLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split("\n")) processLine(line);
  }

  return {
    reasoning,
    content,
    toolCalls: Array.from(toolCalls.values()),
    citations,
  };
}

async function runWithCacheControlFallback(
  options: OpenRouterStreamOptions,
  extraBody: Record<string, unknown>,
  emitContentDeltas: boolean,
  cacheState: {includeCacheControl: boolean},
  searchFocusGuidance?: string,
): Promise<SingleStreamResult> {
  try {
    return await runSingleStream(
      options,
      extraBody,
      emitContentDeltas,
      cacheState.includeCacheControl,
      searchFocusGuidance,
    );
  } catch (error) {
    if (cacheState.includeCacheControl && isCacheControlRejection(error)) {
      cacheState.includeCacheControl = false;
      return runSingleStream(options, extraBody, emitContentDeltas, false, searchFocusGuidance);
    }
    throw error;
  }
}

export async function streamOpenRouterTurn(options: OpenRouterStreamOptions): Promise<string> {
  const cacheState = {includeCacheControl: true};
  let firstPass: SingleStreamResult;
  try {
    firstPass = await runWithCacheControlFallback(
      options,
      {tools: [WEB_SEARCH_TOOL], tool_choice: "auto"},
      true,
      cacheState,
    );
  } catch (error) {
    const status = (error as {status?: number}).status;
    const rawBody = String((error as {rawBody?: string}).rawBody || error);
    const isVisionUnsupported = error instanceof OpenRouterError && error.isVisionUnsupported;
    // Some open-weight providers on OpenRouter reject tool definitions with HTTP 400/404.
    // Retry immediately as a pure chat request so the model still works seamlessly,
    // unless the error is specifically a vision-unsupported error.
    if (
      !isVisionUnsupported &&
      (status === 400 || (/tool|function/i.test(rawBody) && status !== 401 && status !== 402 && status !== 429))
    ) {
      firstPass = await runWithCacheControlFallback(options, {}, true, cacheState);
    } else {
      throw error;
    }
  }

  const searchCall = firstPass.toolCalls.find((call) => call.name === "web_search");
  if (!searchCall) {
    options.onReasoning?.(firstPass.reasoning);
    return appendMissingCitations(firstPass.content, firstPass.citations);
  }

  let query = "";
  try {
    const parsedArgs = JSON.parse(searchCall.argumentsText || "{}") as {query?: string};
    query = typeof parsedArgs.query === "string" ? parsedArgs.query.trim() : "";
  } catch {
    query = "";
  }

  options.onSearching();

  const searchFocusGuidance = query
    ? `The user's question requires current web information (search focus: "${query}"). Use the provided web search results and cite sources with Markdown links.`
    : undefined;

  const secondPass = await runWithCacheControlFallback(
    options,
    {plugins: [{id: "web", max_results: 5}]},
    true,
    cacheState,
    searchFocusGuidance,
  );

  options.onReasoning?.(secondPass.reasoning);
  return appendMissingCitations(secondPass.content, secondPass.citations);
}

function appendMissingCitations(content: string, citations: Array<{url: string; title: string}>): string {
  const trimmed = content.trim();
  if (!trimmed || !citations.length) return content;
  const unreferenced = citations.filter(({url}) => !trimmed.includes(url));
  if (!unreferenced.length) return content;
  const links = unreferenced
    .slice(0, 4)
    .map(({url, title}) => `[${title.replace(/[\[\]]/g, "")}](${url})`)
    .join(" · ");
  const suffix = `\n\nSources: ${links}`;
  return `${content}${suffix}`;
}
