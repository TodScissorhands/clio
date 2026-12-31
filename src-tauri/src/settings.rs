//! Global reader settings, owned by Rust (roadmap item 10, PR 10A).
//!
//! One versioned `settings.json` in the app data folder holds every global
//! setting. Each section is validated on its own: a bad field falls back to
//! its default, unknown fields are dropped, and a bad section never spoils
//! another. The rules mirror `src/epub/preferences.ts` and `src/pdf/recolor.ts`.
//! Rust stores *requested* settings; readers still derive applied and
//! effective values themselves.
//!
//! A file with an unsupported `version` is never rewritten: loads fall back to
//! defaults with a warning and saves are refused. A malformed file is copied
//! aside (quarantined) before the first save replaces it.
use serde_json::{json, Map, Value};
use std::{fs, io::Write, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use tauri::{AppHandle, Manager, State, Webview};

const VERSION: u64 = 1;
const FILE_NAME: &str = "settings.json";
pub(crate) const SECTIONS: [&str; 7] = ["epub", "pdfRecolor", "idle", "hints", "chrome", "palette", "workspace"];

/// Serializes every read-modify-write of `settings.json`.
#[derive(Clone, Default)]
pub struct SettingsLock(pub Arc<Mutex<()>>);

pub(crate) const EPUB_THEMES: [&str; 6] = ["original", "light", "dark", "sepia", "umber", "zathura-dark"];
/// Mirrors `PAST_THEMES` in `src/reader/appearance.ts`: themes that are
/// gone, and the Sepia that Tan replaced (it keeps the id `sepia`), which saved
/// settings can still hold (id, page, text), and the theme that stands in for each.
const PAST_THEMES: [(&str, &str, &str, &str); 4] = [
    ("gruvbox-dark", "#282828", "#EBDBB2", "umber"), ("solarized-dark", "#002B36", "#839496", "dark"),
    ("rose-pine-dawn", "#FAF4ED", "#575279", "sepia"), ("sepia", "#FBF0D9", "#3C3836", "sepia"),
];
/// The PDF preset id, page and text colour of each stand-in, as in `DOCUMENT_THEMES`.
const STAND_INS: [(&str, &str, &str, &str); 3] = [
    ("dark", "dark", "#1E1E1E", "#E6E6E6"), ("sepia", "sepia-warm", "#E3CDA6", "#3B2C20"),
    ("umber", "umber", "#241C16", "#D3C0A2"),
];
/// Mirror `IDLE_STYLES` and `IDLE_THEMES` in `src/ambient/idle/options.ts`.
const IDLE_STYLES: [&str; 3] = ["contours", "hair", "dense"];
const IDLE_THEMES: [&str; 5] = ["graphite", "steel", "bronze", "silver", "copper"];
/// The themes removed before v0.1, each with its nearest one that stayed (`REMOVED_THEMES` there).
const REMOVED_IDLE_THEMES: [(&str, &str); 5] = [("titanium", "graphite"), ("aluminum", "silver"), ("platinum", "silver"), ("gold", "bronze"), ("brass", "bronze")];
const PRESETS: [&str; 7] = ["original", "light", "dark", "zathura-dark", "sepia-warm", "umber", "custom"];

fn default_epub() -> Value {
    json!({"version":1,"theme":"original","fontFamily":"publisher","fontScale":null,"lineHeight":null,
        "alignment":"publisher","margins":"publisher","columnWidth":"publisher"})
}

fn default_pdf_recolor() -> Value {
    json!({"recolor":false,"recolorLightcolor":"#14161B","recolorDarkcolor":"#DCD7BA","recolorKeephue":false,
        "recolorReverseVideo":false,"recolorAdjustLightness":false,"activePreset":"zathura-dark"})
}

/// The idle screen shown when no book is open: on, living contours, Steel.
fn default_idle() -> Value {
    json!({"enabled":true,"style":"contours","theme":"steel"})
}

/// One-time interface hints: the footer shows the word Commands until the palette has been opened once.
fn default_hints() -> Value {
    json!({"commandsSeen":false})
}

/// Mirror `CHROME_SIZES` in `src/settings/globalSettings.ts`; 11 is the default and the smallest.
const CHROME_SIZES: [u64; 5] = [11, 12, 13, 14, 16];

/// The chrome (footer, palette) font size in px, and Light/dark: `system`
/// follows the desktop until the first toggle stores `light` or `dark`.
fn default_chrome() -> Value {
    json!({"size":11,"appearance":"system"})
}

/// Palette choices: the tab switcher's page preview, off by default.
fn default_palette() -> Value {
    json!({"tabPreview":false})
}

/// Where a native EPUB opens: its own window (the default) or inside the main
/// window. Mirror `EPUB_PLACEMENTS` in `src/settings/globalSettings.ts`.
pub(crate) const EPUB_PLACEMENTS: [&str; 2] = ["window", "main"];

/// Workspace choices. Only the shell writes this section (`save_settings`); a
/// reader's own saves are fixed to `epub` and `chrome`.
fn default_workspace() -> Value {
    json!({"epubPlacement":"main"})
}

pub(crate) fn default_section(section: &str) -> Option<Value> {
    match section {
        "epub" => Some(default_epub()), "pdfRecolor" => Some(default_pdf_recolor()), "idle" => Some(default_idle()),
        "hints" => Some(default_hints()), "chrome" => Some(default_chrome()),
        "palette" => Some(default_palette()), "workspace" => Some(default_workspace()), _ => None,
    }
}

fn choice(value: Option<&Value>, choices: &[&str], fallback: &Value) -> Value {
    match value.and_then(Value::as_str) { Some(s) if choices.contains(&s) => json!(s), _ => fallback.clone() }
}

fn boolean(value: Option<&Value>, fallback: &Value) -> Value {
    value.filter(|v| v.is_boolean()).cloned().unwrap_or_else(|| fallback.clone())
}

/// Mirrors `normalizeEpubPreferences`: anything but `version: 1` is defaults.
pub(crate) fn normalize_epub(input: &Value) -> Value {
    let defaults = default_epub();
    let Some(value) = input.as_object() else { return defaults };
    // JavaScript's `version !== 1` accepts 1.0 too.
    if value.get("version").and_then(Value::as_f64) != Some(1.0) { return defaults; }
    let font_scale = value.get("fontScale").and_then(Value::as_f64)
        .filter(|s| s.is_finite() && (80.0..=200.0).contains(s) && s.fract() == 0.0 && *s as u64 % 10 == 0)
        .map(|s| json!(s as u64)).unwrap_or(Value::Null);
    let line_height = value.get("lineHeight").and_then(Value::as_f64)
        .filter(|h| [1.35, 1.6, 1.85].contains(h)).map(|h| json!(h)).unwrap_or(Value::Null);
    let theme = value.get("theme").and_then(Value::as_str)
        .and_then(|saved| PAST_THEMES.iter().find(|past| past.0 == saved)).map(|past| json!(past.3))
        .or_else(|| value.get("theme").cloned());
    json!({
        "version": 1,
        "theme": choice(theme.as_ref(), &EPUB_THEMES, &defaults["theme"]),
        "fontFamily": choice(value.get("fontFamily"), &["publisher", "serif", "sans"], &defaults["fontFamily"]),
        "fontScale": font_scale,
        "lineHeight": line_height,
        "alignment": choice(value.get("alignment"), &["publisher", "start", "justify"], &defaults["alignment"]),
        "margins": choice(value.get("margins"), &["publisher", "compact", "comfortable", "generous"], &defaults["margins"]),
        "columnWidth": choice(value.get("columnWidth"), &["publisher", "narrow", "comfortable", "wide"], &defaults["columnWidth"]),
    })
}

/// Mirrors `isValidHexColor` plus `normalizeHexColor`: `#abc` becomes `#AABBCC`.
fn hex_color(value: Option<&Value>, fallback: &Value) -> Value {
    let Some(raw) = value.and_then(Value::as_str) else { return fallback.clone() };
    let clean = raw.trim();
    let clean = clean.strip_prefix('#').unwrap_or(clean);
    if !clean.chars().all(|c| c.is_ascii_hexdigit()) { return fallback.clone(); }
    match clean.len() {
        3 => json!(format!("#{}", clean.chars().flat_map(|c| [c, c]).collect::<String>().to_ascii_uppercase())),
        6 => json!(format!("#{}", clean.to_ascii_uppercase())),
        _ => fallback.clone(),
    }
}

/// Mirrors `loadRecolorSettings`: each field falls back on its own.
pub(crate) fn normalize_pdf_recolor(input: &Value) -> Value {
    let defaults = default_pdf_recolor();
    let Some(value) = input.as_object() else { return defaults };
    let mut settings = json!({
        "recolor": boolean(value.get("recolor"), &defaults["recolor"]),
        "recolorLightcolor": hex_color(value.get("recolorLightcolor"), &defaults["recolorLightcolor"]),
        "recolorDarkcolor": hex_color(value.get("recolorDarkcolor"), &defaults["recolorDarkcolor"]),
        "recolorKeephue": boolean(value.get("recolorKeephue"), &defaults["recolorKeephue"]),
        "recolorReverseVideo": boolean(value.get("recolorReverseVideo"), &defaults["recolorReverseVideo"]),
        "recolorAdjustLightness": boolean(value.get("recolorAdjustLightness"), &defaults["recolorAdjustLightness"]),
        "activePreset": choice(value.get("activePreset"), &PRESETS, &defaults["activePreset"]),
    });
    replace_past_theme(&mut settings, value.get("activePreset").and_then(Value::as_str));
    settings
}

/// Mirrors `replacePastTheme` in `src/pdf/recolor.ts`: a theme that is gone,
/// saved with its own colours, becomes the one that stands in for it; colours
/// someone changed stay, as Custom.
fn replace_past_theme(settings: &mut Value, saved: Option<&str>) {
    let Some(past) = PAST_THEMES.iter().find(|past| saved == Some(if past.0 == "sepia" { "sepia-warm" } else { past.0 })) else { return };
    if settings["recolorLightcolor"] == past.1 && settings["recolorDarkcolor"] == past.2 {
        let Some(now) = STAND_INS.iter().find(|now| now.0 == past.3) else { return };
        settings["activePreset"] = json!(now.1);
        settings["recolorLightcolor"] = json!(now.2);
        settings["recolorDarkcolor"] = json!(now.3);
    } else if past.0 != "sepia" {
        settings["activePreset"] = json!("custom");
    }
}

/// Mirrors `normalizeIdleSettings` in `src/settings/globalSettings.ts`: each field falls back on its own;
/// a removed theme becomes its nearest one.
pub(crate) fn normalize_idle(input: &Value) -> Value {
    let defaults = default_idle();
    let Some(value) = input.as_object() else { return defaults };
    let theme = value.get("theme").map(|stored| REMOVED_IDLE_THEMES.iter()
        .find(|(removed, _)| stored == removed).map_or_else(|| stored.clone(), |(_, nearest)| json!(nearest)));
    json!({
        "enabled": boolean(value.get("enabled"), &defaults["enabled"]),
        "style": choice(value.get("style"), &IDLE_STYLES, &defaults["style"]),
        "theme": choice(theme.as_ref(), &IDLE_THEMES, &defaults["theme"]),
    })
}

/// Mirrors `normalizeHints` in `src/settings/globalSettings.ts`.
pub(crate) fn normalize_hints(input: &Value) -> Value {
    let defaults = default_hints();
    let Some(value) = input.as_object() else { return defaults };
    json!({ "commandsSeen": boolean(value.get("commandsSeen"), &defaults["commandsSeen"]) })
}

/// Mirrors `normalizeChromeSize` in `src/settings/globalSettings.ts`: a number
/// goes to the nearest step (the smaller one on a tie), anything else to 11.
pub(crate) fn normalize_chrome_size(value: Option<&Value>) -> u64 {
    let Some(size) = value.and_then(Value::as_f64).filter(|size| size.is_finite()) else { return CHROME_SIZES[0] };
    let mut best = CHROME_SIZES[0];
    for step in CHROME_SIZES {
        if (step as f64 - size).abs() < (best as f64 - size).abs() { best = step; }
    }
    best
}

/// Mirror `APPEARANCES` in `src/settings/globalSettings.ts`.
const APPEARANCES: [&str; 3] = ["system", "light", "dark"];

/// Mirrors `normalizeChromeSettings` in `src/settings/globalSettings.ts`.
pub(crate) fn normalize_chrome(input: &Value) -> Value {
    let value = input.as_object();
    json!({
        "size": normalize_chrome_size(value.and_then(|value| value.get("size"))),
        "appearance": choice(value.and_then(|value| value.get("appearance")), &APPEARANCES, &json!("system")),
    })
}

/// A `chrome` save is a partial update: the fields it carries over the stored
/// section (normalised), so a size change keeps the appearance and the other
/// way round. Anything but an object changes nothing.
fn merge_chrome(stored: Option<&Value>, patch: &Value) -> Value {
    let mut merged = normalize_chrome(stored.unwrap_or(&Value::Null));
    if let (Some(target), Some(fields)) = (merged.as_object_mut(), patch.as_object()) {
        for (key, value) in fields { target.insert(key.clone(), value.clone()); }
    }
    normalize_chrome(&merged)
}

/// Mirrors `normalizePaletteSettings` in `src/settings/globalSettings.ts`.
pub(crate) fn normalize_palette(input: &Value) -> Value {
    let defaults = default_palette();
    let Some(value) = input.as_object() else { return defaults };
    json!({ "tabPreview": boolean(value.get("tabPreview"), &defaults["tabPreview"]) })
}

/// Mirrors `normalizeWorkspaceSettings` in `src/settings/globalSettings.ts`.
pub(crate) fn normalize_workspace(input: &Value) -> Value {
    let defaults = default_workspace();
    let Some(value) = input.as_object() else { return defaults };
    json!({ "epubPlacement": choice(value.get("epubPlacement"), &EPUB_PLACEMENTS, &defaults["epubPlacement"]) })
}

pub(crate) fn normalize_section(section: &str, value: &Value) -> Result<Value, String> {
    match section {
        "epub" => Ok(normalize_epub(value)),
        "pdfRecolor" => Ok(normalize_pdf_recolor(value)),
        "idle" => Ok(normalize_idle(value)),
        "hints" => Ok(normalize_hints(value)),
        "chrome" => Ok(normalize_chrome(value)),
        "palette" => Ok(normalize_palette(value)),
        "workspace" => Ok(normalize_workspace(value)),
        _ => Err(format!("Unknown settings section: {section}")),
    }
}

/// What is on disk, as far as a writer is concerned.
enum Stored {
    /// No file yet.
    Missing,
    /// A supported store, as stored.
    Valid(Map<String, Value>),
    /// Not JSON, not an object, or a version that is not a whole number:
    /// quarantined before the next write.
    Malformed(Vec<u8>),
    /// A whole-number version above this build's: never rewritten.
    Unsupported,
}

fn read_stored(path: &Path) -> Result<Stored, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::Missing),
        Err(e) => return Err(format!("Settings unavailable: {e}")),
    };
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(&bytes) else { return Ok(Stored::Malformed(bytes)) };
    match root.get("version").and_then(Value::as_f64) {
        Some(version) if version == VERSION as f64 => Ok(Stored::Valid(root)),
        // Only a later format is protected; anything else is damage.
        Some(version) if version.fract() == 0.0 && version > VERSION as f64 => Ok(Stored::Unsupported),
        _ => Ok(Stored::Malformed(bytes)),
    }
}

fn revision(root: &Map<String, Value>) -> u64 { root.get("revision").and_then(Value::as_u64).unwrap_or(0) }

/// Every section normalized, defaults filling the gaps, plus the revision.
/// Never fails on content: an unreadable store loads as defaults with a warning.
pub(crate) fn load(path: &Path) -> Result<Value, String> {
    let (root, warning) = match read_stored(path)? {
        Stored::Missing => (Map::new(), None),
        Stored::Valid(root) => (root, None),
        Stored::Malformed(_) => (Map::new(), Some("Settings file is malformed; using defaults until the next save")),
        Stored::Unsupported => (Map::new(), Some("Settings file is from a newer version; using defaults and leaving it untouched")),
    };
    let sections = &root;
    let mut result = Map::new();
    result.insert("revision".into(), json!(revision(&root)));
    for name in SECTIONS {
        let value = match sections.get(name) { Some(value) => normalize_section(name, value)?, None => default_section(name).unwrap() };
        result.insert(name.into(), value);
    }
    if let Some(warning) = warning { result.insert("warning".into(), json!(warning)); }
    Ok(Value::Object(result))
}

fn quarantine(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let directory = path.parent().ok_or("Invalid settings path")?;
    let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis();
    let (copy, mut file) = super::create_position_sibling(path, &format!("corrupt.{timestamp}"),
        super::PositionWriteStage::QuarantineCandidate, &mut |_, _| Ok(()))?;
    let result = file.write_all(bytes).and_then(|()| file.sync_all()).map_err(|e| e.to_string())
        .and_then(|()| super::sync_position_directory(directory));
    drop(file);
    if let Err(error) = result { let _ = fs::remove_file(&copy); return Err(error); }
    eprintln!("Quarantined malformed settings; original preserved at {}", copy.display());
    Ok(())
}

fn write(path: &Path, value: &Value) -> Result<(), String> {
    let directory = path.parent().ok_or("Invalid settings path")?;
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let (temporary, mut file) = super::create_position_sibling(path, "tmp",
        super::PositionWriteStage::TemporaryCandidate, &mut |_, _| Ok(()))?;
    let result = file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|e| e.to_string());
    drop(file);
    if let Err(error) = result.and_then(|()| super::replace_position_file(&temporary, path)) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    super::sync_position_directory(directory)
}

/// The stored object a write starts from: a newer store is refused, a damaged
/// one is quarantined first.
fn root_for_write(path: &Path) -> Result<Map<String, Value>, String> {
    match read_stored(path)? {
        Stored::Unsupported => Err("Settings file is from a newer version; not overwritten".into()),
        Stored::Malformed(original) => { quarantine(path, &original)?; Ok(Map::new()) }
        Stored::Valid(root) => Ok(root),
        Stored::Missing => Ok(Map::new()),
    }
}

/// The `localStorage` keys each section was kept under before item 10.
pub(crate) const LOCAL_STORAGE_KEYS: [(&str, &str); 2] = [
    ("clio:epub-reading-preferences", "epub"),
    ("clio:pdf-recolor-settings", "pdfRecolor"),
];

/// One-time import of the old `localStorage` values of one web origin.
/// Each key is considered once per origin, so a key the shell starts sending
/// later (EPUB preferences in 10C) is still imported then. A section already
/// in the store is never replaced and unparsable values are skipped. The
/// caller keeps its old keys. Returns the sections imported.
pub(crate) fn import_local(path: &Path, origin: &str, entries: &std::collections::HashMap<String, Option<String>>) -> Result<Value, String> {
    if origin.is_empty() || origin.len() > 256 { return Err("Invalid settings origin".into()); }
    let mut root = root_for_write(path)?;
    let record = root.get("migration").and_then(|m| m.get("localStorage")).and_then(|l| l.get(origin)).cloned();
    let record = record.as_ref();
    let mut considered: Vec<String> = record.and_then(|r| r.get("keys")).and_then(Value::as_array)
        .map(|keys| keys.iter().filter_map(|k| k.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let mut imported: Vec<&str> = record.and_then(|r| r.get("imported")).and_then(Value::as_array)
        .map(|sections| sections.iter().filter_map(|s| SECTIONS.iter().copied().find(|name| s == name)).collect()).unwrap_or_default();
    let mut fresh: Vec<&str> = Vec::new();
    let mut changed = false;
    for (key, section) in LOCAL_STORAGE_KEYS {
        if considered.iter().any(|k| k == key) { continue; }
        let Some(entry) = entries.get(key) else { continue };
        considered.push(key.to_string());
        changed = true;
        if root.contains_key(section) { continue; }
        let Some(Ok(value)) = entry.as_deref().map(serde_json::from_str::<Value>) else { continue };
        root.insert(section.into(), normalize_section(section, &value)?);
        imported.push(section);
        fresh.push(section);
    }
    if !changed { return Ok(json!({"imported": [], "alreadyImported": true})); }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis() as u64;
    let migration = root.entry("migration").or_insert_with(|| json!({}));
    if !migration.is_object() { *migration = json!({}); }
    let local = migration.as_object_mut().unwrap().entry("localStorage").or_insert_with(|| json!({}));
    if !local.is_object() { *local = json!({}); }
    local.as_object_mut().unwrap().insert(origin.into(), json!({"at": at, "keys": considered, "imported": imported}));
    let revision = revision(&root) + 1;
    root.insert("version".into(), json!(VERSION));
    root.insert("revision".into(), json!(revision));
    write(path, &Value::Object(root))?;
    Ok(json!({"imported": fresh, "alreadyImported": false}))
}

/// Validates and stores one section; returns it normalized with the new revision.
/// Last write wins, except that `chrome` merges its fields into the stored
/// section (`merge_chrome`). Other sections, and unknown top-level keys, are
/// kept as stored.
pub(crate) fn save(path: &Path, section: &str, value: &Value) -> Result<Value, String> {
    let normalized = normalize_section(section, value)?;
    let mut root = root_for_write(path)?;
    let normalized = if section == "chrome" { merge_chrome(root.get("chrome"), value) } else { normalized };
    let revision = revision(&root) + 1;
    root.insert("version".into(), json!(VERSION));
    root.insert("revision".into(), json!(revision));
    root.insert(section.into(), normalized.clone());
    write(path, &Value::Object(root))?;
    Ok(json!({"revision": revision, "value": normalized}))
}

pub(crate) fn with_lock<T>(lock: &Mutex<()>, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    work()
}

pub(crate) fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join(FILE_NAME))
}

#[tauri::command]
pub async fn load_settings(app: AppHandle, webview: Webview, lock: State<'_, SettingsLock>) -> Result<Value, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "load settings")?;
    let lock = lock.inner().clone();
    super::blocking_io(move || with_lock(&lock.0, || load(&settings_file(&app)?))).await
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, webview: Webview, lock: State<'_, SettingsLock>, section: String, value: Value) -> Result<Value, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "save settings")?;
    let lock = lock.inner().clone();
    super::blocking_io(move || with_lock(&lock.0, || save(&settings_file(&app)?, &section, &value))).await
}

#[tauri::command]
pub async fn migrate_local_settings(app: AppHandle, webview: Webview, lock: State<'_, SettingsLock>, origin: String, entries: std::collections::HashMap<String, Option<String>>) -> Result<Value, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "import settings")?;
    let lock = lock.inner().clone();
    super::blocking_io(move || with_lock(&lock.0, || import_local(&settings_file(&app)?, &origin, &entries))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_store() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("clio-settings-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join(FILE_NAME)
    }

    fn siblings(path: &Path, marker: &str) -> Vec<PathBuf> {
        fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().contains(marker)).collect()
    }

    fn local(entries: &[(&str, Option<&str>)]) -> std::collections::HashMap<String, Option<String>> {
        entries.iter().map(|(k, v)| (k.to_string(), v.map(str::to_string))).collect()
    }

    #[test]
    fn local_storage_is_imported_once_per_origin_without_replacing_stored_sections() {
        let path = temp_store();
        let epub = r#"{"version":1,"theme":"sepia","fontScale":130}"#;
        let pdf = r##"{"recolor":true,"recolorLightcolor":"#abc","activePreset":"custom"}"##;
        let entries = local(&[("clio:epub-reading-preferences", Some(epub)), ("clio:pdf-recolor-settings", Some(pdf))]);
        assert_eq!(import_local(&path, "tauri://localhost", &entries).unwrap(), json!({"imported":["epub","pdfRecolor"],"alreadyImported":false}));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["epub"]["theme"], "sepia");
        assert_eq!(loaded["epub"]["fontScale"], 130);
        assert_eq!(loaded["pdfRecolor"]["recolorLightcolor"], "#AABBCC");
        assert_eq!(loaded["revision"], 1);
        // A second launch of the same origin changes nothing.
        let before = fs::read(&path).unwrap();
        assert_eq!(import_local(&path, "tauri://localhost", &entries).unwrap()["alreadyImported"], true);
        assert_eq!(fs::read(&path).unwrap(), before);
        // Another origin never replaces a stored section.
        let other = local(&[("clio:epub-reading-preferences", Some(r#"{"version":1,"theme":"dark"}"#))]);
        assert_eq!(import_local(&path, "http://localhost:1420", &other).unwrap()["imported"], json!([]));
        assert_eq!(load(&path).unwrap()["epub"]["theme"], "sepia");
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(root["migration"]["localStorage"]["http://localhost:1420"].is_object());
    }

    #[test]
    fn a_key_sent_later_is_still_imported_once_for_that_origin() {
        let path = temp_store();
        let pdf_only = local(&[("clio:pdf-recolor-settings", Some(r#"{"recolor":true}"#))]);
        assert_eq!(import_local(&path, "tauri://localhost", &pdf_only).unwrap()["imported"], json!(["pdfRecolor"]));
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(root.get("epub").is_none(), "a key not sent is not considered");
        // 10C starts sending the EPUB key: it is imported then, once.
        let both = local(&[("clio:pdf-recolor-settings", Some(r#"{"recolor":false}"#)), ("clio:epub-reading-preferences", Some(r#"{"version":1,"theme":"dark"}"#))]);
        assert_eq!(import_local(&path, "tauri://localhost", &both).unwrap(), json!({"imported":["epub"],"alreadyImported":false}));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["epub"]["theme"], "dark");
        assert_eq!(loaded["pdfRecolor"]["recolor"], true, "an already considered key is not imported again");
        assert_eq!(import_local(&path, "tauri://localhost", &both).unwrap()["alreadyImported"], true);
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(root["migration"]["localStorage"]["tauri://localhost"]["imported"], json!(["pdfRecolor", "epub"]));
    }

    #[test]
    fn import_fills_only_missing_sections_and_skips_unusable_values() {
        let path = temp_store();
        save(&path, "pdfRecolor", &json!({"recolor":true})).unwrap();
        let entries = local(&[("clio:epub-reading-preferences", Some("{broken")), ("clio:pdf-recolor-settings", Some(r#"{"recolor":false}"#)), ("unrelated", Some("{}"))]);
        assert_eq!(import_local(&path, "tauri://localhost", &entries).unwrap()["imported"], json!([]));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["pdfRecolor"]["recolor"], true, "a stored section wins over the old key");
        assert_eq!(loaded["epub"], default_epub());
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(root.get("epub").is_none(), "an unparsable value is not imported");
        // An absent key and a stored-but-invalid value.
        let path = temp_store();
        let entries = local(&[("clio:epub-reading-preferences", None), ("clio:pdf-recolor-settings", Some(r#"{"recolor":"yes"}"#))]);
        assert_eq!(import_local(&path, "tauri://localhost", &entries).unwrap()["imported"], json!(["pdfRecolor"]));
        assert_eq!(load(&path).unwrap()["pdfRecolor"], default_pdf_recolor());
    }

    #[test]
    fn import_respects_newer_and_damaged_stores_and_origin_limits() {
        let path = temp_store();
        let newer = br#"{"version":2}"#;
        fs::write(&path, newer).unwrap();
        assert!(import_local(&path, "tauri://localhost", &local(&[])).is_err());
        assert_eq!(fs::read(&path).unwrap(), newer);
        let path = temp_store();
        fs::write(&path, b"{broken").unwrap();
        import_local(&path, "tauri://localhost", &local(&[("clio:pdf-recolor-settings", Some(r#"{"recolor":true}"#))])).unwrap();
        assert_eq!(siblings(&path, ".corrupt.").len(), 1);
        assert_eq!(load(&path).unwrap()["pdfRecolor"]["recolor"], true);
        assert!(import_local(&temp_store(), "", &local(&[])).is_err());
        assert!(import_local(&temp_store(), &"x".repeat(257), &local(&[])).is_err());
    }

    #[test]
    fn settings_saved_with_a_removed_theme_load_with_its_stand_in() {
        for (id, page, text, now) in PAST_THEMES {
            let epub = normalize_epub(&json!({"version":1,"theme":id,"fontScale":130}));
            assert_eq!((&epub["theme"], &epub["fontScale"]), (&json!(now), &json!(130)), "{id}");
            let preset = if id == "sepia" { "sepia-warm" } else { id };
            let (_, stand_in, new_page, new_text) = STAND_INS.into_iter().find(|entry| entry.0 == now).unwrap();
            for recolor in [true, false] {
                let pdf = normalize_pdf_recolor(&json!({"recolor":recolor,"recolorLightcolor":page.to_lowercase(),"recolorDarkcolor":text,"recolorKeephue":true,"activePreset":preset}));
                assert_eq!(pdf, json!({"recolor":recolor,"recolorLightcolor":new_page,"recolorDarkcolor":new_text,"recolorKeephue":true,
                    "recolorReverseVideo":false,"recolorAdjustLightness":false,"activePreset":stand_in}), "{id}");
                assert_eq!(normalize_pdf_recolor(&pdf), pdf);
            }
            let changed = normalize_pdf_recolor(&json!({"recolor":true,"recolorLightcolor":"#123456","recolorDarkcolor":text,"activePreset":preset}));
            assert_eq!(changed["recolorLightcolor"], "#123456", "{id}: changed colours stay");
            assert_eq!(changed["activePreset"], if id == "sepia" { "sepia-warm" } else { "custom" });
        }
    }

    #[test]
    fn missing_store_loads_defaults() {
        let path = temp_store();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["revision"], 0);
        assert_eq!(loaded["epub"], default_epub());
        assert_eq!(loaded["pdfRecolor"], default_pdf_recolor());
        assert_eq!(loaded["idle"], json!({"enabled":true,"style":"contours","theme":"steel"}));
        assert_eq!(loaded["hints"], json!({"commandsSeen":false}));
        assert!(loaded.get("warning").is_none());
        assert!(!path.exists(), "loading never creates the file");
    }

    #[test]
    fn saved_sections_round_trip_and_keep_each_other() {
        let path = temp_store();
        let epub = json!({"version":1,"theme":"sepia","fontFamily":"serif","fontScale":140,"lineHeight":1.85,"alignment":"justify","margins":"generous","columnWidth":"narrow"});
        assert_eq!(save(&path, "epub", &epub).unwrap(), json!({"revision":1,"value":epub}));
        let pdf = json!({"recolor":true,"recolorLightcolor":"#abc","recolorDarkcolor":"112233","recolorKeephue":true,
            "recolorReverseVideo":false,"recolorAdjustLightness":true,"activePreset":"custom"});
        let saved = save(&path, "pdfRecolor", &pdf).unwrap();
        assert_eq!(saved["revision"], 2);
        assert_eq!(saved["value"]["recolorLightcolor"], "#AABBCC");
        assert_eq!(saved["value"]["recolorDarkcolor"], "#112233");
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["revision"], 2);
        assert_eq!(loaded["epub"], epub, "a later save of another section keeps this one");
        assert_eq!(loaded["pdfRecolor"], saved["value"]);
    }

    #[test]
    fn epub_fields_fall_back_one_by_one() {
        let value = normalize_epub(&json!({"version":1,"theme":"neon","fontFamily":"sans","fontScale":145,"lineHeight":1.5,
            "alignment":"start","margins":42,"columnWidth":"wide","extra":true}));
        assert_eq!(value, json!({"version":1,"theme":"original","fontFamily":"sans","fontScale":null,"lineHeight":null,
            "alignment":"start","margins":"publisher","columnWidth":"wide"}));
        for scale in [json!(70), json!(210), json!(120.5), json!("120"), json!(-0.0)] {
            assert_eq!(normalize_epub(&json!({"version":1,"fontScale":scale}))["fontScale"], Value::Null, "{scale}");
        }
        assert_eq!(normalize_epub(&json!({"version":1,"fontScale":120.0}))["fontScale"], json!(120));
        for input in [json!({"version":2,"theme":"dark"}), json!({"theme":"dark"}), json!({"version":"1","theme":"dark"}), json!({"version":1.5,"theme":"dark"}), json!([1]), json!(null)] {
            assert_eq!(normalize_epub(&input), default_epub(), "{input}");
        }
    }

    #[test]
    fn pdf_recolor_fields_fall_back_one_by_one() {
        let value = normalize_pdf_recolor(&json!({"recolor":"yes","recolorLightcolor":"#12345","recolorDarkcolor":" #fff ",
            "recolorKeephue":true,"activePreset":"neon","unknown":1}));
        let mut expected = default_pdf_recolor();
        expected["recolorDarkcolor"] = json!("#FFFFFF");
        expected["recolorKeephue"] = json!(true);
        assert_eq!(value, expected);
        assert_eq!(normalize_pdf_recolor(&json!("nope")), default_pdf_recolor());
        assert_eq!(normalize_pdf_recolor(&json!({"recolorLightcolor":"#ggg"}))["recolorLightcolor"], "#14161B");
    }

    #[test]
    fn a_bad_section_on_disk_does_not_spoil_another() {
        let path = temp_store();
        fs::write(&path, br#"{"version":1,"revision":4,"epub":"broken","pdfRecolor":{"recolor":true}}"#).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["revision"], 4);
        assert_eq!(loaded["epub"], default_epub());
        assert_eq!(loaded["pdfRecolor"]["recolor"], true);
    }

    #[test]
    fn unknown_sections_are_refused_and_unknown_top_level_keys_kept() {
        let path = temp_store();
        assert!(save(&path, "window", &json!({})).is_err());
        assert!(!path.exists());
        fs::write(&path, br#"{"version":1,"revision":1,"migration":{"kept":true}}"#).unwrap();
        save(&path, "epub", &default_epub()).unwrap();
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(root["migration"], json!({"kept":true}));
        assert_eq!(root["revision"], 2);
    }

    #[test]
    fn a_newer_version_is_never_rewritten() {
        let path = temp_store();
        let original = br#"{"version":2,"epub":{"theme":"dark"}}"#;
        fs::write(&path, original).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["epub"], default_epub());
        assert!(loaded["warning"].as_str().unwrap().contains("newer version"));
        assert!(save(&path, "epub", &default_epub()).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(siblings(&path, ".tmp.").is_empty());
    }

    #[test]
    fn a_missing_or_invalid_version_is_damage_not_a_newer_store() {
        for original in [&b"{}"[..], br#"{"version":0,"epub":{"theme":"dark"}}"#, br#"{"version":"1"}"#, br#"{"version":-2}"#, br#"{"version":2.5}"#] {
            let path = temp_store();
            fs::write(&path, original).unwrap();
            let loaded = load(&path).unwrap();
            assert!(loaded["warning"].as_str().unwrap().contains("malformed"), "{}", String::from_utf8_lossy(original));
            assert_eq!(save(&path, "epub", &default_epub()).unwrap()["revision"], 1);
            let copies = siblings(&path, ".corrupt.");
            assert_eq!(copies.len(), 1);
            assert_eq!(fs::read(&copies[0]).unwrap(), original);
        }
        let path = temp_store();
        fs::write(&path, br#"{"version":1.0,"revision":3}"#).unwrap();
        assert!(load(&path).unwrap().get("warning").is_none(), "1.0 is version 1");
        assert_eq!(save(&path, "epub", &default_epub()).unwrap()["revision"], 4);
        assert_eq!(normalize_epub(&json!({"version":1.0,"theme":"dark"}))["theme"], "dark");
    }

    #[test]
    fn a_malformed_store_is_quarantined_before_the_next_save() {
        let path = temp_store();
        fs::write(&path, b"{broken").unwrap();
        let loaded = load(&path).unwrap();
        assert!(loaded["warning"].as_str().unwrap().contains("malformed"));
        assert_eq!(fs::read(&path).unwrap(), b"{broken", "loading does not touch it");
        save(&path, "epub", &default_epub()).unwrap();
        let copies = siblings(&path, ".corrupt.");
        assert_eq!(copies.len(), 1);
        assert_eq!(fs::read(&copies[0]).unwrap(), b"{broken");
        assert_eq!(load(&path).unwrap()["revision"], 1);
    }

    #[test]
    fn an_unwritable_store_reports_and_keeps_the_original() {
        let path = temp_store();
        save(&path, "epub", &default_epub()).unwrap();
        let before = fs::read(&path).unwrap();
        let blocked = path.parent().unwrap().join("blocked");
        fs::create_dir(&blocked).unwrap();
        assert!(save(&blocked, "epub", &default_epub()).is_err(), "a directory where the file should be");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert!(siblings(&path, ".tmp.").is_empty());
    }

    #[test]
    fn concurrent_saves_all_land() {
        let path = temp_store();
        let lock = SettingsLock::default();
        let workers: Vec<_> = (0..8).map(|i| {
            let (path, lock) = (path.clone(), lock.clone());
            std::thread::spawn(move || {
                let section = if i % 2 == 0 { "epub" } else { "pdfRecolor" };
                with_lock(&lock.0, || save(&path, section, &default_section(section).unwrap())).unwrap();
            })
        }).collect();
        for worker in workers { worker.join().unwrap(); }
        assert_eq!(load(&path).unwrap()["revision"], 8);
        assert!(siblings(&path, ".tmp.").is_empty());
    }

    #[test]
    fn only_the_shell_may_call_the_commands() {
        use crate::caller::require_shell;
        assert!(require_shell("main", "load settings").is_ok());
        for caller in ["epub-1", "", "Main", "main-2", "workspace"] {
            assert!(require_shell(caller, "load settings").is_err(), "{caller:?}");
        }
        // caller.rs pins the exact capability lists: settings are in the shell's only.
    }

    #[test]
    fn idle_fields_fall_back_one_by_one() {
        assert_eq!(normalize_idle(&json!({"enabled":false,"style":"hair","theme":"copper","extra":1})),
            json!({"enabled":false,"style":"hair","theme":"copper"}));
        assert_eq!(normalize_idle(&json!({"enabled":"no","style":"video","theme":"mono"})), default_idle());
        assert_eq!(normalize_idle(&json!({"style":"dense"})), json!({"enabled":true,"style":"dense","theme":"steel"}));
        // Streaks, removed before v0.1, falls back to living contours; the colour and on/off stay.
        assert_eq!(normalize_idle(&json!({"enabled":true,"style":"streaks","theme":"bronze"})), json!({"enabled":true,"style":"contours","theme":"bronze"}));
        for (removed, nearest) in REMOVED_IDLE_THEMES {
            assert_eq!(normalize_idle(&json!({"enabled":false,"style":"hair","theme":removed})), json!({"enabled":false,"style":"hair","theme":nearest}));
        }
        for junk in [json!(null), json!(7), json!("contours"), json!([])] { assert_eq!(normalize_idle(&junk), default_idle()); }
    }

    #[test]
    fn idle_section_saves_and_keeps_the_other_sections() {
        let path = temp_store();
        save(&path, "pdfRecolor", &json!({"recolor":true})).unwrap();
        let saved = save(&path, "idle", &json!({"enabled":false,"style":"hair","theme":"bronze"})).unwrap();
        assert_eq!(saved["value"], json!({"enabled":false,"style":"hair","theme":"bronze"}));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["idle"], saved["value"]);
        assert_eq!(loaded["pdfRecolor"]["recolor"], true);
        assert_eq!(loaded["epub"], default_epub());
        // A store written before the idle section existed loads it as defaults.
        let older = temp_store();
        fs::write(&older, br#"{"version":1,"revision":3,"pdfRecolor":{"recolor":true}}"#).unwrap();
        assert_eq!(load(&older).unwrap()["idle"], default_idle());
        // A stored invalid idle section loads field by field.
        fs::write(&older, br#"{"version":1,"idle":{"enabled":false,"theme":"neon"}}"#).unwrap();
        assert_eq!(load(&older).unwrap()["idle"], json!({"enabled":false,"style":"contours","theme":"steel"}));
        // So does one that names the removed Streaks.
        fs::write(&older, br#"{"version":1,"idle":{"enabled":true,"style":"streaks","theme":"bronze"}}"#).unwrap();
        assert_eq!(load(&older).unwrap()["idle"], json!({"enabled":true,"style":"contours","theme":"bronze"}));
    }

    #[test]
    fn hints_save_and_fall_back() {
        assert_eq!(normalize_hints(&json!({"commandsSeen":true,"extra":1})), json!({"commandsSeen":true}));
        for junk in [json!(null), json!(7), json!({"commandsSeen":"yes"}), json!([])] { assert_eq!(normalize_hints(&junk), default_hints()); }
        let path = temp_store();
        save(&path, "idle", &json!({"enabled":false})).unwrap();
        let saved = save(&path, "hints", &json!({"commandsSeen":true})).unwrap();
        assert_eq!(saved["value"], json!({"commandsSeen":true}));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["hints"], json!({"commandsSeen":true}));
        assert_eq!(loaded["idle"]["enabled"], false);
    }

    #[test]
    fn palette_tab_preview_saves_and_falls_back() {
        assert_eq!(normalize_palette(&json!({"tabPreview":true,"extra":1})), json!({"tabPreview":true}));
        for junk in [json!(null), json!(7), json!({"tabPreview":"yes"}), json!([])] { assert_eq!(normalize_palette(&junk), default_palette()); }
        let path = temp_store();
        assert_eq!(load(&path).unwrap()["palette"], json!({"tabPreview":false}), "off by default");
        save(&path, "palette", &json!({"tabPreview":true})).unwrap();
        assert_eq!(load(&path).unwrap()["palette"], json!({"tabPreview":true}));
    }

    #[test]
    fn workspace_epub_placement_saves_and_falls_back() {
        assert_eq!(normalize_workspace(&json!({"epubPlacement":"main","extra":1})), json!({"epubPlacement":"main"}));
        for junk in [json!(null), json!(7), json!([]), json!({"epubPlacement":"Main"}), json!({"epubPlacement":"tab"}), json!({"epubPlacement":true})] {
            assert_eq!(normalize_workspace(&junk), json!({"epubPlacement":"main"}), "{junk}");
        }
        assert_eq!(normalize_workspace(&json!({"epubPlacement":"window"})), json!({"epubPlacement":"window"}));
        let path = temp_store();
        assert_eq!(load(&path).unwrap()["workspace"], json!({"epubPlacement":"main"}), "a store without the section opens EPUBs as tabs");
        save(&path, "palette", &json!({"tabPreview":true})).unwrap();
        save(&path, "workspace", &json!({"epubPlacement":"window"})).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["workspace"], json!({"epubPlacement":"window"}));
        assert_eq!(loaded["palette"], json!({"tabPreview":true}), "other sections are kept");
        save(&path, "workspace", &json!({"epubPlacement":"sideways"})).unwrap();
        assert_eq!(load(&path).unwrap()["workspace"], json!({"epubPlacement":"main"}));
    }

    #[test]
    fn chrome_size_goes_to_the_nearest_step_and_round_trips() {
        for (input, size) in [(json!(11), 11), (json!(12), 12), (json!(14), 14), (json!(16), 16), (json!(15), 14), (json!(15.5), 16),
            (json!(12.4), 12), (json!(9), 11), (json!(40), 16), (json!(-3), 11), (json!("14"), 11), (json!(null), 11)] {
            assert_eq!(normalize_chrome(&json!({"size": input})), json!({"size": size, "appearance": "system"}), "{input}");
        }
        for junk in [json!(null), json!(7), json!("big"), json!([])] { assert_eq!(normalize_chrome(&junk), default_chrome()); }
        let path = temp_store();
        assert_eq!(load(&path).unwrap()["chrome"], json!({"size":11,"appearance":"system"}), "a store without the section loads the default");
        save(&path, "hints", &json!({"commandsSeen":true})).unwrap();
        let saved = save(&path, "chrome", &json!({"size":13.2,"extra":true})).unwrap();
        assert_eq!(saved["value"], json!({"size":13,"appearance":"system"}));
        let loaded = load(&path).unwrap();
        assert_eq!(loaded["chrome"], json!({"size":13,"appearance":"system"}));
        assert_eq!(loaded["hints"]["commandsSeen"], true, "other sections are kept");
    }

    #[test]
    fn chrome_appearance_falls_back_to_system() {
        for (input, appearance) in [(json!("light"), "light"), (json!("dark"), "dark"), (json!("system"), "system"),
            (json!("Dark"), "system"), (json!("night"), "system"), (json!(true), "system"), (json!(1), "system"), (json!(null), "system"), (json!(["dark"]), "system")] {
            assert_eq!(normalize_chrome(&json!({"size": 12, "appearance": input}))["appearance"], appearance, "{input}");
        }
        assert_eq!(normalize_chrome(&json!({"size": 12})), json!({"size":12,"appearance":"system"}), "a missing field");
        let path = temp_store();
        fs::write(&path, br#"{"version":1,"revision":3,"chrome":{"size":14}}"#).unwrap();
        assert_eq!(load(&path).unwrap()["chrome"], json!({"size":14,"appearance":"system"}), "an old file with only the size");
    }

    #[test]
    fn chrome_saves_merge_into_the_stored_section() {
        let path = temp_store();
        fs::write(&path, br#"{"version":1,"revision":3,"chrome":{"size":14}}"#).unwrap();
        let saved = save(&path, "chrome", &json!({"appearance":"dark"})).unwrap();
        assert_eq!(saved["value"], json!({"size":14,"appearance":"dark"}), "an appearance change keeps the stored size");
        let saved = save(&path, "chrome", &json!({"size":16})).unwrap();
        assert_eq!(saved["value"], json!({"size":16,"appearance":"dark"}), "a size change keeps the stored appearance");
        save(&path, "chrome", &json!({"appearance":"sideways"})).unwrap();
        assert_eq!(load(&path).unwrap()["chrome"], json!({"size":16,"appearance":"system"}), "a bad value given falls back to its default");
        save(&path, "chrome", &json!("junk")).unwrap();
        assert_eq!(load(&path).unwrap()["chrome"], json!({"size":16,"appearance":"system"}), "anything but an object changes nothing");
    }
}
