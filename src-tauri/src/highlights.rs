use serde_json::{json, Value};
use std::io::Write;
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
#[derive(Default)]
pub struct Highlights(Mutex<()>);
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
pub fn transaction(
    state: &Highlights,
    path: &Path,
    document: &str,
    format: &str,
    action: &str,
    draft: Option<Value>,
) -> Result<Value, String> {
    let _lock = state.0.lock().map_err(|e| e.to_string())?;
    if action != "list" && action != "add" {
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
    let documents = store["documents"].as_object_mut().unwrap();
    let records = documents
        .entry(document)
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("Malformed document highlights; original retained")?;
    if action == "add" {
        let draft = draft.ok_or("Missing highlight")?;
        if !draft["excerpt"].is_string() || !valid(&draft["anchor"], format) {
            return Err("Invalid highlight anchor".into());
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?;
        records.push(json!({"version":1,"id":format!("{:x}-{}-{}",now.as_nanos(),std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)),"createdAt":now.as_millis() as u64,"excerpt":draft["excerpt"],"anchor":draft["anchor"]}));
    }
    let result = records.clone();
    let warning = if action == "add" {
        super::bookmarks::write(path, &store)?
    } else {
        None
    };
    let warning = match (recovery_warning, warning) {
        (Some(a), Some(b)) => Some(format!("{a}. {b}")),
        (a, b) => a.or(b),
    };
    Ok(json!({"records":result,"changed":action=="add","warning":warning}))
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
            "pdf",
            "add",
            Some(draft.clone()),
        )
        .unwrap();
        let result = transaction(&Highlights::default(), &path, "b", "pdf", "list", None).unwrap();
        assert_eq!(result["records"].as_array().unwrap().len(), 1);
        let raw: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["future"], true);
        assert_eq!(raw["documents"]["a"][0]["unknown"], true);
        fs::write(&path, b"{broken").unwrap();
        assert!(transaction(&Highlights::default(), &path, "b", "pdf", "list", None).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{broken");
        let recovered = transaction(
            &Highlights::default(),
            &path,
            "b",
            "pdf",
            "add",
            Some(draft),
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
}
