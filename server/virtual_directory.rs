use crate::{app::AppState, error::AppResult, media};

pub(crate) fn is_builtin_path(path: &str) -> bool {
    matches!(path, "Favorites" | "Most Played")
}

pub(crate) fn list_builtin(
    state: &AppState,
    path: &str,
) -> Option<AppResult<Vec<media::FileItem>>> {
    crate::routes::files::legacy_virtual_items(state, path)
}
