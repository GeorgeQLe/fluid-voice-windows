use crate::{
    history::{HistoryEntry, HistoryStore},
    settings::HistorySettings,
    text_insertion::{InsertionResult, TextInsertionError},
};
use uuid::Uuid;

/// What happened to a finished transcript.
#[derive(Debug, Default)]
pub struct Delivery {
    pub insertion: Option<InsertionResult>,
    pub insertion_error: Option<String>,
    pub history_id: Option<Uuid>,
    pub history_error: Option<String>,
}

impl Delivery {
    pub fn has_errors(&self) -> bool {
        self.insertion_error.is_some() || self.history_error.is_some()
    }
}

/// Inserts the text, then records it in the history.
///
/// By this point the recording is gone, so the transcript is the only copy of what was
/// said. Neither step may fail the dictation: errors are returned next to the text.
pub fn deliver(
    raw_transcript: &str,
    final_text: &str,
    model_id: &str,
    enhancement_provider: Option<String>,
    insert: Option<impl FnOnce(&str) -> Result<InsertionResult, TextInsertionError>>,
    history: &HistoryStore,
    history_settings: &HistorySettings,
) -> Delivery {
    let mut delivery = Delivery::default();

    match insert.map(|insert| insert(final_text)) {
        Some(Ok(result)) => delivery.insertion = Some(result),
        Some(Err(error)) => delivery.insertion_error = Some(error.to_string()),
        None => {}
    }

    if history_settings.enabled {
        let inserted = delivery
            .insertion
            .as_ref()
            .is_some_and(|result| result.success);
        let entry = HistoryEntry::new(
            raw_transcript,
            final_text,
            model_id,
            enhancement_provider,
            inserted,
        );
        let id = entry.id;
        match history.append(entry, history_settings.max_items) {
            Ok(()) => delivery.history_id = Some(id),
            Err(error) => delivery.history_error = Some(error.to_string()),
        }
    }

    delivery
}

#[cfg(test)]
mod tests {
    use super::*;

    fn history_settings() -> HistorySettings {
        HistorySettings {
            enabled: true,
            retain_audio: false,
            max_items: 10,
        }
    }

    fn failing_insert(_: &str) -> Result<InsertionResult, TextInsertionError> {
        Err(TextInsertionError::UnsupportedPlatform)
    }

    #[test]
    fn either_delivery_error_needs_the_main_window() {
        let mut delivery = Delivery::default();
        assert!(!delivery.has_errors());
        delivery.insertion_error = Some("insertion failed".into());
        assert!(delivery.has_errors());
        delivery.insertion_error = None;
        delivery.history_error = Some("history failed".into());
        assert!(delivery.has_errors());
    }

    #[test]
    fn failed_insertion_still_saves_the_transcript() {
        let dir = std::env::temp_dir().join(format!("fluidvoice-delivery-{}", Uuid::new_v4()));
        let store = HistoryStore::new(&dir);

        let delivery = deliver(
            "raw words",
            "Final words.",
            "base",
            None,
            Some(failing_insert),
            &store,
            &history_settings(),
        );

        assert!(delivery.insertion.is_none());
        assert!(delivery.insertion_error.is_some());
        assert!(delivery.history_error.is_none());
        let entries = store.list(10).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(delivery.history_id, Some(entries[0].id));
        assert_eq!(entries[0].raw_transcript, "raw words");
        assert_eq!(entries[0].final_text, "Final words.");
        assert!(!entries[0].inserted);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn unwritable_history_is_reported_not_fatal() {
        // A file where the data directory should be makes every write fail.
        let path = std::env::temp_dir().join(format!("fluidvoice-delivery-{}", Uuid::new_v4()));
        std::fs::write(&path, "").unwrap();

        let delivery = deliver(
            "raw",
            "final",
            "base",
            None,
            Some(failing_insert),
            &HistoryStore::new(&path),
            &history_settings(),
        );

        assert!(delivery.history_error.is_some());
        assert_eq!(delivery.history_id, None);
        let _ = std::fs::remove_file(path);
    }
}
