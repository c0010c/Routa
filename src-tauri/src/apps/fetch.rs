use super::catalog::{bundled, parse_catalog, Catalog};
use super::ManagedApps;
use crate::updater::download::MIRRORS;
use std::sync::Arc;
use std::time::Duration;

pub const CATALOG_URL: &str = "https://raw.githubusercontent.com/c0010c/Routa/main/presets/ai-apps.json";
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BODY: usize = 1024 * 1024;
const REFRESH_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// 镜像优先，最后直连 GitHub。
pub fn sources() -> Vec<String> {
    MIRRORS
        .iter()
        .map(|m| format!("{m}{CATALOG_URL}"))
        .chain(std::iter::once(CATALOG_URL.to_string()))
        .collect()
}

/// 在 remote、cached、内置 bundled() 间按 revision 防降级选择：
/// 1. 本地基线 = cached（合法且 revision >= bundled().revision）或 bundled()；
/// 2. remote 合法且 revision >= 本地基线.revision → (remote, Some(原文，用于写缓存))；
/// 3. 否则返回 (本地基线, None)。
pub fn choose(remote: Option<&str>, cached: Option<&str>) -> (Catalog, Option<String>) {
    let base = bundled();
    let local = cached
        .and_then(|s| parse_catalog(s).ok())
        .filter(|c| c.revision >= base.revision)
        .unwrap_or(base);
    if let Some(r) = remote {
        if let Ok(c) = parse_catalog(r) {
            if c.revision >= local.revision {
                return (c, Some(r.to_string()));
            }
        }
    }
    (local, None)
}

/// 单个来源的验收：HTTP 200、正文通过 parse_catalog 且 revision >= min_revision 才算数。
fn accept(status: reqwest::StatusCode, body: String, min_revision: u64) -> Option<String> {
    if status != reqwest::StatusCode::OK {
        return None;
    }
    parse_catalog(&body)
        .ok()
        .filter(|c| c.revision >= min_revision)
        .map(|_| body)
}

/// 单个来源：正文最多 1 MiB（有 Content-Length 先看它，再看实际读到的长度，任何状态码都一样），
/// 且须 HTTP 200、通过 parse_catalog、revision >= min_revision。
async fn fetch_one(client: &reqwest::Client, url: &str, min_revision: u64) -> Result<String, String> {
    let too_large = || "rejected: body over 1 MiB".to_string();
    let mut resp = client.get(url).timeout(FETCH_TIMEOUT).send().await.map_err(|e| format!("failed: {e}"))?;
    if resp.content_length().is_some_and(|n| n > MAX_BODY as u64) {
        return Err(too_large());
    }
    let status = resp.status();
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("reading failed: {e}"))? {
        if buf.len() + chunk.len() > MAX_BODY {
            return Err(too_large());
        }
        buf.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(buf).map_err(|_| "rejected: body is not UTF-8".to_string())?;
    accept(status, body, min_revision)
        .ok_or_else(|| format!("rejected (HTTP {status}, invalid catalog, or stale revision < {min_revision})"))
}

async fn fetch_remote_from(client: &reqwest::Client, urls: &[String], min_revision: u64) -> Option<String> {
    for url in urls {
        match fetch_one(client, url, min_revision).await {
            Ok(t) => return Some(t),
            Err(e) => eprintln!("apps: {url} {e}"),
        }
    }
    None
}

/// 依次尝试 sources()，每个 10 秒超时；只返回 200、通过校验且 revision >= min_revision 的正文。
pub async fn fetch_remote(client: &reqwest::Client, min_revision: u64) -> Option<String> {
    fetch_remote_from(client, &sources(), min_revision).await
}

/// 立即刷新一次，之后每 24 小时一次。客户端不经过代理。
pub fn spawn_refresh(state: Arc<ManagedApps>, on_change: impl Fn(&Catalog) + Send + Sync + 'static) {
    tauri::async_runtime::spawn(async move {
        let client = match reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                eprintln!("apps: building http client failed: {e}");
                return;
            }
        };
        loop {
            refresh_once(&client, &state, &on_change).await;
            tokio::time::sleep(REFRESH_INTERVAL).await;
        }
    });
}

async fn refresh_once(client: &reqwest::Client, state: &ManagedApps, on_change: &impl Fn(&Catalog)) {
    let cached = std::fs::read_to_string(state.cache_path()).ok();
    let cached_rev = cached
        .as_deref()
        .and_then(|s| parse_catalog(s).ok())
        .map_or(0, |c| c.revision);
    let min_revision = bundled().revision.max(cached_rev).max(state.catalog().revision);
    let remote = fetch_remote(client, min_revision).await;
    let (chosen, to_cache) = choose(remote.as_deref(), cached.as_deref());
    if let Some(raw) = to_cache {
        if let Err(e) = write_cache(state.cache_path(), &raw) {
            eprintln!("apps: writing cache failed: {e}");
        }
    }
    if chosen != state.catalog() {
        state.set(chosen.clone());
        on_change(&chosen);
    }
}

fn write_cache(path: &std::path::Path, raw: &str) -> std::io::Result<()> {
    crate::store::write_bytes_atomic(path, raw.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_rev(name: &str, revision: u64) -> String {
        let mut c = bundled();
        c.revision = revision;
        c.apps[0].name = name.into();
        serde_json::to_string(&c).unwrap()
    }

    fn valid(name: &str) -> String {
        valid_rev(name, bundled().revision)
    }

    #[test]
    fn accept_requires_200_valid_catalog_and_min_revision() {
        use reqwest::StatusCode;
        let ok = valid_rev("A", 2);
        assert_eq!(accept(StatusCode::OK, ok.clone(), 1), Some(ok.clone()));
        assert_eq!(accept(StatusCode::OK, ok.clone(), 2), Some(ok.clone()));
        assert!(accept(StatusCode::OK, ok.clone(), 3).is_none());
        assert!(accept(StatusCode::OK, "<html>captive</html>".into(), 0).is_none());
        assert!(accept(StatusCode::NOT_FOUND, ok, 0).is_none());
    }

    async fn serve(status: u16, body: String) -> wiremock::MockServer {
        use wiremock::{matchers::method, Mock, MockServer, ResponseTemplate};
        let s = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(status).set_body_string(body)).mount(&s).await;
        s
    }

    /// Answers once without Content-Length; the body ends when the connection closes.
    async fn serve_unsized(body: String) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = l.accept().await.unwrap();
            let mut req = [0u8; 1024];
            let _ = sock.read(&mut req).await;
            let head = "HTTP/1.1 200 OK
Connection: close

";
            let _ = sock.write_all(head.as_bytes()).await;
            let _ = sock.write_all(body.as_bytes()).await;
        });
        format!("http://{addr}/")
    }

    fn test_client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    #[tokio::test]
    async fn fetch_one_accepts_valid_catalog_under_cap() {
        let s = serve(200, valid("A")).await;
        assert_eq!(fetch_one(&test_client(), &s.uri(), bundled().revision).await, Ok(valid("A")));
    }

    #[tokio::test]
    async fn fetch_one_rejects_bodies_over_one_mib() {
        let client = test_client();
        let big = "a".repeat(MAX_BODY + 1);
        for status in [200, 404] {
            let s = serve(status, big.clone()).await;
            let e = fetch_one(&client, &s.uri(), 0).await.unwrap_err();
            assert!(e.contains("1 MiB"), "{status}: {e}");
        }
        let e = fetch_one(&client, &serve_unsized(big).await, 0).await.unwrap_err();
        assert!(e.contains("1 MiB"), "{e}");
    }

    #[tokio::test]
    async fn fetch_remote_skips_stale_mirror_and_falls_back_to_newer_source() {
        let stale = serve(200, valid_rev("Stale", 0)).await;
        let fresh = serve(200, valid_rev("Fresh", 2)).await;
        let client = test_client();
        let urls = vec![stale.uri(), fresh.uri()];
        let got = fetch_remote_from(&client, &urls, 1).await;
        assert_eq!(got, Some(valid_rev("Fresh", 2)));
    }

    #[test]
    fn sources_try_mirrors_then_github() {
        assert_eq!(
            sources(),
            vec![
                format!("https://gh-proxy.org/{CATALOG_URL}"),
                format!("https://ghfast.top/{CATALOG_URL}"),
                CATALOG_URL.to_string()
            ]
        );
    }

    #[test]
    fn choose_prefers_valid_remote_then_cache_then_bundled() {
        let (a, b) = (valid("A"), valid("B"));
        let (c, w) = choose(Some(&a), Some(&b));
        assert_eq!(c.apps[0].name, "A");
        assert_eq!(w.as_deref(), Some(a.as_str()));

        let (c, w) = choose(Some("garbage"), Some(&b));
        assert_eq!(c.apps[0].name, "B");
        assert!(w.is_none());

        let (c, w) = choose(Some("garbage"), Some("garbage"));
        assert_eq!(c, bundled());
        assert!(w.is_none());

        assert_eq!(choose(None, None).0, bundled());
    }

    #[test]
    fn choose_rejects_stale_remote_and_stale_cache_below_baseline() {
        let rev = bundled().revision;
        let stale_old = valid_rev("Legacy", rev.saturating_sub(1));
        assert!(rev >= 1);

        // Stale cache below bundled revision is ignored in favor of bundled.
        let (c, w) = choose(None, Some(&stale_old));
        assert_eq!(c, bundled());
        assert!(w.is_none());

        // Stale remote below bundled revision is rejected.
        let (c, w) = choose(Some(&stale_old), None);
        assert_eq!(c, bundled());
        assert!(w.is_none());

        // Stale remote below newer cache revision does not downgrade cache.
        let newer_cache = valid_rev("CachedNew", rev + 2);
        let older_remote = valid_rev("RemoteOld", rev + 1);
        let (c, w) = choose(Some(&older_remote), Some(&newer_cache));
        assert_eq!(c.apps[0].name, "CachedNew");
        assert!(w.is_none());
    }
}
