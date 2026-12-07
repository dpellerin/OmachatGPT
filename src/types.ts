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

export interface PersistedState {
  version: 3;
  threadId: string;
  model: string;
  updatedAt: string;
  messages?: ChatMessage[];
}
