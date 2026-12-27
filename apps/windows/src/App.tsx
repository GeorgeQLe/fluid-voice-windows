import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  Cpu,
  Download,
  History,
  KeyRound,
  Keyboard,
  Mic,
  RefreshCw,
  Save,
  Settings,
  Square,
  Trash2,
  Wand2,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./tauri";
import { createRecordingControls, type RecordingRequest } from "./recording-controls";
import type {
  AppSettings,
  AppStatus,
  DictationResult,
  EnhancementProvider,
  HistoryEntry,
  ModelCacheStatus,
  ModelDownloadProgress,
  PromptProfile,
  RecordingSnapshot
} from "./types";

type Tab = "dictation" | "models" | "enhancement" | "history";

const tabs: Array<{ id: Tab; label: string; icon: typeof Mic }> = [
  { id: "dictation", label: "Dictation", icon: Mic },
  { id: "models", label: "Models", icon: Cpu },
  { id: "enhancement", label: "Enhancement", icon: Wand2 },
  { id: "history", label: "History", icon: History }
];

export function App() {
  const isOverlay = safeWindowLabel() === "overlay";
  return isOverlay ? <OverlayView /> : <MainView />;
}

function MainView() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [activeTab, setActiveTab] = useState<Tab>("dictation");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<DictationResult | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, ModelDownloadProgress>>(
    {}
  );
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const statusRef = useRef<AppStatus | null>(null);
  const busyRef = useRef<string | null>(null);

  // One owner for the transcript, including requests from the overlay.
  const controls = useMemo(() => createRecordingControls({
    currentId: () => statusRef.current?.recording?.id,
    finish: () => api.finishDictation(true),
    cancel: () => api.cancelDictation(),
    begin: (action) => {
      setBusy(action === "finish" ? "Transcribing" : "Canceling");
      setError(null);
    },
    stopped: (result) => {
      setStatus((current) => current ? { ...current, recording: null } : current);
      if (result) {
        setLastResult(result);
        if (result.insertionError || result.historyError || result.enhancementError) {
          setActiveTab("dictation");
        }
      }
    },
    refresh,
    failed: (caught) => setError(errorMessage(caught)),
    done: () => setBusy(null)
  }), []);

  useEffect(() => {
    void refresh();
    const unlistenProgress = listen<ModelDownloadProgress>("model-download-progress", (event) => {
      setDownloadProgress((current) => ({
        ...current,
        [event.payload.modelId]: event.payload
      }));
    });
    const unlistenHotkey = listen("dictation-hotkey-toggle", () => {
      void handleHotkeyToggle();
    });
    const unlistenOverlay = getCurrentWindow().listen<RecordingRequest>(
      "dictation-control",
      ({ payload }) => void controls.request(payload)
    );
    return () => {
      void unlistenProgress.then((dispose) => dispose());
      void unlistenHotkey.then((dispose) => dispose());
      void unlistenOverlay.then((dispose) => dispose());
    };
  }, []);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  async function refresh() {
    setBusy("Refreshing");
    setError(null);
    try {
      const nextStatus = await api.getAppStatus();
      setStatus(nextStatus);
      const entries = await api.listHistory(nextStatus.settings.history.maxItems);
      setHistory(entries);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function handleHotkeyToggle() {
    const currentStatus = statusRef.current;
    if (!currentStatus || busyRef.current) return;

    if (currentStatus.recording) {
      await controls.request({ action: "finish", recordingId: currentStatus.recording.id });
    } else {
      await startDictation();
    }
  }

  async function persistSettings(next: AppSettings) {
    setStatus((current) => (current ? { ...current, settings: next } : current));
    try {
      const saved = await api.saveSettings(next);
      setStatus((current) => (current ? { ...current, settings: saved } : current));
    } catch (caught) {
      setError(errorMessage(caught));
      await refresh();
    }
  }

  async function startDictation() {
    if (controls.pending()) return;
    if (controls.needsRecovery()) {
      setActiveTab("dictation");
      return;
    }
    setBusy("Recording");
    setError(null);
    setLastResult(null);
    try {
      const recording = await api.startDictation();
      setStatus((current) => (current ? { ...current, recording } : current));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }


  async function downloadModel(model: ModelCacheStatus) {
    const modelId = model.model.id;
    setBusy(`Downloading ${model.model.name}`);
    setError(null);
    try {
      await api.downloadModel(modelId);
      const models = await api.listModels();
      setStatus((current) => (current ? { ...current, models } : current));
    } catch (caught) {
      const message = errorMessage(caught);
      if (message !== "model download canceled") {
        setError(message);
      }
    } finally {
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[modelId];
        return next;
      });
      setBusy(null);
    }
  }

  async function cancelModelDownload(model: ModelCacheStatus) {
    const modelId = model.model.id;
    setBusy(`Canceling ${model.model.name}`);
    setError(null);
    try {
      await api.cancelModelDownload(modelId);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[modelId];
        return next;
      });
      setBusy(null);
    }
  }

  async function clearModels(modelId?: string) {
    setBusy("Clearing models");
    setError(null);
    try {
      const models = await api.clearModelCache(modelId);
      setStatus((current) => (current ? { ...current, models } : current));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function saveApiKey() {
    if (!status || !apiKeyDraft.trim()) return;
    setBusy("Saving key");
    setError(null);
    try {
      await api.setApiKey(secretKeyForProvider(status.settings.enhancement.provider), apiKeyDraft);
      setApiKeyDraft("");
      await refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function deleteApiKey() {
    if (!status) return;
    setBusy("Deleting key");
    setError(null);
    try {
      await api.deleteApiKey(secretKeyForProvider(status.settings.enhancement.provider));
      await refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function clearHistory() {
    setBusy("Clearing history");
    setError(null);
    try {
      await api.clearHistory();
      setHistory([]);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  const settings = status?.settings;
  const selectedModel = useMemo(
    () => status?.models.find((item) => item.model.id === settings?.transcription.modelId),
    [settings?.transcription.modelId, status?.models]
  );

  if (!status || !settings) {
    return (
      <main className="boot">
        <RefreshCw className="spin" size={22} />
        <span>Loading FluidVoice</span>
        {error ? <p className="errorText">{error}</p> : null}
      </main>
    );
  }

  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand">
          <AudioLines size={26} />
          <div>
            <strong>FluidVoice</strong>
            <span>Windows MVP</span>
          </div>
        </div>

        <nav className="tabs" aria-label="Settings sections">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                className={activeTab === tab.id ? "tab active" : "tab"}
                onClick={() => setActiveTab(tab.id)}
                type="button"
              >
                <Icon size={18} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="statusStrip">
          <StatusDot ok={selectedModel?.isDownloaded ?? false} />
          <span>{selectedModel?.isDownloaded ? "Model ready" : "Model missing"}</span>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <h1>{tabs.find((tab) => tab.id === activeTab)?.label}</h1>
            <p>{busy ?? "Ready"}</p>
          </div>
          <button className="iconButton" type="button" onClick={refresh} title="Refresh">
            <RefreshCw size={18} className={busy === "Refreshing" ? "spin" : ""} />
          </button>
        </header>

        {error ? (
          <div className="banner error">
            <AlertTriangle size={18} />
            <span>{error}</span>
          </div>
        ) : null}

        {status.devicesError ? (
          <div className="banner warning">
            <AlertTriangle size={18} />
            <span>{status.devicesError}</span>
          </div>
        ) : null}

        {activeTab === "dictation" ? (
          <DictationPanel
            status={status}
            lastResult={lastResult}
            onDismiss={controls.needsRecovery() ? () => {
              controls.acknowledgeTranscript();
              setLastResult(null);
            } : undefined}
            onStart={startDictation}
            onFinish={() => controls.request({ action: "finish", recordingId: status.recording?.id })}
            onCancel={() => controls.request({ action: "cancel", recordingId: status.recording?.id })}
            onSettings={persistSettings}
          />
        ) : null}

        {activeTab === "models" ? (
          <ModelsPanel
            settings={settings}
            models={status.models}
            progress={downloadProgress}
            onDownload={downloadModel}
            onCancelDownload={cancelModelDownload}
            onClear={clearModels}
            onSettings={persistSettings}
          />
        ) : null}

        {activeTab === "enhancement" ? (
          <EnhancementPanel
            status={status}
            apiKeyDraft={apiKeyDraft}
            onDraftChange={setApiKeyDraft}
            onSaveKey={saveApiKey}
            onDeleteKey={deleteApiKey}
            onSettings={persistSettings}
          />
        ) : null}

        {activeTab === "history" ? (
          <HistoryPanel entries={history} onClear={clearHistory} />
        ) : null}
      </section>
    </main>
  );
}

function DictationPanel({
  status,
  lastResult,
  onDismiss,
  onStart,
  onFinish,
  onCancel,
  onSettings
}: {
  status: AppStatus;
  lastResult: DictationResult | null;
  onDismiss: (() => void) | undefined;
  onStart: () => Promise<void>;
  onFinish: () => Promise<void>;
  onCancel: () => Promise<void>;
  onSettings: (settings: AppSettings) => Promise<void>;
}) {
  const { settings } = status;
  const isRecording = Boolean(status.recording);
  const transcript = useRef<HTMLTextAreaElement>(null);
  const warning = Boolean(lastResult?.insertionError || lastResult?.historyError || lastResult?.enhancementError);

  useEffect(() => {
    if (warning) {
      transcript.current?.focus();
      transcript.current?.scrollIntoView({ block: "center" });
    }
  }, [lastResult, warning]);

  return (
    <div className="sectionGrid">
      <section className="panel commandPanel">
        <div className="recordingMeter">
          <div
            className={isRecording ? "pulseRing live" : "pulseRing"}
            style={{ "--level": status.recording?.level.rms ?? 0 } as React.CSSProperties}
          >
            <Mic size={42} />
          </div>
          <div>
            <h2>{isRecording ? "Recording" : "Idle"}</h2>
            <p>{isRecording ? formatDuration(status.recording?.durationMs ?? 0) : "Toggle mode"}</p>
          </div>
        </div>

        <div className="buttonRow">
          {!isRecording ? (
            <button className="primaryButton" type="button" disabled={Boolean(onDismiss)} onClick={onStart}>
              <Mic size={18} />
              Start
            </button>
          ) : (
            <>
              <button className="primaryButton" type="button" onClick={onFinish}>
                <Square size={18} />
                Finish
              </button>
              <button className="secondaryButton" type="button" onClick={onCancel}>
                <X size={18} />
                Cancel
              </button>
            </>
          )}
        </div>
      </section>

      <section className="panel">
        <PanelHeading icon={Settings} title="Input" />
        <label className="field">
          <span>Microphone</span>
          <select
            value={settings.inputDeviceId ?? ""}
            onChange={(event) =>
              onSettings({ ...settings, inputDeviceId: event.target.value || null })
            }
          >
            <option value="">Default input</option>
            {status.devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
                {device.isDefault ? " (default)" : ""}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Language</span>
          <select
            value={settings.language}
            onChange={(event) => onSettings({ ...settings, language: event.target.value })}
          >
            <option value="auto">Auto</option>
            <option value="en">English</option>
            <option value="es">Spanish</option>
            <option value="fr">French</option>
            <option value="de">German</option>
          </select>
        </label>
      </section>

      <section className="panel">
        <PanelHeading icon={Keyboard} title="Hotkey" />
        <label className="toggleLine">
          <input
            type="checkbox"
            checked={settings.hotkey.enabled}
            onChange={(event) =>
              onSettings({
                ...settings,
                hotkey: { ...settings.hotkey, enabled: event.target.checked, mode: "toggle" }
              })
            }
          />
          <span>Enabled</span>
        </label>
        <label className="field">
          <span>Shortcut</span>
          <input
            value={settings.hotkey.shortcut}
            onChange={(event) =>
              onSettings({
                ...settings,
                hotkey: { ...settings.hotkey, shortcut: event.target.value, mode: "toggle" }
              })
            }
          />
        </label>
        <div className="segmented">
          <button
            type="button"
            className={settings.hotkey.mode === "toggle" ? "selected" : ""}
            onClick={() =>
              onSettings({ ...settings, hotkey: { ...settings.hotkey, mode: "toggle" } })
            }
          >
            Toggle
          </button>
        </div>
      </section>

      <section className="panel">
        <PanelHeading icon={Settings} title="Insertion" />
        <label className="field">
          <span>Mode</span>
          <select
            value={settings.insertion.mode}
            onChange={(event) =>
              onSettings({
                ...settings,
                insertion: {
                  ...settings.insertion,
                  mode: event.target.value as AppSettings["insertion"]["mode"]
                }
              })
            }
          >
            <option value="sendInput">SendInput</option>
            <option value="clipboardFallback">Clipboard paste</option>
          </select>
        </label>
        <label className="toggleLine">
          <input
            type="checkbox"
            checked={settings.insertion.restoreClipboard}
            onChange={(event) =>
              onSettings({
                ...settings,
                insertion: { ...settings.insertion, restoreClipboard: event.target.checked }
              })
            }
          />
          <span>Restore clipboard text</span>
        </label>
        <label className="field">
          <span>Typing delay</span>
          <input
            type="number"
            min={0}
            max={250}
            value={settings.insertion.typingDelayMs}
            onChange={(event) =>
              onSettings({
                ...settings,
                insertion: {
                  ...settings.insertion,
                  typingDelayMs: Math.max(0, Number(event.target.value) || 0)
                }
              })
            }
          />
        </label>
      </section>

      {lastResult ? (
        <section className="panel wide" style={warning ? { order: -1 } : undefined}>
          <PanelHeading icon={warning ? AlertTriangle : CheckCircle2} title="Last Dictation" />
          <textarea ref={transcript} className="transcriptBox" readOnly value={lastResult.finalText} />
          {lastResult.enhancementError ? (
            <p className="inlineWarning">{lastResult.enhancementError}</p>
          ) : null}
          {lastResult.insertionError ? (
            <p className="inlineWarning">
              Text insertion failed. {lastResult.insertionError}
            </p>
          ) : null}
          {lastResult.historyError ? (
            <p className="inlineWarning">History could not be saved. {lastResult.historyError}</p>
          ) : null}
          {onDismiss ? (
            <>
              <p className="inlineWarning" role="alert">
                This is the only copy. Copy the text before dismissing it to start another recording.
              </p>
              <button type="button" className="secondaryButton" onClick={onDismiss}>
                Dismiss transcript
              </button>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function ModelsPanel({
  settings,
  models,
  progress,
  onDownload,
  onCancelDownload,
  onClear,
  onSettings
}: {
  settings: AppSettings;
  models: ModelCacheStatus[];
  progress: Record<string, ModelDownloadProgress>;
  onDownload: (model: ModelCacheStatus) => Promise<void>;
  onCancelDownload: (model: ModelCacheStatus) => Promise<void>;
  onClear: (modelId?: string) => Promise<void>;
  onSettings: (settings: AppSettings) => Promise<void>;
}) {
  return (
    <div className="modelList">
      {models.map((model) => {
        const active = settings.transcription.modelId === model.model.id;
        const currentProgress = progress[model.model.id];
        const percent =
          currentProgress?.totalBytes && currentProgress.totalBytes > 0
            ? Math.round((currentProgress.downloadedBytes / currentProgress.totalBytes) * 100)
            : null;
        const isDownloading = Boolean(currentProgress);

        return (
          <article key={model.model.id} className={active ? "itemCard selectedCard" : "itemCard"}>
            <div>
              <h2>{model.model.name}</h2>
              <p>
                {model.model.languages} · {model.model.sizeMb} MB · {model.model.recommendedMinRamGb} GB RAM
              </p>
              <span className={model.isDownloaded ? "pill ready" : "pill"}>
                {model.isDownloaded ? "Downloaded" : "Missing"}
              </span>
            </div>
            <div className="itemActions">
              <button
                className="secondaryButton"
                type="button"
                onClick={() =>
                  onSettings({
                    ...settings,
                    transcription: { ...settings.transcription, modelId: model.model.id }
                  })
                }
              >
                <CheckCircle2 size={17} />
                Select
              </button>
              <button
                className="secondaryButton"
                type="button"
                onClick={() => onDownload(model)}
                disabled={model.isDownloaded || isDownloading}
              >
                <Download size={17} />
                {isDownloading ? (percent === null ? "Downloading" : `${percent}%`) : "Download"}
              </button>
              {isDownloading ? (
                <button
                  className="iconButton danger"
                  type="button"
                  title="Cancel download"
                  onClick={() => onCancelDownload(model)}
                >
                  <X size={17} />
                </button>
              ) : null}
              <button
                className="iconButton danger"
                type="button"
                title="Clear model"
                onClick={() => onClear(model.model.id)}
                disabled={!model.isDownloaded}
              >
                <Trash2 size={17} />
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function EnhancementPanel({
  status,
  apiKeyDraft,
  onDraftChange,
  onSaveKey,
  onDeleteKey,
  onSettings
}: {
  status: AppStatus;
  apiKeyDraft: string;
  onDraftChange: (value: string) => void;
  onSaveKey: () => Promise<void>;
  onDeleteKey: () => Promise<void>;
  onSettings: (settings: AppSettings) => Promise<void>;
}) {
  const { settings } = status;
  const secretExists = secretStatusForProvider(status, settings.enhancement.provider);

  return (
    <div className="sectionGrid">
      <section className="panel wide">
        <PanelHeading icon={Wand2} title="Provider" />
        <label className="toggleLine">
          <input
            type="checkbox"
            checked={settings.enhancement.enabled}
            onChange={(event) =>
              onSettings({
                ...settings,
                enhancement: { ...settings.enhancement, enabled: event.target.checked }
              })
            }
          />
          <span>Enhancement enabled</span>
        </label>

        <label className="field">
          <span>Provider</span>
          <select
            value={settings.enhancement.provider}
            onChange={(event) => {
              const provider = event.target.value as EnhancementProvider;
              onSettings({
                ...settings,
                enhancement: {
                  ...settings.enhancement,
                  provider,
                  baseUrl: defaultBaseUrlForProvider(provider, settings.enhancement.baseUrl)
                }
              });
            }}
          >
            <option value="openAi">OpenAI</option>
            <option value="groq">Groq</option>
            <option value="customOpenAiCompatible">Custom</option>
          </select>
        </label>

        <label className="field">
          <span>Base URL</span>
          <input
            value={settings.enhancement.baseUrl}
            onChange={(event) =>
              onSettings({
                ...settings,
                enhancement: { ...settings.enhancement, baseUrl: event.target.value }
              })
            }
          />
        </label>

        <label className="field">
          <span>Model</span>
          <input
            value={settings.enhancement.model}
            onChange={(event) =>
              onSettings({
                ...settings,
                enhancement: { ...settings.enhancement, model: event.target.value }
              })
            }
          />
        </label>
      </section>

      <section className="panel">
        <PanelHeading icon={KeyRound} title="API Key" />
        <div className="statusStrip inline">
          <StatusDot ok={secretExists} />
          <span>{secretExists ? "Stored" : "Not stored"}</span>
        </div>
        <label className="field">
          <span>Key</span>
          <input
            type="password"
            value={apiKeyDraft}
            onChange={(event) => onDraftChange(event.target.value)}
          />
        </label>
        <div className="buttonRow">
          <button className="primaryButton" type="button" onClick={onSaveKey}>
            <Save size={17} />
            Save
          </button>
          <button className="secondaryButton" type="button" onClick={onDeleteKey}>
            <Trash2 size={17} />
            Delete
          </button>
        </div>
      </section>

      <section className="panel">
        <PanelHeading icon={Settings} title="Prompt" />
        <div className="segmented vertical">
          {(["default", "cleanTranscript", "email", "codeComments"] as PromptProfile[]).map(
            (profile) => (
              <button
                key={profile}
                type="button"
                className={settings.enhancement.promptProfile === profile ? "selected" : ""}
                onClick={() =>
                  onSettings({
                    ...settings,
                    enhancement: { ...settings.enhancement, promptProfile: profile }
                  })
                }
              >
                {labelForPrompt(profile)}
              </button>
            )
          )}
        </div>
      </section>
    </div>
  );
}

function HistoryPanel({
  entries,
  onClear
}: {
  entries: HistoryEntry[];
  onClear: () => Promise<void>;
}) {
  return (
    <div className="historyView">
      <div className="listToolbar">
        <span>{entries.length} entries</span>
        <button className="secondaryButton" type="button" onClick={onClear}>
          <Trash2 size={17} />
          Clear
        </button>
      </div>

      <div className="historyList">
        {entries.map((entry) => (
          <article key={entry.id} className="itemCard historyItem">
            <div>
              <h2>{new Date(entry.createdAt).toLocaleString()}</h2>
              <p>{entry.finalText}</p>
            </div>
            <span className={entry.inserted ? "pill ready" : "pill"}>{entry.modelId}</span>
          </article>
        ))}
      </div>
    </div>
  );
}

function OverlayView() {
  const [snapshot, setSnapshot] = useState<RecordingSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      api
        .getRecordingSnapshot()
        .then(setSnapshot)
        .catch((caught) => setError(errorMessage(caught)));
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  async function request(action: RecordingRequest["action"]) {
    if (!snapshot) return;
    setError(null);
    try {
      // No transcript crosses the event bus. The main window owns the command.
      await emitTo({ kind: "Window", label: "main" }, "dictation-control", {
        action, recordingId: snapshot.id
      });
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <main className="overlay">
      <div className="overlayMeter">
        <div className="miniPulse" style={{ "--level": snapshot?.level.rms ?? 0 } as React.CSSProperties}>
          <Mic size={24} />
        </div>
        <div className="overlayText">
          <strong>{snapshot ? formatDuration(snapshot.durationMs) : "Recording"}</strong>
          <div className="levelTrack">
            <span style={{ width: `${Math.min((snapshot?.level.peak ?? 0) * 100, 100)}%` }} />
          </div>
        </div>
      </div>
      <div className="overlayActions">
        <button className="iconButton" type="button" disabled={!snapshot} onClick={() => request("finish")} title="Finish">
          <Square size={18} />
        </button>
        <button className="iconButton danger" type="button" disabled={!snapshot} onClick={() => request("cancel")} title="Cancel">
          <X size={18} />
        </button>
      </div>
      {error ? <span className="overlayError">{error}</span> : null}
    </main>
  );
}

function PanelHeading({ icon: Icon, title }: { icon: typeof Mic; title: string }) {
  return (
    <div className="panelHeading">
      <Icon size={18} />
      <h2>{title}</h2>
    </div>
  );
}

function StatusDot({ ok }: { ok: boolean }) {
  return <span className={ok ? "dot ok" : "dot"} />;
}

function safeWindowLabel() {
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function formatDuration(durationMs: number) {
  const seconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function secretKeyForProvider(provider: EnhancementProvider) {
  if (provider === "openAi") return "openai";
  if (provider === "groq") return "groq";
  return "custom-openai-compatible";
}

function secretStatusForProvider(status: AppStatus, provider: EnhancementProvider) {
  if (provider === "openAi") return status.openaiSecret.exists;
  if (provider === "groq") return status.groqSecret.exists;
  return status.customSecret.exists;
}

function defaultBaseUrlForProvider(provider: EnhancementProvider, current: string) {
  if (provider === "openAi") return "https://api.openai.com/v1";
  if (provider === "groq") return "https://api.groq.com/openai/v1";
  return current;
}

function labelForPrompt(profile: PromptProfile) {
  switch (profile) {
    case "cleanTranscript":
      return "Clean Transcript";
    case "email":
      return "Email";
    case "codeComments":
      return "Code Comments";
    default:
      return "Default";
  }
}
