use serde_json::{json, Value};
use std::io::Write;
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
/// The colours a highlight can have, in key order (`1` to `5`). A record without
/// one, or with one this version does not know, is drawn in the first.
const COLORS: [&str; 5] = ["yellow", "green", "blue", "red", "purple"];

/// What one undo puts back.
enum Step {
    /// The records of the last removal, each with its place in the list.
    Removed(Vec<(usize, Value)>),
    /// The colours before the last change, by record id (none: it had none), and
    /// whether it was made in the list, where trying several is one step.
    Recolored(Vec<(String, Option<Value>)>, bool),
}
/// The lock over the highlights file, and what each reader session can undo,
/// keyed by session id, never by path: its last removal, and over it its last
/// colour change, so that trying colours never costs a removed highlight.
/// Taken after the sessions lock, never before it.
#[derive(Default)]
pub struct Highlights(Mutex<HashMap<String, Vec<Step>>>);
impl Highlights {
    /// Keeps the undo steps of the sessions `keep` accepts.
    pub fn retain_undo(&self, keep: impl Fn(&str) -> bool) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|e| e.to_string())?
            .retain(|session, _| keep(session));
        Ok(())
    }
}
/// A reader session ended: its bookmark and highlight undo steps go with it.
pub fn forget_undo(
    marks: &super::bookmarks::Bookmarks,
    highlights: &Highlights,
    session: &str,
) -> Result<(), String> {
    let marks = marks.0.lock().map(|mut undo| {
        undo.remove(session);
    });
    highlights.retain_undo(|id| id != session)?;
    marks.map_err(|e| e.to_string())
}
/// The supported records a delete may remove: anything else is not Clio's to change.
fn removable(record: &Value, ids: &[String]) -> bool {
    record["version"] == 1
        && record["id"]
            .as_str()
            .is_some_and(|id| ids.iter().any(|wanted| wanted == id))
}
/// The colour a request names: none is "the last used", and an unknown one is refused.
fn requested_color(draft: &Value) -> Result<Option<&'static str>, String> {
    if draft["color"].is_null() {
        return Ok(None);
    }
    known_color(&draft["color"]).map(Some).ok_or_else(|| "Unknown highlight color".into())
}
fn known_color(value: &Value) -> Option<&'static str> {
    COLORS.into_iter().find(|color| value == color)
}
/// Gives a record a colour and returns what it had, or None if it was drawn in it already.
fn recolor(record: &mut Value, color: &str) -> Option<(String, Option<Value>)> {
    let old = record.get("color").cloned();
    if old.as_ref().map_or(color == COLORS[0], |old| old == color) {
        return None;
    }
    record["color"] = json!(color);
    Some((record["id"].as_str()?.into(), old))
}
/// Trying one colour after another in the list is one step, back to the first.
fn remember_colors(steps: &mut Vec<Step>, old: Vec<(String, Option<Value>)>, in_list: bool) {
    if let Some(Step::Recolored(first, listed)) = steps.last() {
        if in_list && *listed && first.iter().map(|(id, _)| id).eq(old.iter().map(|(id, _)| id)) {
            return;
        }
        steps.pop();
    }
    steps.push(Step::Recolored(old, in_list));
}
fn digest(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
fn valid(anchor: &Value, format: &str) -> bool {
    if format == "epub" {
        return anchor["model"] == "epub-cfi-range-v1"
            && anchor["cfiModel"] == "foliate-html-v1"
            && anchor["cfi"]
                .as_str()
                .is_some_and(|s| super::is_valid_epub_cfi(s) && s.matches(',').count() >= 2)
            && anchor["exact"].as_str().is_some_and(|s| !s.is_empty())
            && digest(&anchor["digest"]);
    }
    if anchor["model"] != "pdf-text-offset-v1" {
        return false;
    }
    let Some(segments) = anchor["segments"].as_array() else {
        return false;
    };
    let mut previous = 0;
    !segments.is_empty()
        && segments.iter().all(|s| {
            let (Some(page), Some(start), Some(end), Some(exact), Some(prefix), Some(suffix)) = (
                s["page"].as_u64(),
                s["start"].as_u64(),
                s["end"].as_u64(),
                s["exact"].as_str(),
                s["prefix"].as_str(),
                s["suffix"].as_str(),
            ) else {
                return false;
            };
            let ok = page > 0
                && page <= u32::MAX as u64
                && (previous == 0 || page == previous + 1)
                && end > start
                && end <= 9_007_199_254_740_991
                && exact.encode_utf16().count() as u64 == end - start
                && prefix.encode_utf16().count() <= 32
                && suffix.encode_utf16().count() <= 32
                && digest(&s["digest"]);
            previous = page;
            ok
        })
}
#[allow(clippy::too_many_arguments)]
pub fn transaction(
    state: &Highlights,
    path: &Path,
    document: &str,
    session: &str,
    format: &str,
    action: &str,
    draft: Option<Value>,
    ids: &[String],
) -> Result<Value, String> {
    let mut undo = state.0.lock().map_err(|e| e.to_string())?;
    if !matches!(action, "list" | "add" | "delete" | "color" | "undo") {
        return Err("Unsupported highlight action".into());
    }
    let mut recovery_warning = None;
    let mut store: Value = match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(e) => {
                if action != "add" {
                    return Err(format!("Malformed highlights; original retained: {e}"));
                }
                let candidate = draft.as_ref().ok_or("Missing highlight")?;
                if !candidate["excerpt"].is_string() || !valid(&candidate["anchor"], format) {
                    return Err("Invalid highlight anchor".into());
                }
                let (backup, mut file) = super::create_position_sibling(
                    path,
                    "corrupt",
                    super::PositionWriteStage::QuarantineCandidate,
                    &mut |_, _| Ok(()),
                )?;
                file.write_all(&bytes).map_err(|e| e.to_string())?;
                file.sync_all().map_err(|e| e.to_string())?;
                drop(file);
                if fs::read(&backup).map_err(|e| e.to_string())? != bytes {
                    return Err("Highlight backup verification failed".into());
                }
                super::sync_position_directory(path.parent().ok_or("Invalid highlight path")?)?;
                recovery_warning = Some(format!(
                    "Malformed highlights preserved at {}",
                    backup.display()
                ));
                json!({"version":1,"documents":{}})
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({"version":1,"documents":{}}),
        Err(e) => return Err(e.to_string()),
    };
    if store["version"] != 1 || !store["documents"].is_object() {
        return Err("Unsupported highlights store; original retained".into());
    }
    // The last colour picked is part of the file, so every reader and every later start has it.
    let last_color = known_color(&store["lastColor"]).unwrap_or(COLORS[0]);
    let documents = store["documents"].as_object_mut().unwrap();
    let records = documents
        .entry(document)
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("Malformed document highlights; original retained")?;
    let mut removed = Vec::new();
    let mut recolored = Vec::new();
    let mut picked = None;
    let mut undid = None;
    let mut changed = false;
    if action == "add" {
        let draft = draft.ok_or("Missing highlight")?;
        if !draft["excerpt"].is_string() || !valid(&draft["anchor"], format) {
            return Err("Invalid highlight anchor".into());
        }
        picked = requested_color(&draft)?;
        let same = records
            .iter_mut()
            .find(|r| r["version"] == 1 && r["id"].is_string() && r["anchor"] == draft["anchor"]);
        if let Some(record) = same {
            // The passage has its highlight: a colour named now is its new one.
            recolored.extend(picked.and_then(|color| recolor(record, color)));
            changed = !recolored.is_empty();
        } else {
            static NEXT: AtomicU64 = AtomicU64::new(1);
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|e| e.to_string())?;
            records.push(json!({"version":1,"id":format!("{:x}-{}-{}",now.as_nanos(),std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)),"createdAt":now.as_millis() as u64,"excerpt":draft["excerpt"],"anchor":draft["anchor"],"color":picked.unwrap_or(last_color)}));
            changed = true;
        }
    } else if action == "color" {
        let color = requested_color(&draft.unwrap_or_default())?.ok_or("Missing highlight color")?;
        for record in records.iter_mut().filter(|record| removable(record, ids)) {
            recolored.extend(recolor(record, color));
        }
        changed = !recolored.is_empty();
    } else if action == "delete" {
        for (index, record) in records.iter().enumerate() {
            if removable(record, ids) {
                removed.push((index, record.clone()));
            }
        }
        for (index, _) in removed.iter().rev() {
            records.remove(*index);
        }
        changed = !removed.is_empty();
    } else if action == "undo" {
        // The list as it is now, with what another session added since.
        match undo.get(session).and_then(|steps| steps.last()) {
            Some(Step::Removed(removed)) => {
                undid = Some("delete");
                for (index, record) in removed {
                    if records
                        .iter()
                        .any(|r| r["id"] == record["id"] || r["anchor"] == record["anchor"])
                    {
                        continue;
                    }
                    records.insert((*index).min(records.len()), record.clone());
                    changed = true;
                }
            }
            Some(Step::Recolored(old, _)) => {
                undid = Some("color");
                for (id, color) in old {
                    for record in records.iter_mut().filter(|r| removable(r, std::slice::from_ref(id))) {
                        if record.get("color") == color.as_ref() {
                            continue;
                        }
                        match (color, record.as_object_mut()) {
                            (Some(color), _) => record["color"] = color.clone(),
                            (None, Some(fields)) => { fields.remove("color"); }
                            (None, None) => continue,
                        }
                        changed = true;
                    }
                }
            }
            None => {}
        }
    }
    let result = records.clone();
    let picked = picked.filter(|color| *color != last_color);
    if let Some(color) = picked {
        store["lastColor"] = json!(color);
    }
    let warning = if changed || picked.is_some() {
        super::bookmarks::write(path, &store)?
    } else {
        None
    };
    // Only once the file has changed: a failed write leaves the step as it was.
    if action == "delete" && changed {
        undo.insert(session.into(), vec![Step::Removed(removed)]);
    } else if action == "undo" {
        if let Some(steps) = undo.get_mut(session) {
            steps.pop();
        }
    } else if !recolored.is_empty() {
        remember_colors(undo.entry(session.into()).or_default(), recolored, action == "color");
    }
    let warning = match (recovery_warning, warning) {
        (Some(a), Some(b)) => Some(format!("{a}. {b}")),
        (a, b) => a.or(b),
    };
    Ok(json!({"records":result,"changed":changed,"undid":undid,"warning":warning}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_unknown_and_reopens() {
        let path =
            std::env::temp_dir().join(format!("clio-highlights-{}.json", std::process::id()));
        fs::write(
            &path,
            br#"{"version":1,"future":true,"documents":{"a":[{"unknown":true}]}}"#,
        )
        .unwrap();
        let draft = json!({"excerpt":"hi","anchor":{"model":"pdf-text-offset-v1","segments":[{"page":1,"start":0,"end":2,"exact":"hi","prefix":"","suffix":"","digest":"a".repeat(64)}]}});
        transaction(
            &Highlights::default(),
            &path,
            "b",
            "s",
            "pdf",
            "add",
            Some(draft.clone()),
            &[],
        )
        .unwrap();
        let result = transaction(&Highlights::default(), &path, "b", "s", "pdf", "list", None, &[]).unwrap();
        assert_eq!(result["records"].as_array().unwrap().len(), 1);
        let raw: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["future"], true);
        assert_eq!(raw["documents"]["a"][0]["unknown"], true);
        fs::write(&path, b"{broken").unwrap();
        assert!(transaction(&Highlights::default(), &path, "b", "s", "pdf", "list", None, &[]).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{broken");
        let recovered = transaction(
            &Highlights::default(),
            &path,
            "b",
            "s",
            "pdf",
            "add",
            Some(draft),
            &[],
        )
        .unwrap();
        assert!(recovered["warning"].as_str().unwrap().contains("preserved"));
        let parent = path.parent().unwrap();
        let prefix = format!("{}.corrupt.", path.file_name().unwrap().to_string_lossy());
        for entry in fs::read_dir(parent).unwrap().flatten() {
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                assert_eq!(fs::read(entry.path()).unwrap(), b"{broken");
                fs::remove_file(entry.path()).unwrap();
            }
        }
        fs::remove_file(path).unwrap();
    }

    fn draft(exact: &str) -> Value {
        json!({"excerpt":exact,"anchor":{"model":"pdf-text-offset-v1","segments":[{"page":1,"start":0,"end":exact.len(),"exact":exact,"prefix":"","suffix":"","digest":"a".repeat(64)}]}})
    }
    fn excerpts(result: &Value) -> Vec<&str> {
        result["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["excerpt"].as_str().unwrap_or("?"))
            .collect()
    }
    struct Store {
        directory: std::path::PathBuf,
        path: std::path::PathBuf,
        state: Highlights,
    }
    impl Store {
        fn new(name: &str) -> Self {
            let directory =
                std::env::temp_dir().join(format!("clio-highlights-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&directory);
            fs::create_dir_all(&directory).unwrap();
            Store { path: directory.join("highlights.json"), directory, state: Highlights::default() }
        }
        fn try_run(&self, session: &str, action: &str, draft: Option<Value>, ids: &[&str]) -> Result<Value, String> {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            transaction(&self.state, &self.path, "book", session, "pdf", action, draft, &ids)
        }
        fn run(&self, session: &str, action: &str, ids: &[&str]) -> Value {
            self.try_run(session, action, None, ids).unwrap()
        }
        /// Adds a highlight and returns its id.
        fn add(&self, session: &str, exact: &str) -> String {
            let result = self.try_run(session, "add", Some(draft(exact)), &[]).unwrap();
            result["records"].as_array().unwrap().last().unwrap()["id"].as_str().unwrap().into()
        }
        fn raw(&self) -> Value {
            serde_json::from_slice(&fs::read(&self.path).unwrap()).unwrap()
        }
    }
    impl Drop for Store {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.directory); }
    }

    #[test]
    fn delete_then_undo_puts_one_record_back_in_its_place_once() {
        let store = Store::new("undo");
        let ids: Vec<String> = ["one", "two", "three"].iter().map(|x| store.add("s", x)).collect();
        // A field a later version adds comes back with its record.
        let mut raw = store.raw();
        raw["documents"]["book"][1]["note"] = json!({"text":"keep me"});
        fs::write(&store.path, serde_json::to_vec(&raw).unwrap()).unwrap();
        let deleted = store.run("s", "delete", &[&ids[1]]);
        assert_eq!((excerpts(&deleted), &deleted["changed"]), (vec!["one", "three"], &json!(true)));
        assert_eq!(excerpts(&store.run("other", "undo", &[])), ["one", "three"], "another session has nothing to undo");
        assert_eq!(excerpts(&store.run("s", "undo", &[])), ["one", "two", "three"]);
        assert_eq!(store.raw(), raw);
        let before = fs::read(&store.path).unwrap();
        assert_eq!(store.run("s", "undo", &[])["changed"], false);
        assert_eq!(fs::read(&store.path).unwrap(), before);
        // One step: the second removal replaces the first.
        store.run("s", "delete", &[&ids[0]]);
        store.run("s", "delete", &[&ids[2]]);
        assert_eq!(excerpts(&store.run("s", "undo", &[])), ["two", "three"]);
        assert_eq!(store.run("s", "undo", &[])["changed"], false);
    }

    #[test]
    fn an_unknown_id_writes_nothing_and_keeps_the_undo_step() {
        let store = Store::new("unknown-id");
        assert_eq!(store.run("s", "delete", &["missing"])["changed"], false);
        assert!(!store.path.exists());
        let id = store.add("s", "one");
        store.add("s", "two");
        store.run("s", "delete", &[&id]);
        // Re-spaced by hand: any write at all would show.
        fs::write(&store.path, serde_json::to_string_pretty(&store.raw()).unwrap()).unwrap();
        let before = fs::read(&store.path).unwrap();
        for ids in [&["missing"][..], &[], &[&id]] {
            assert_eq!(store.run("s", "delete", ids)["changed"], false);
            assert_eq!(fs::read(&store.path).unwrap(), before);
        }
        assert_eq!(excerpts(&store.run("s", "undo", &[])), ["one", "two"]);
    }

    #[test]
    fn records_that_are_not_clios_survive_a_delete_and_an_undo() {
        let store = Store::new("foreign");
        let id = store.add("s", "one");
        let mut raw = store.raw();
        raw["future"] = json!({"keep":[1, 2.5, null]});
        raw["documents"]["other"] = json!([{"version":1,"id":id,"excerpt":"another book's"}]);
        let records = raw["documents"]["book"].as_array_mut().unwrap();
        records.insert(0, json!({"version":9,"id":"future","anchor":{"model":"future"},"opaque":{"keep":true}}));
        records.push(json!("not even a record"));
        fs::write(&store.path, serde_json::to_vec(&raw).unwrap()).unwrap();
        assert_eq!(store.run("s", "delete", &["future"])["changed"], false, "a later version's record is not removed");
        store.run("s", "delete", &[&id]);
        let mut expected = raw.clone();
        expected["documents"]["book"].as_array_mut().unwrap().remove(1);
        assert_eq!(store.raw(), expected);
        store.run("s", "undo", &[]);
        assert_eq!(store.raw(), raw);
    }

    #[test]
    fn undo_keeps_what_another_session_did_and_never_doubles() {
        let store = Store::new("two-sessions");
        let ids: Vec<String> = ["one", "two", "three"].iter().map(|x| store.add("a", x)).collect();
        store.run("a", "delete", &[&ids[2]]);
        store.add("b", "from b");
        assert_eq!(excerpts(&store.run("a", "undo", &[])), ["one", "two", "three", "from b"]);
        // The list is shorter than the old place: at the end.
        store.run("a", "delete", &[&ids[2]]);
        store.run("b", "delete", &[&ids[0]]);
        store.run("b", "delete", &[&ids[1]]);
        assert_eq!(excerpts(&store.run("a", "undo", &[])), ["from b", "three"]);
        // The same passage was highlighted again meanwhile: nothing to put back, and the step is used.
        store.run("a", "delete", &[&ids[2]]);
        store.add("b", "three");
        let before = fs::read(&store.path).unwrap();
        assert_eq!(store.run("a", "undo", &[])["changed"], false);
        assert_eq!(fs::read(&store.path).unwrap(), before);
        assert_eq!(excerpts(&store.run("a", "list", &[])), ["from b", "three"]);
    }

    #[test]
    fn delete_and_undo_never_touch_a_malformed_or_newer_store() {
        let store = Store::new("malformed");
        let id = store.add("s", "one");
        store.run("s", "delete", &[&id]);
        for bytes in [&b"{broken"[..], br#"{"version":2,"documents":{"book":[]}}"#, br#"{"version":1,"documents":{"book":{}}}"#] {
            fs::write(&store.path, bytes).unwrap();
            for action in ["delete", "undo"] {
                assert!(store.try_run("s", action, None, &[&id]).is_err());
                assert_eq!(fs::read(&store.path).unwrap(), bytes);
            }
        }
        assert_eq!(fs::read_dir(&store.directory).unwrap().count(), 1, "no backup was made");
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_write_changes_neither_the_file_nor_the_undo_step() {
        use std::os::unix::fs::PermissionsExt;
        let store = Store::new("failed-write");
        let ids: Vec<String> = ["one", "two"].iter().map(|x| store.add("s", x)).collect();
        store.run("s", "delete", &[&ids[0]]);
        let before = fs::read(&store.path).unwrap();
        let mode = |mode| fs::set_permissions(&store.directory, fs::Permissions::from_mode(mode)).unwrap();
        mode(0o500);
        let writable = fs::write(store.directory.join("probe"), b"").is_ok();
        let failed = (store.try_run("s", "delete", None, &[&ids[1]]), store.try_run("s", "undo", None, &[]));
        mode(0o700);
        // Root writes anywhere: nothing to check there.
        if writable { return; }
        assert!(failed.0.is_err() && failed.1.is_err());
        assert_eq!(fs::read(&store.path).unwrap(), before);
        assert_eq!(excerpts(&store.run("s", "undo", &[])), ["one", "two"], "the first removal can still be undone");
    }

    /// `add` with a colour, or without one (`H`): the drawn colours, oldest record first.
    fn colors(result: &Value) -> Vec<&str> {
        result["records"].as_array().unwrap().iter().map(|r| r["color"].as_str().unwrap_or("none")).collect()
    }
    impl Store {
        fn pick(&self, session: &str, exact: &str, color: Option<&str>) -> Value {
            let mut draft = draft(exact);
            if let Some(color) = color { draft["color"] = json!(color); }
            self.try_run(session, "add", Some(draft), &[]).unwrap()
        }
        fn color(&self, session: &str, id: &str, color: &str) -> Value {
            self.try_run(session, "color", Some(json!({"color":color})), &[id]).unwrap()
        }
    }

    #[test]
    fn a_new_highlight_has_the_colour_picked_or_the_last_one_used() {
        let store = Store::new("colors");
        assert_eq!(colors(&store.pick("s", "one", None)), ["yellow"]);
        store.pick("s", "two", Some("blue"));
        // The last colour outlives the session and the app, for every book.
        let other = transaction(&Highlights::default(), &store.path, "other", "t", "pdf", "add", Some(draft("x")), &[]).unwrap();
        assert_eq!(colors(&other), ["blue"]);
        assert_eq!(store.raw()["lastColor"], "blue");
        // Changing an older highlight in the list is not a pick.
        let id = store.raw()["documents"]["book"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(colors(&store.color("s", &id, "red")), ["red", "blue"]);
        assert_eq!(colors(&store.pick("s", "three", None)), ["red", "blue", "blue"]);
        // A last colour of a later version is yellow here.
        let mut raw = store.raw();
        raw["lastColor"] = json!("teal");
        fs::write(&store.path, serde_json::to_vec(&raw).unwrap()).unwrap();
        assert_eq!(colors(&store.pick("s", "four", None))[3], "yellow");
        assert_eq!(store.raw()["lastColor"], "teal", "only a pick replaces it");
    }

    #[test]
    fn a_colour_on_a_highlighted_passage_changes_it_and_never_doubles_it() {
        let store = Store::new("again");
        store.pick("s", "one", None);
        let again = store.pick("s", "one", Some("green"));
        assert_eq!((colors(&again), &again["changed"]), (vec!["green"], &json!(true)));
        for color in [None, Some("green")] {
            let before = fs::read(&store.path).unwrap();
            assert_eq!(store.pick("s", "one", color)["changed"], false);
            assert_eq!(fs::read(&store.path).unwrap(), before);
        }
        let undone = store.run("s", "undo", &[]);
        assert_eq!((colors(&undone), &undone["undid"]), (vec!["yellow"], &json!("color")));
    }

    #[test]
    fn highlights_from_before_colours_load_unchanged_and_get_one_only_when_asked() {
        let store = Store::new("old-file");
        let old = json!({"version":1,"documents":{"book":[
            {"version":1,"id":"a","createdAt":1,"excerpt":"one","anchor":draft("one")["anchor"]},
            {"version":1,"id":"b","createdAt":2,"excerpt":"two","anchor":draft("two")["anchor"],"color":"teal","note":"kept"}]}});
        let bytes = serde_json::to_vec_pretty(&old).unwrap();
        fs::write(&store.path, &bytes).unwrap();
        assert_eq!(store.run("s", "list", &[])["records"], old["documents"]["book"]);
        // Yellow is what "a" has already: nothing to write.
        assert_eq!(store.color("s", "a", "yellow")["changed"], false);
        assert_eq!(fs::read(&store.path).unwrap(), bytes);
        // Another highlight leaves both as they are, the unknown colour included.
        store.add("s", "three");
        assert_eq!(store.raw()["documents"]["book"].as_array().unwrap()[..2], old["documents"]["book"].as_array().unwrap()[..]);
        // Undo takes the field away again, and brings the unknown colour back.
        for id in ["a", "b"] {
            let before = store.raw();
            assert_eq!(store.color("s", id, "red")["changed"], true);
            store.run("s", "undo", &[]);
            assert_eq!(store.raw(), before);
        }
    }

    #[test]
    fn undo_goes_back_over_colours_and_then_a_removal() {
        let store = Store::new("color-undo");
        let ids: Vec<String> = ["one", "two"].iter().map(|x| store.add("s", x)).collect();
        store.color("s", &ids[0], "purple");
        store.run("s", "delete", &[&ids[0]]);
        // Three colours tried on one highlight are one step.
        for color in ["green", "blue", "red"] { store.color("s", &ids[1], color); }
        assert_eq!(colors(&store.run("s", "undo", &[])), ["yellow"]);
        let back = store.run("s", "undo", &[]);
        assert_eq!((excerpts(&back), colors(&back)), (vec!["one", "two"], vec!["purple", "yellow"]), "a removed highlight comes back in its colour");
        assert_eq!(store.run("s", "undo", &[])["changed"], false);
        // A number on the page and arrows in the list are two changes: the list's go first.
        store.pick("s", "two", Some("red"));
        store.color("s", &ids[1], "green");
        assert_eq!(colors(&store.color("s", &ids[1], "blue")), ["purple", "blue"]);
        assert_eq!(colors(&store.run("s", "undo", &[])), ["purple", "red"]);
        // A highlight removed meanwhile by another session is no error.
        store.color("s", &ids[0], "blue");
        store.run("t", "delete", &[&ids[0]]);
        assert_eq!(store.run("s", "undo", &[])["changed"], false);
    }

    #[test]
    fn an_unknown_colour_is_refused_and_a_later_versions_record_left_alone() {
        let store = Store::new("bad-color");
        store.add("s", "one");
        let mut raw = store.raw();
        raw["documents"]["book"].as_array_mut().unwrap().push(json!({"version":9,"id":"future","color":"yellow"}));
        fs::write(&store.path, serde_json::to_vec(&raw).unwrap()).unwrap();
        let mut bad = draft("two");
        bad["color"] = json!("url(x)");
        assert!(store.try_run("s", "add", Some(bad), &[]).is_err());
        for draft in [None, Some(json!({})), Some(json!({"color":"teal"})), Some(json!({"color":3}))] {
            assert!(store.try_run("s", "color", draft, &["future"]).is_err());
        }
        assert_eq!(store.color("s", "future", "blue")["changed"], false);
        assert_eq!(store.raw(), raw);
    }
}
