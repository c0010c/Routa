//! Remote AI app catalog + icons with a local cache and the bundled catalog as fallback.
//!
//! Layout under `<data_dir>/ai-apps/`: `catalog.json` (last good remote catalog),
//! `icons/<id>.png`, and `icons.json` (id -> icon path the cached PNG was downloaded from;
//! an icon is re-downloaded when the catalog's path for that id differs or the file is missing).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::ai_apps::catalog::{bundled, parse_catalog, Catalog};
use crate::subscription::fetch::fetch_bytes;

pub const CATALOG_URL: &str = "https://raw.githubusercontent.com/c0010c/Routa/main/catalog/ai-apps.json";

const MAX_CATALOG_BYTES: usize = 1024 * 1024;
const MAX_ICON_BYTES: usize = 512 * 1024;

pub struct CatalogStore {
    dir: PathBuf,
    url: String,
}

/// Ids become file names, so only a conservative character set is accepted.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Icon paths must stay relative to the catalog directory.
fn safe_icon_path(p: &str) -> bool {
    !p.is_empty()
        && !p.starts_with('/')
        && !p.starts_with('\\')
        && !p.contains(':')
        && !p.split(['/', '\\']).any(|seg| seg == "..")
}

impl CatalogStore {
    pub fn new(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("ai-apps"), url: CATALOG_URL.to_string() }
    }

    #[cfg(test)]
    pub fn with_url(data_dir: &Path, url: &str) -> Self {
        Self { dir: data_dir.join("ai-apps"), url: url.to_string() }
    }

    fn catalog_path(&self) -> PathBuf {
        self.dir.join("catalog.json")
    }
    fn index_path(&self) -> PathBuf {
        self.dir.join("icons.json")
    }
    fn icon_path(&self, id: &str) -> PathBuf {
        self.dir.join("icons").join(format!("{id}.png"))
    }

    /// The cached catalog when it parses, otherwise the bundled one.
    pub fn load(&self) -> Catalog {
        std::fs::read_to_string(self.catalog_path())
            .ok()
            .and_then(|s| parse_catalog(&s).ok())
            .filter(|c| !c.apps.is_empty())
            .unwrap_or_else(bundled)
    }

    /// Download the catalog; only a successfully parsed one replaces the cache (atomically).
    /// Missing or changed icons are then fetched; individual icon failures are ignored.
    pub async fn refresh(&self, via_proxy: Option<u16>) -> Result<Catalog, String> {
        let bytes = fetch_bytes(&self.url, via_proxy, MAX_CATALOG_BYTES).await.map_err(|e| e.to_string())?;
        let text = String::from_utf8(bytes).map_err(|_| "清单不是有效的 UTF-8".to_string())?;
        let catalog = parse_catalog(&text)?;
        if catalog.apps.is_empty() {
            return Err("清单中没有可用的应用".to_string());
        }
        std::fs::create_dir_all(self.dir.join("icons")).map_err(|e| e.to_string())?;
        write_atomic(&self.catalog_path(), text.as_bytes())?;

        let base = self.url.rsplit_once('/').map(|(b, _)| b).unwrap_or("");
        let mut index: HashMap<String, String> = std::fs::read_to_string(self.index_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let mut index_dirty = false;
        for entry in &catalog.apps {
            let Some(icon) = entry.icon.as_deref() else { continue };
            if !safe_id(&entry.id) || !safe_icon_path(icon) {
                continue;
            }
            let file = self.icon_path(&entry.id);
            if index.get(&entry.id).map(String::as_str) == Some(icon) && file.is_file() {
                continue;
            }
            let url = format!("{base}/{}", icon.replace('\\', "/"));
            let Ok(png) = fetch_bytes(&url, via_proxy, MAX_ICON_BYTES).await else { continue };
            if write_atomic(&file, &png).is_ok() {
                index.insert(entry.id.clone(), icon.to_string());
                index_dirty = true;
            }
        }
        if index_dirty {
            if let Ok(json) = serde_json::to_vec(&index) {
                let _ = write_atomic(&self.index_path(), &json);
            }
        }
        Ok(catalog)
    }

    /// Cached PNG bytes for an app id.
    pub fn icon(&self, id: &str) -> Option<Vec<u8>> {
        if !safe_id(id) {
            return None;
        }
        std::fs::read(self.icon_path(id)).ok()
    }
}

/// Write to a temp sibling then rename, so a crash never leaves a half-written file.
fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_apps::catalog::{bundled, Catalog};

    fn one_entry_catalog() -> Catalog {
        let mut c = bundled();
        c.apps.truncate(1);
        c
    }

    #[test]
    fn falls_back_to_cache_then_bundled() {
        let tmp = tempfile::tempdir().unwrap();
        let store = CatalogStore::new(tmp.path());
        assert_eq!(store.load(), bundled());
        let one = one_entry_catalog();
        std::fs::create_dir_all(tmp.path().join("ai-apps")).unwrap();
        std::fs::write(tmp.path().join("ai-apps/catalog.json"), serde_json::to_string(&one).unwrap()).unwrap();
        assert_eq!(store.load(), one);
        std::fs::write(tmp.path().join("ai-apps/catalog.json"), "garbage").unwrap();
        assert_eq!(store.load(), bundled());
    }

    #[tokio::test]
    async fn refresh_failure_keeps_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let one = one_entry_catalog();
        std::fs::create_dir_all(tmp.path().join("ai-apps")).unwrap();
        std::fs::write(tmp.path().join("ai-apps/catalog.json"), serde_json::to_string(&one).unwrap()).unwrap();
        let store = CatalogStore::with_url(tmp.path(), "http://127.0.0.1:9/ai-apps.json");
        assert!(store.refresh(None).await.is_err());
        assert_eq!(store.load(), one);
    }

    #[tokio::test]
    async fn refresh_downloads_catalog_and_icons() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let s = MockServer::start().await;
        let mut c = one_entry_catalog();
        c.apps[0].icon = Some("icons/x.png".into());
        let mut bad = c.apps[0].clone();
        bad.id = "evil".into();
        bad.icon = Some("../secret.png".into());
        c.apps.push(bad);
        Mock::given(method("GET")).and(path("/catalog/ai-apps.json"))
            .respond_with(ResponseTemplate::new(200).set_body_string(serde_json::to_string(&c).unwrap()))
            .mount(&s).await;
        Mock::given(method("GET")).and(path("/catalog/icons/x.png"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![1u8, 2, 3]))
            .expect(1).mount(&s).await;
        let tmp = tempfile::tempdir().unwrap();
        let store = CatalogStore::with_url(tmp.path(), &format!("{}/catalog/ai-apps.json", s.uri()));
        let got = store.refresh(None).await.unwrap();
        assert_eq!(got, c);
        assert_eq!(store.load(), c);
        assert_eq!(store.icon(&c.apps[0].id), Some(vec![1, 2, 3]));
        assert_eq!(store.icon("evil"), None);
        // Unchanged icon path: not downloaded again (expect(1) above).
        store.refresh(None).await.unwrap();
    }

    #[test]
    fn empty_cached_catalog_falls_back_to_bundled() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("ai-apps")).unwrap();
        std::fs::write(tmp.path().join("ai-apps/catalog.json"), r#"{"version":1,"apps":[]}"#).unwrap();
        assert_eq!(CatalogStore::new(tmp.path()).load(), bundled());
    }

    #[tokio::test]
    async fn refresh_with_empty_catalog_keeps_cache() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"version":1,"apps":[]}"#))
            .mount(&s).await;
        let tmp = tempfile::tempdir().unwrap();
        let one = one_entry_catalog();
        std::fs::create_dir_all(tmp.path().join("ai-apps")).unwrap();
        std::fs::write(tmp.path().join("ai-apps/catalog.json"), serde_json::to_string(&one).unwrap()).unwrap();
        let store = CatalogStore::with_url(tmp.path(), &format!("{}/c/ai-apps.json", s.uri()));
        assert!(store.refresh(None).await.is_err());
        assert_eq!(store.load(), one);
    }
}
