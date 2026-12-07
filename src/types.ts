export type Role = "user" | "assistant";

export interface ModelOption {
  model: string;
  displayName: string;
  provider?: "openrouter";
}

export interface ChatMessage {
  id: string;
  role: Role;
  text: string;
}

export interface ErrorDetails {
  status?: number;
  provider?: string;
  errorType?: string;
  providerCode?: string;
  upstreamMessage?: string;
  summary: string;
}

export interface PersistedState {
  version: 3;
  threadId: string;
  model: string;
  updatedAt: string;
  messages?: ChatMessage[];
}
