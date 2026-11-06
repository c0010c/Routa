//! Catalog format and parser. The catalog is a JSON file (`catalog/ai-apps.json`) that is
//! bundled into the binary and may be refreshed from a remote copy.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::model::types::NodeFailurePolicy;

/// How to start an app: a plain exe (may contain `%VAR%` prefixes) or a packaged app's AUMID.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum LaunchSpec {
    Exe { exe: String },
    Aumid { aumid: String },
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct CatalogEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Icon path relative to the catalog location (e.g. `icons/openai.png`).
    #[serde(default)]
    pub icon: Option<String>,
    /// Process names (exe file names) that should be proxied for this app.
    pub processes: Vec<String>,
    /// Locations that indicate the app is installed. See `detect::expand` for the syntax.
    #[serde(default)]
    pub detect: Vec<String>,
    #[serde(default)]
    pub launch: Option<LaunchSpec>,
    #[serde(default)]
    pub on_node_failure: NodeFailurePolicy,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Catalog {
    pub version: u32,
    pub apps: Vec<CatalogEntry>,
}

#[derive(Deserialize)]
struct RawCatalog {
    version: u32,
    apps: Vec<serde_json::Value>,
}

/// Parses a catalog. Fails only when the top level is not `{version, apps: [...]}`; broken entries,
/// entries without id/name/processes and repeated ids (first one wins) are skipped.
pub fn parse_catalog(json: &str) -> Result<Catalog, String> {
    let raw: RawCatalog = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let mut seen = HashSet::new();
    let apps = raw
        .apps
        .into_iter()
        .filter_map(|v| serde_json::from_value::<CatalogEntry>(v).ok())
        .filter(|a| !a.id.is_empty() && !a.name.is_empty() && !a.processes.is_empty())
        .filter(|a| seen.insert(a.id.clone()))
        .collect();
    Ok(Catalog { version: raw.version, apps })
}

/// The catalog compiled into the binary. A parse failure is a build-time mistake, caught by tests.
pub fn bundled() -> Catalog {
    parse_catalog(include_str!("../../../catalog/ai-apps.json")).expect("bundled AI app catalog must parse")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalog_parses_and_merges_chatgpt_with_codex() {
        let c = bundled();
        let openai = c.apps.iter().find(|a| a.id == "openai").unwrap();
        assert_eq!(openai.processes, ["ChatGPT.exe", "codex.exe"]);
        let ids: HashSet<_> = c.apps.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids.len(), c.apps.len());
        // A process may belong to one app only.
        let mut procs: Vec<_> = c.apps.iter().flat_map(|a| &a.processes).map(|p| p.to_lowercase()).collect();
        let n = procs.len();
        procs.sort();
        procs.dedup();
        assert_eq!(procs.len(), n);
    }

    #[test]
    fn bad_entry_is_skipped_not_fatal() {
        let c = parse_catalog(r#"{"version":1,"apps":[{"id":"a","name":"A","description":"","processes":["a.exe"],"detect":[]},{"id":"b"},{"id":"","name":"x","processes":["x.exe"]},{"id":"a","name":"A2","description":"","processes":["z.exe"],"detect":[]}]}"#).unwrap();
        assert_eq!(c.apps.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["A"]);
    }

    #[test]
    fn node_failure_policy_defaults_to_direct() {
        let c = parse_catalog(r#"{"version":1,"apps":[{"id":"a","name":"A","description":"","processes":["a.exe"],"detect":[]},{"id":"b","name":"B","description":"","processes":["b.exe"],"detect":[],"on_node_failure":"block"}]}"#).unwrap();
        assert_eq!((c.apps[0].on_node_failure, c.apps[1].on_node_failure), (NodeFailurePolicy::Direct, NodeFailurePolicy::Block));
    }

    #[test]
    fn non_catalog_json_is_an_error() {
        assert!(parse_catalog("<html>").is_err());
        assert!(parse_catalog(r#"{"apps":"x"}"#).is_err());
    }

    #[test]
    fn launch_spec_forms() {
        let c = parse_catalog(r#"{"version":1,"apps":[{"id":"a","name":"A","description":"","processes":["a.exe"],"detect":[],"launch":{"aumid":"P!App"}},{"id":"b","name":"B","description":"","processes":["b.exe"],"detect":[],"launch":{"exe":"%X%\\b.exe"}}]}"#).unwrap();
        assert_eq!(c.apps[0].launch, Some(LaunchSpec::Aumid { aumid: "P!App".into() }));
        assert_eq!(c.apps[1].launch, Some(LaunchSpec::Exe { exe: r"%X%\b.exe".into() }));
    }
}
