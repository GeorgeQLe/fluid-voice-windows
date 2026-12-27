use crate::{
    audio::AudioCaptureService,
    enhancement::EnhancementService,
    history::HistoryStore,
    hotkey::{registration_outcome, HotkeyService},
    model_catalog::ModelCatalog,
    secrets::SecretStore,
    settings::{AppSettings, SettingsStore},
    text_insertion::TextInsertionService,
    transcription::WhisperTranscriptionProvider,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard,
    },
};
use tauri::AppHandle;

pub struct AppState {
    settings: RwLock<AppSettings>,
    pub settings_store: SettingsStore,
    pub history_store: HistoryStore,
    pub models: ModelCatalog,
    pub audio: AudioCaptureService,
    pub transcription: WhisperTranscriptionProvider,
    pub enhancement: EnhancementService,
    pub hotkeys: HotkeyService,
    hotkey_error: RwLock<Option<String>>,
    pub insertion: TextInsertionService,
    pub secrets: SecretStore,
    pub downloads: DownloadRegistry,
}

impl AppState {
    pub fn new(data_dir: PathBuf, app_handle: AppHandle) -> Result<Self, String> {
        let settings_store = SettingsStore::new(&data_dir);
        let settings = settings_store
            .load_or_default()
            .map_err(|error| error.to_string())?;
        let models = ModelCatalog::new(&data_dir);
        let transcription = WhisperTranscriptionProvider::new(models.clone());
        let hotkeys = HotkeyService::new(app_handle);
        // Another program may already own the shortcut. The app still has to start, or
        // there would be no way to choose a different one.
        let hotkey_error = registration_outcome(hotkeys.apply(&settings.hotkey), false)
            .map_err(|error| error.to_string())?;

        Ok(Self {
            settings: RwLock::new(settings),
            settings_store,
            history_store: HistoryStore::new(&data_dir),
            models,
            audio: AudioCaptureService::default(),
            transcription,
            enhancement: EnhancementService::new(),
            hotkeys,
            hotkey_error: RwLock::new(hotkey_error),
            insertion: TextInsertionService::default(),
            secrets: SecretStore::default(),
            downloads: DownloadRegistry::default(),
        })
    }

    pub fn settings(&self) -> Result<AppSettings, String> {
        Ok(self.read_settings()?.clone())
    }

    pub fn replace_settings(&self, settings: AppSettings) -> Result<AppSettings, String> {
        let shortcut_changed = self.read_settings()?.hotkey != settings.hotkey;
        let hotkey_error =
            registration_outcome(self.hotkeys.apply(&settings.hotkey), shortcut_changed)
                .map_err(|error| error.to_string())?;
        *self
            .hotkey_error
            .write()
            .map_err(|_| "hotkey error lock was poisoned".to_string())? = hotkey_error;
        self.settings_store
            .save(&settings)
            .map_err(|error| error.to_string())?;

        let mut guard = self.write_settings()?;
        *guard = settings.clone();
        Ok(settings)
    }

    /// Why the saved shortcut is not active, if it could not be registered.
    pub fn hotkey_error(&self) -> Result<Option<String>, String> {
        self.hotkey_error
            .read()
            .map(|error| error.clone())
            .map_err(|_| "hotkey error lock was poisoned".to_string())
    }

    fn read_settings(&self) -> Result<RwLockReadGuard<'_, AppSettings>, String> {
        self.settings
            .read()
            .map_err(|_| "settings lock was poisoned".to_string())
    }

    fn write_settings(&self) -> Result<RwLockWriteGuard<'_, AppSettings>, String> {
        self.settings
            .write()
            .map_err(|_| "settings lock was poisoned".to_string())
    }
}

#[derive(Default)]
pub struct DownloadRegistry {
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl DownloadRegistry {
    pub fn start(&self, model_id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| "download registry lock was poisoned".to_string())?;

        if active.contains_key(model_id) {
            return Err(format!("model download already active: {model_id}"));
        }

        let canceled = Arc::new(AtomicBool::new(false));
        active.insert(model_id.to_string(), Arc::clone(&canceled));
        Ok(canceled)
    }

    pub fn cancel(&self, model_id: &str) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "download registry lock was poisoned".to_string())?;

        if let Some(canceled) = active.get(model_id) {
            canceled.store(true, Ordering::Relaxed);
            return Ok(true);
        }

        Ok(false)
    }

    pub fn finish(&self, model_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            active.remove(model_id);
        }
    }
}
