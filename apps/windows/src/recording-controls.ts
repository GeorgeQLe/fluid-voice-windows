import type { DictationResult } from "./types";

export interface RecordingRequest {
  action: "finish" | "cancel";
  recordingId: string | undefined;
}

interface RecordingHandlers {
  currentId(): string | undefined;
  finish(): Promise<DictationResult>;
  cancel(): Promise<void>;
  begin(action: RecordingRequest["action"]): void;
  stopped(result?: DictationResult): void;
  refresh(): Promise<void>;
  failed(error: unknown): void;
  done(): void;
}

export function createRecordingControls(handlers: RecordingHandlers) {
  let pending = false;
  let completed: string | undefined;

  return {
    pending: () => pending,
    async request({ action, recordingId }: RecordingRequest) {
      if (!recordingId || recordingId !== handlers.currentId()) return;
      if (pending || recordingId === completed) return;
      if (action !== "finish" && action !== "cancel") return;
      pending = true;
      handlers.begin(action);
      try {
        if (action === "finish") {
          const result = await handlers.finish();
          completed = recordingId;
          // Preserve the result even if history is disabled or refreshing it fails.
          handlers.stopped(result);
          await handlers.refresh();
        } else {
          await handlers.cancel();
          completed = recordingId;
          handlers.stopped();
        }
      } catch (error) {
        // Transcription can fail after capture has stopped. Re-read the actual state.
        try {
          await handlers.refresh();
        } finally {
          handlers.failed(error);
        }
      } finally {
        pending = false;
        handlers.done();
      }
    }
  };
}
