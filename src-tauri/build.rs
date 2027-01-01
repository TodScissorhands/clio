fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "canonicalize_pdf_path", "read_pdf_file", "canonicalize_epub_path", "read_epub_file",
            "load_reading_position", "save_reading_position", "load_reading_view", "save_reading_view", "load_epub_reading_position",
            "save_epub_reading_position", "create_epub_session",
            "load_epub_session_position", "save_epub_session_position", "save_epub_session_view", "close_epub_session",
            "ready_epub_session", "commit_epub_session", "retire_epub_session",
            "request_epub_open", "show_main_view", "forward_epub_tab_event", "capture_epub_tab",
            "begin_epub_acquisition", "spare_epub_reader", "pick_book_file", "epub_bookmarks", "epub_highlights", "pdf_highlights",
            "activate_pdf_bookmarks", "retire_pdf_bookmarks", "pdf_bookmarks",
            "load_settings", "save_settings", "migrate_local_settings", "save_epub_session_preferences",
            "save_epub_session_chrome", "load_epub_session_chrome",
            "look_up_word", "look_up_epub_word", "on_battery",
        ]),
    )).expect("build native command permissions");
}
