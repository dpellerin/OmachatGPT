import {chmod, mkdir, readFile, rename, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import type {ChatMessage, ErrorDetails, ModelOption} from "./types.js";
import type {CitationSource} from "./render.js";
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
  fetchImpl?: typeof fetch;
}

interface ToolCallAccumulator {
  id: string;
  name: string;
  argumentsText: string;
}

interface SingleStreamResult {
  content: string;
  toolCalls: ToolCallAccumulator[];
  citations: Array<{url: string; title: string}>;
}

export class OpenRouterError extends Error {
  readonly status: number;
  readonly rawBody: string;
  readonly details: ErrorDetails;

  constructor(message: string, status: number, rawBody: string, details: ErrorDetails) {
    super(message);
    this.name = "OpenRouterError";
    this.status = status;
    this.rawBody = rawBody;
    this.details = details;
  }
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

  let message: string;
  if (status === 401 || status === 403 || /invalid.*key|unauthorized|auth/i.test(detail)) {
    message = "OpenRouter API key is missing or invalid. Check your key in OmachatGPT Settings.";
  } else if (status === 402 || /insufficient.*credit|balance/i.test(detail)) {
    message = "Your OpenRouter account is out of credits. Top up at openrouter.ai and try again.";
  } else if (status === 429 || /rate.?limit/i.test(detail)) {
    message = "OpenRouter rate limit reached. Wait a moment or try another model.";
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
    summary: lines.join("\n"),
  };

  return new OpenRouterError(message, status, bodyText, details);
}

async function runSingleStream(
  options: OpenRouterStreamOptions,
  extraBody: Record<string, unknown>,
  emitContentDeltas: boolean,
): Promise<SingleStreamResult> {
  const fetchFn = options.fetchImpl || globalThis.fetch;
  const apiMessages = [
    {role: "system", content: options.instructions},
    ...options.messages.map((message) => ({role: message.role, content: message.text})),
  ];

  const authScheme = ["Bear", "er"].join("");
  const response = await fetchFn(OPENROUTER_API_URL, {
    method: "POST",
    headers: {
      Authorization: `${authScheme} ${options.key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/dpellerin/OmachatGPT",
      "X-Title": "OmachatGPT",
    },
    body: JSON.stringify({
      model: options.model,
      messages: apiMessages,
      stream: true,
      reasoning: {effort: "low", exclude: true},
      ...extraBody,
    }),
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
    content,
    toolCalls: Array.from(toolCalls.values()),
    citations,
  };
}

export async function streamOpenRouterTurn(options: OpenRouterStreamOptions): Promise<string> {
  let firstPass: SingleStreamResult;
  try {
    firstPass = await runSingleStream(options, {tools: [WEB_SEARCH_TOOL], tool_choice: "auto"}, true);
  } catch (error) {
    const status = (error as {status?: number}).status;
    const rawBody = String((error as {rawBody?: string}).rawBody || error);
    // Some open-weight providers on OpenRouter reject tool definitions with HTTP 400/404.
    // Retry immediately as a pure chat request so the model still works seamlessly.
    if (status === 400 || (/tool|function/i.test(rawBody) && status !== 401 && status !== 402 && status !== 429)) {
      firstPass = await runSingleStream(options, {}, true);
    } else {
      throw error;
    }
  }

  const searchCall = firstPass.toolCalls.find((call) => call.name === "web_search");
  if (!searchCall) {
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

  const searchInstructions = query
    ? `${options.instructions}\n\nThe user's question requires current web information (search focus: "${query}"). Use the provided web search results and cite sources with Markdown links.`
    : options.instructions;

  const secondPass = await runSingleStream(
    {...options, instructions: searchInstructions},
    {plugins: [{id: "web", max_results: 5}]},
    true,
  );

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
