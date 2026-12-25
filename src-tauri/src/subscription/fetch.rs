//! Subscription fetching (direct, with optional fallback through an exit) and the
//! helpers that decide how results are recorded and which loopback ports to use.

use std::collections::HashMap;
use std::fmt;
use std::net::TcpListener;
use std::time::Duration;

use base64::Engine as _;
use percent_encoding::percent_decode_str;

use crate::error::{BackendError, ErrorCode};
use crate::model::{ExitId, FetchResult, Model, Subscription, SubscriptionUsage};
use crate::subscription::parse::{parse_subscription, ParseError, Parsed};

#[derive(Debug, Clone, PartialEq)]
pub enum FetchError {
    Http(String),
    TooLarge,
    Parse(ParseError),
    /// The fetched nodes were rejected by `mihomo -t`.
    CoreRejected(String),
    BothFailed {
        direct: Box<FetchError>,
        proxy: Box<FetchError>,
    },
}

impl FetchError {
    pub fn into_backend_error(self) -> BackendError {
        match self {
            FetchError::Http(msg) => BackendError::detail(ErrorCode::SubscriptionHttpFailed, msg),
            FetchError::TooLarge => ErrorCode::SubscriptionTooLarge.into(),
            FetchError::Parse(ParseError::NoNodes) => ErrorCode::SubscriptionEmptyNodes.into(),
            FetchError::Parse(ParseError::Unrecognized) => {
                ErrorCode::SubscriptionUnrecognizedContent.into()
            }
            FetchError::CoreRejected(msg) => {
                BackendError::detail(ErrorCode::SubscriptionCoreRejected, msg)
            }
            FetchError::BothFailed { direct, proxy } => BackendError {
                code: ErrorCode::SubscriptionDirectAndProxyFailed,
                causes: vec![direct.into_backend_error(), proxy.into_backend_error()],
                ..BackendError::new(ErrorCode::SubscriptionDirectAndProxyFailed)
            },
        }
    }
}

impl fmt::Display for FetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FetchError::Http(msg) => write!(f, "{msg}"),
            FetchError::TooLarge => write!(f, "subscription body exceeds 10 MiB"),
            FetchError::Parse(ParseError::NoNodes) => {
                write!(f, "no usable nodes in subscription")
            }
            FetchError::Parse(ParseError::Unrecognized) => {
                write!(f, "unrecognized subscription content")
            }
            FetchError::CoreRejected(msg) => write!(f, "subscription rejected by mihomo: {msg}"),
            FetchError::BothFailed { direct, proxy } => {
                write!(f, "direct failed: {direct}; via exit failed: {proxy}")
            }
        }
    }
}

impl std::error::Error for FetchError {}

const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;

fn build_client(via_proxy: Option<u16>) -> Result<reqwest::Client, FetchError> {
    // `no_proxy()` first: neither path may silently pick up env/system proxies.
    let mut builder = reqwest::Client::builder()
        .user_agent("clash.meta")
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .no_proxy();
    if let Some(port) = via_proxy {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .map_err(|e| FetchError::Http(format!("invalid proxy configuration: {}", e.without_url())))?;
        builder = builder.proxy(proxy);
    }
    builder
        .build()
        .map_err(|e| FetchError::Http(format!("failed to create HTTP client: {}", e.without_url())))
}

/// GET the raw subscription body, directly or through `127.0.0.1:<port>`.
pub async fn fetch_body(url: &str, via_proxy: Option<u16>) -> Result<String, FetchError> {
    fetch_response(url, via_proxy).await.map(|r| r.body)
}

/// Missing or malformed fields remain unknown; zero is a valid counter.
pub fn parse_usage(header: &str) -> Option<SubscriptionUsage> {
    let mut usage = SubscriptionUsage::default();
    for field in header.split(';') {
        let Some((key, value)) = field.trim().split_once('=') else { continue };
        match key.trim().to_ascii_lowercase().as_str() {
            "upload" => usage.upload = value.trim().parse().ok(),
            "download" => usage.download = value.trim().parse().ok(),
            "total" => usage.total = value.trim().parse::<u64>().ok().filter(|v| *v > 0),
            "expire" => usage.expire = value.trim().parse::<i64>().ok().filter(|v| *v > 0),
            _ => {}
        }
    }
    (usage != SubscriptionUsage::default()).then_some(usage)
}

fn sanitize_remote_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '\r' | '\n' | '\t' => ' ',
            '/' => '-',
            _ => c,
        })
        .filter(|c| !c.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("__")
        || trimmed == crate::model::resolve::MANUAL_PREFIX
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn strip_config_extension(name: &str) -> &str {
    let bytes = name.as_bytes();
    for ext in [".yaml", ".yml"] {
        let eb = ext.as_bytes();
        if bytes.len() > eb.len() && bytes[bytes.len() - eb.len()..].eq_ignore_ascii_case(eb) {
            return &name[..bytes.len() - eb.len()];
        }
    }
    name
}

fn unquote_header_value(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        let inner = &s[1..s.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        s.to_string()
    }
}

fn decode_base64_utf8(encoded: &str) -> Option<String> {
    let compact: String = encoded.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&compact)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&compact))
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(&compact))
        .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&compact))
        .ok()?;
    String::from_utf8(bytes).ok()
}

/// Parses the `profile-title` response header (`base64:...` or plain UTF-8).
pub fn parse_profile_title(header: &str) -> Option<String> {
    let trimmed = header.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded = if trimmed
        .as_bytes()
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case(b"base64:"))
    {
        decode_base64_utf8(&trimmed[7..])?
    } else {
        trimmed.to_string()
    };
    sanitize_remote_name(&decoded)
}

/// Parses `Content-Disposition` (`filename*` preferred over `filename`, RFC 6266 / RFC 5987).
pub fn parse_content_disposition(header: &str) -> Option<String> {
    let mut ext_name: Option<String> = None;
    let mut plain_name: Option<String> = None;

    for part in header.split(';') {
        let Some((raw_key, raw_val)) = part.trim().split_once('=') else {
            continue;
        };
        let key = raw_key.trim().to_ascii_lowercase();
        let val = unquote_header_value(raw_val);
        if val.is_empty() {
            continue;
        }
        if key == "filename*" {
            let encoded = match val.splitn(3, '\'').nth(2) {
                Some(rest) => rest,
                None => val.as_str(),
            };
            if let Ok(decoded) = percent_decode_str(encoded).decode_utf8() {
                ext_name = Some(decoded.into_owned());
            }
        } else if key == "filename" && plain_name.is_none() {
            // Some servers put RFC 5987 `UTF-8''...` inside `filename=`.
            let candidate = if val
                .as_bytes()
                .get(..7)
                .is_some_and(|p| p.eq_ignore_ascii_case(b"utf-8''"))
            {
                &val[7..]
            } else {
                val.as_str()
            };
            let decoded = percent_decode_str(candidate)
                .decode_utf8()
                .map(|s| s.into_owned())
                .unwrap_or_else(|_| candidate.to_string());
            plain_name = Some(decoded);
        }
    }

    let chosen = ext_name.or(plain_name)?;
    sanitize_remote_name(strip_config_extension(chosen.trim()))
}

fn parse_remote_name(headers: &reqwest::header::HeaderMap) -> Option<String> {
    let header_utf8 = |name: &str| {
        headers
            .get(name)
            .and_then(|h| std::str::from_utf8(h.as_bytes()).ok())
    };
    header_utf8("profile-title")
        .and_then(parse_profile_title)
        .or_else(|| header_utf8("content-disposition").and_then(parse_content_disposition))
}

struct FetchedResponse {
    body: String,
    usage: Option<SubscriptionUsage>,
    remote_name: Option<String>,
}

async fn fetch_response(url: &str, via_proxy: Option<u16>) -> Result<FetchedResponse, FetchError> {
    let client = build_client(via_proxy)?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| FetchError::Http(format!("request failed: {}", e.without_url())))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(FetchError::Http(format!("HTTP {}", status.as_u16())));
    }
    let usage = resp.headers().get("subscription-userinfo").and_then(|h| h.to_str().ok()).and_then(parse_usage);
    let remote_name = parse_remote_name(resp.headers());
    let mut resp = resp;
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| FetchError::Http(format!("failed to read response body: {}", e.without_url())))?
    {
        if buf.len() + chunk.len() > MAX_BODY_BYTES {
            return Err(FetchError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(FetchedResponse {
        body: String::from_utf8_lossy(&buf).into_owned(),
        usage,
        remote_name,
    })
}

pub struct Downloaded {
    pub parsed: Parsed,
    pub usage: Option<SubscriptionUsage>,
    pub remote_name: Option<String>,
    pub via_proxy: bool,
}

async fn fetch_nodes(url: &str, via_proxy: Option<u16>) -> Result<Downloaded, FetchError> {
    let resp = fetch_response(url, via_proxy).await?;
    Ok(Downloaded {
        parsed: parse_subscription(&resp.body).map_err(FetchError::Parse)?,
        usage: resp.usage,
        remote_name: resp.remote_name,
        via_proxy: via_proxy.is_some(),
    })
}

/// Try a direct fetch; if it fails and a fallback port is given, retry through it.
pub async fn update_subscription(
    sub: &Subscription,
    fallback_port: Option<u16>,
) -> Result<Parsed, FetchError> {
    download_subscription(sub, fallback_port).await.map(|d| d.parsed)
}

pub async fn download_subscription(sub: &Subscription, fallback_port: Option<u16>) -> Result<Downloaded, FetchError> {
    let direct_err = match fetch_nodes(&sub.url, None).await {
        Ok(nodes) => return Ok(nodes),
        Err(e) => e,
    };
    let Some(port) = fallback_port else {
        return Err(direct_err);
    };
    match fetch_nodes(&sub.url, Some(port)).await {
        Ok(nodes) => Ok(nodes),
        Err(proxy_err) => Err(FetchError::BothFailed {
            direct: Box::new(direct_err),
            proxy: Box::new(proxy_err),
        }),
    }
}

/// Store a fetch outcome on the subscription. Failures keep the old nodes; both outcomes
/// stamp `last_updated` so a failing subscription is not retried immediately.
pub fn record_result(sub: &mut Subscription, result: Result<Parsed, FetchError>, now: i64) {
    match result {
        Ok(Parsed { nodes, skipped_tailscale }) => {
            sub.last_result = Some(FetchResult::Ok { node_count: nodes.len() as u32, skipped_tailscale });
            sub.nodes = nodes;
        }
        Err(e) => {
            sub.last_result = Some(FetchResult::Failed {
                reason: e.into_backend_error(),
            });
        }
    }
    sub.last_updated = Some(now);
}

/// Stable loopback port assignments for the internal fetch listeners.
#[derive(Debug, Default)]
pub struct PortAllocator {
    assigned: HashMap<ExitId, u16>,
}

impl PortAllocator {
    pub fn new() -> Self {
        Self::default()
    }
}

fn free_local_port() -> Option<u16> {
    let sock = TcpListener::bind("127.0.0.1:0").ok()?;
    sock.local_addr().ok().map(|a| a.port())
}

/// One loopback port per distinct `fallback_exit` (model order). Existing assignments are
/// kept; exits no longer referenced are released.
pub fn fetch_listener_ports(model: &Model, alloc: &mut PortAllocator) -> Vec<(ExitId, u16)> {
    let mut exits: Vec<ExitId> = Vec::new();
    for sub in &model.subscriptions {
        if let Some(id) = &sub.fallback_exit {
            if !exits.contains(id) {
                exits.push(id.clone());
            }
        }
    }
    alloc.assigned.retain(|id, _| exits.contains(id));
    let mut out = Vec::new();
    for id in exits {
        let port = match alloc.assigned.get(&id) {
            Some(p) => *p,
            None => {
                // Never hand out a port already assigned to another exit.
                let found = (0..16)
                    .filter_map(|_| free_local_port())
                    .find(|p| !alloc.assigned.values().any(|v| v == p));
                let Some(p) = found else { continue };
                alloc.assigned.insert(id.clone(), p);
                p
            }
        };
        out.push((id, port));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_header_preserves_unknown_values_and_rejects_invalid_limits() {
        let usage = parse_usage("upload=0; download=1024; total=2048; expire=2000000000").unwrap();
        assert_eq!(usage.upload, Some(0)); assert_eq!(usage.download, Some(1024));
        assert_eq!(usage.total, Some(2048)); assert_eq!(usage.expire, Some(2000000000));
        assert_eq!(parse_usage("total=-1; download=invalid; expire=0"), None);
        let partial = parse_usage("download=123; other=42").unwrap();
        assert_eq!(partial.upload,None); assert_eq!(partial.total,None);
    }
    use crate::model::SubscriptionId;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const YAML2: &str = "proxies:\n  - {name: a, type: ss, server: 1.1.1.1, port: 1, cipher: aes-128-gcm, password: x}\n  - {name: b, type: ss, server: 2.2.2.2, port: 2, cipher: aes-128-gcm, password: x}\n";
    const YAML1: &str = "proxies:\n  - {name: c, type: ss, server: 3.3.3.3, port: 3, cipher: aes-128-gcm, password: x}\n";

    fn sub(url: &str) -> Subscription {
        Subscription {
            info: None,
            fallback_listener: None,
            id: SubscriptionId::new(),
            name: "s".into(),
            url: url.into(),
            update_interval_mins: Some(60),
            fallback_exit: None,
            last_updated: None,
            last_result: None,
            nodes: vec![],
        }
    }

    async fn serve(body: &str, status: u16) -> MockServer {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(status).set_body_string(body))
            .mount(&s)
            .await;
        s
    }

    fn port_of(s: &MockServer) -> u16 {
        s.address().port()
    }

    #[tokio::test]
    async fn success_replaces_nodes() {
        let s = serve(YAML2, 200).await;
        let mut sb = sub(&format!("{}/sub", s.uri()));
        sb.nodes = parse_subscription(YAML1).unwrap().nodes;
        let r = update_subscription(&sb, None).await;
        record_result(&mut sb, r, 1000);
        assert_eq!(sb.nodes.len(), 2);
        assert_eq!(sb.last_result, Some(FetchResult::Ok { node_count: 2, skipped_tailscale: 0 }));
        assert_eq!(sb.last_updated, Some(1000));
    }

    #[test]
    fn record_result_carries_skipped_tailscale() {
        let mut sb = sub("http://x/sub");
        let p = parse_subscription("proxies:
  - {name: a, type: ss, server: a.com, port: 1}
  - {name: t, type: tailscale, server: x}
").unwrap();
        record_result(&mut sb, Ok(p), 5);
        assert_eq!(sb.last_result, Some(FetchResult::Ok { node_count: 1, skipped_tailscale: 1 }));
    }

    #[tokio::test]
    async fn failure_keeps_old_nodes() {
        let s = serve("<html><body>expired</body></html>", 200).await;
        let mut sb = sub(&format!("{}/sub", s.uri()));
        sb.nodes = parse_subscription(YAML2).unwrap().nodes;
        let before = sb.nodes.clone();
        let r = update_subscription(&sb, None).await;
        assert!(matches!(r, Err(FetchError::Parse(_))));
        record_result(&mut sb, r, 2000);
        assert_eq!(sb.nodes, before);
        assert!(matches!(sb.last_result, Some(FetchResult::Failed { .. })));
        assert_eq!(sb.last_updated, Some(2000));
    }


    #[tokio::test]
    async fn error_text_does_not_contain_url() {
        let s = serve("nope", 500).await;
        let e = fetch_body(&format!("{}/sub?token=SECRET123", s.uri()), None).await.unwrap_err();
        assert!(!e.to_string().contains("SECRET123"), "{e}");
        let dead = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let url = format!("http://127.0.0.1:{dead}/sub?token=SECRET123");
        let e = fetch_body(&url, None).await.unwrap_err();
        assert!(!e.to_string().contains("SECRET123"), "{e}");
        let sb = sub(&url);
        let e = update_subscription(&sb, Some(dead)).await.unwrap_err();
        assert!(!e.to_string().contains("SECRET123"), "{e}");
    }

    #[tokio::test]
    async fn oversized_body_rejected() {
        let big = "a".repeat(MAX_BODY_BYTES + 1);
        let s = serve(&big, 200).await;
        let r = fetch_body(&format!("{}/sub", s.uri()), None).await;
        assert_eq!(r, Err(FetchError::TooLarge));
    }
    #[tokio::test]
    async fn http_error_status_is_failure() {
        let s = serve("nope", 503).await;
        let r = fetch_body(&format!("{}/sub", s.uri()), None).await;
        assert_eq!(r, Err(FetchError::Http("HTTP 503".into())));
    }

    #[tokio::test]
    async fn sends_clash_meta_user_agent() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/sub"))
            .and(header("user-agent", "clash.meta"))
            .respond_with(ResponseTemplate::new(200).set_body_string(YAML1))
            .expect(1)
            .mount(&s)
            .await;
        fetch_body(&format!("{}/sub", s.uri()), None).await.unwrap();
    }

    #[tokio::test]
    async fn falls_back_to_proxy_when_direct_fails() {
        let direct = serve("blocked", 403).await;
        let proxy = serve(YAML2, 200).await;
        let sb = sub(&format!("{}/sub", direct.uri()));
        let nodes = update_subscription(&sb, Some(port_of(&proxy))).await.unwrap().nodes;
        assert_eq!(nodes.len(), 2);
        assert_eq!(proxy.received_requests().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn no_fallback_when_not_configured() {
        let direct = serve("blocked", 403).await;
        let proxy = serve(YAML2, 200).await;
        let sb = sub(&format!("{}/sub", direct.uri()));
        let r = update_subscription(&sb, None).await;
        assert_eq!(r, Err(FetchError::Http("HTTP 403".into())));
        assert!(proxy.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn both_failing_reports_both_errors() {
        let direct = serve("blocked", 403).await;
        let proxy = serve("<html/>", 200).await;
        let sb = sub(&format!("{}/sub", direct.uri()));
        let Err(FetchError::BothFailed { direct, proxy }) =
            update_subscription(&sb, Some(port_of(&proxy))).await
        else {
            panic!("expected BothFailed error");
        };
        assert_eq!(*direct, FetchError::Http("HTTP 403".into()));
        assert_eq!(*proxy, FetchError::Parse(ParseError::Unrecognized));
    }

    fn model_with(exits: &[Option<&ExitId>]) -> Model {
        let subscriptions = exits
            .iter()
            .map(|e| {
                let mut s = sub("http://x/");
                s.fallback_exit = e.cloned();
                s
            })
            .collect();
        Model { subscriptions, ..Default::default() }
    }

    #[test]
    fn ports_stable_across_calls() {
        let (a, b) = (ExitId::new(), ExitId::new());
        let m = model_with(&[Some(&a), None, Some(&b), Some(&a)]);
        let mut alloc = PortAllocator::new();
        let first = fetch_listener_ports(&m, &mut alloc);
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].0, a);
        assert_eq!(first[1].0, b);
        assert_ne!(first[0].1, first[1].1);
        assert_eq!(fetch_listener_ports(&m, &mut alloc), first);
    }

    #[test]
    fn unreferenced_exit_released() {
        let (a, b) = (ExitId::new(), ExitId::new());
        let mut alloc = PortAllocator::new();
        let first = fetch_listener_ports(&model_with(&[Some(&a), Some(&b)]), &mut alloc);
        let second = fetch_listener_ports(&model_with(&[Some(&b)]), &mut alloc);
        assert_eq!(second, vec![first[1].clone()]);
        assert!(!alloc.assigned.contains_key(&a));
    }

    #[test]
    fn parses_content_disposition_names() {
        assert_eq!(
            parse_content_disposition(
                "attachment; filename*=UTF-8''RioLU.443%20%E7%B2%BE%E9%9D%88%E5%AD%B8%E9%99%A2"
            ),
            Some("RioLU.443 精靈學院".into())
        );
        assert_eq!(
            parse_content_disposition(
                "attachment; filename=\"fallback.yaml\"; filename*=utf-8''%E6%9C%BA%E5%9C%BA.yaml"
            ),
            Some("机场".into())
        );
        assert_eq!(
            parse_content_disposition("attachment; filename=\"My Airport.yml\""),
            Some("My Airport".into())
        );
        assert_eq!(
            parse_content_disposition("attachment; filename=\"%E4%B8%AD%E6%96%87%20%E8%AE%A2%E9%98%85.YAML\""),
            Some("中文 订阅".into())
        );
        assert_eq!(
            parse_content_disposition("attachment; filename=\"A/B Airport\""),
            Some("A-B Airport".into())
        );
        assert_eq!(
            parse_content_disposition("attachment; filename=\"__fetch\""),
            None
        );
        assert_eq!(
            parse_content_disposition("attachment; filename=\"手动\""),
            None
        );
    }

    #[test]
    fn parses_profile_title_and_prefers_it_over_content_disposition() {
        let encoded = base64::engine::general_purpose::STANDARD.encode("RioLU.443 精靈學院");
        let encoded_no_pad = base64::engine::general_purpose::STANDARD_NO_PAD.encode("RioLU.443 精靈學院");
        assert_eq!(
            parse_profile_title(&format!("base64:{encoded}")),
            Some("RioLU.443 精靈學院".into())
        );
        assert_eq!(
            parse_profile_title(&format!("BASE64:{encoded_no_pad}")),
            Some("RioLU.443 精靈學院".into())
        );
        assert_eq!(
            parse_profile_title("Plain Airport"),
            Some("Plain Airport".into())
        );

        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "content-disposition",
            reqwest::header::HeaderValue::from_static("attachment; filename=\"fallback.yaml\""),
        );
        headers.insert(
            "profile-title",
            reqwest::header::HeaderValue::from_str(&format!("base64:{encoded}")).unwrap(),
        );
        assert_eq!(
            parse_remote_name(&headers),
            Some("RioLU.443 精靈學院".into())
        );
    }

    #[tokio::test]
    async fn download_extracts_remote_name_from_response_headers() {
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header(
                        "content-disposition",
                        "attachment; filename*=UTF-8''RioLU.443%20%E7%B2%BE%E9%9D%88%E5%AD%B8%E9%99%A2",
                    )
                    .set_body_string(YAML1),
            )
            .mount(&s)
            .await;
        let sb = sub(&format!("{}/sub", s.uri()));
        let downloaded = download_subscription(&sb, None).await.unwrap();
        assert_eq!(downloaded.remote_name.as_deref(), Some("RioLU.443 精靈學院"));
    }
}
