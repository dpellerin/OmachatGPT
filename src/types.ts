export type Role = "user" | "assistant";

export type HistoryRetention = "7d" | "30d" | "90d" | "1y" | "forever";

export interface ModelOption {
  model: string;
  displayName: string;
  provider?: "openrouter";
}

export interface ImageAttachment {
  id: string;
  mediaType: string;
  width: number;
  height: number;
  byteSize: number;
  fileName: string;
  previewUrl?: string;
}

export interface DraftImageAttachment extends ImageAttachment {
  data: Buffer;
}

export interface StagedImagePreview extends ImageAttachment {
  previewUrl: string;
}

export interface ChatMessage {
  id: string;
  role: Role;
  text: string;
  attachments?: ImageAttachment[];
  reasoning?: string;
}

export interface ErrorDetails {
  status?: number;
  provider?: string;
  errorType?: string;
  providerCode?: string;
  upstreamMessage?: string;
  isVisionUnsupported?: boolean;
  summary: string;
}

export interface SavedConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  messages: ChatMessage[];
}

export interface HistoryMatchRange {
  start: number;
  end: number;
}

export interface HistoryEntry {
  id: string;
  title: string;
  updatedAt: string;
  preview: string;
  model: string;
  messageCount: number;
  titleMatchRanges: HistoryMatchRange[];
  previewMatchRanges: HistoryMatchRange[];
  firstMatchingMessageId: string | null;
}

export interface ActiveStateRecord {
  version: 4;
  activeConversationId: string | null;
  model: string;
  retention: HistoryRetention;
  updatedAt: string;
}

export interface PersistedState {
  version: 4;
  conversationId: string | null;
  title?: string;
  createdAt?: string;
  model: string;
  retention: HistoryRetention;
  updatedAt: string;
  messages: ChatMessage[];
}
