import {chmod, mkdir, readFile, rename, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {homedir} from "node:os";
import type {ChatMessage, PersistedState} from "./types.js";

export const STATE_VERSION = 3;

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OMACHATGPT_STATE_DIR) return env.OMACHATGPT_STATE_DIR;
  if (env.SPEEDCHAT_STATE_DIR) return env.SPEEDCHAT_STATE_DIR;
  const root = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(root, "omachatgpt");
}

export function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), "state.json");
}

export async function loadState(path = statePath()): Promise<PersistedState | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<PersistedState>;
    if (parsed.version !== STATE_VERSION || typeof parsed.threadId !== "string" || !parsed.threadId) return null;
    if (typeof parsed.model !== "string" || !parsed.model || typeof parsed.updatedAt !== "string") return null;
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter((m): m is ChatMessage =>
          Boolean(
            m &&
              typeof m === "object" &&
              typeof m.id === "string" &&
              (m.role === "user" || m.role === "assistant") &&
              typeof m.text === "string",
          ))
      : undefined;
    return {
      version: STATE_VERSION,
      threadId: parsed.threadId,
      model: parsed.model,
      updatedAt: parsed.updatedAt,
      ...(messages ? {messages} : {}),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

export async function saveState(
  threadId: string,
  model: string,
  path = statePath(),
  messages?: ChatMessage[],
): Promise<void> {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const temporary = `${path}.${process.pid}.tmp`;
  const data: PersistedState = {
    version: STATE_VERSION,
    threadId,
    model,
    updatedAt: new Date().toISOString(),
    ...(messages ? {messages} : {}),
  };
  await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, {mode: 0o600});
  await chmod(temporary, 0o600);
  await rename(temporary, path);
  await chmod(path, 0o600);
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
