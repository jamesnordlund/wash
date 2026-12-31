export type PiMessage = {
  role: string;
  content?: unknown;
  summary?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  stopReason?: unknown;
  isError?: unknown;
};
export type PiEntry = {
  id: string;
  parentId: string | null;
  type: string;
  message?: PiMessage;
  targetId?: unknown;
  firstKeptEntryId?: unknown;
};
