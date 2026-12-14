use super::job::ProcessGuard;
#[cfg(windows)]
use crate::tcpkill::tcp_rows;
use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, client::conn::http1, Method, Request};
use hyper_util::rt::TokioIo;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use routa_procsvc_proto::{CoreRequest, Response, MAX_FRAME};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::net::TcpStream;

#[derive(Debug)]
pub(crate) enum ControllerError {
    HttpRejected(u16),
    Other(String),
}

impl ControllerError {
    pub(crate) fn into_response(self) -> Response {
        match self {
            Self::HttpRejected(status) => Response::CoreHttpRejected { status },
            Self::Other(msg) => Response::Error(msg),
        }
    }
}

impl From<String> for ControllerError {
    fn from(value: String) -> Self {
        Self::Other(value)
    }
}

impl From<&str> for ControllerError {
    fn from(value: &str) -> Self {
        Self::Other(value.to_string())
    }
}

#[derive(Clone)]
pub(crate) struct Endpoint {
    pub pid: u32,
    pub port: u16,
    pub secret: String,
    // 保持进程对象有效，防止握手期间 PID 被复用。
    pub _process: Arc<ProcessGuard>,
}
fn segment(s: &str) -> Result<String, String> {
    if s.is_empty()
        || s.len() > 2048
        || s.contains(char::is_control)
        || s.contains('\\')
        || s.split('/').any(|p| matches!(p, "." | ".."))
    {
        return Err("invalid controller object name".into());
    }
    Ok(utf8_percent_encode(s, NON_ALPHANUMERIC).to_string())
}
impl Endpoint {
    async fn request(
        &self,
        method: Method,
        path: String,
        body: Value,
        first_line: bool,
    ) -> Result<Value, ControllerError> {
        let io = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, self.port))
            .await
            .map_err(|_| "failed to connect to managed core")?;
        #[cfg(windows)]
        {
            let local = io.local_addr().map_err(|_| "failed to determine controller socket")?.port();
            let loopback = u32::from_ne_bytes([127, 0, 0, 1]);
            // 核对已建立连接的服务端四元组。仅检查监听端口不能避免重绑端口的竞态。
            if !tcp_rows()?.iter().any(|r| {
                r.dwOwningPid == self.pid
                    && r.dwLocalAddr == loopback
                    && r.dwRemoteAddr == loopback
                    && u16::from_be(r.dwLocalPort as u16) == self.port
                    && u16::from_be(r.dwRemotePort as u16) == local
                    && r.dwState == 5
            }) {
                return Err("controller connection does not belong to managed core".into());
            }
        }
        let (mut sender, conn) = http1::handshake(TokioIo::new(io))
            .await
            .map_err(|_| "controller HTTP handshake failed")?;
        let connection = tokio::spawn(conn);
        // 超时、取消或取得流的第一个样本时都关闭这条 HTTP 连接。
        struct Close(tokio::task::JoinHandle<Result<(), hyper::Error>>);
        impl Drop for Close {
            fn drop(&mut self) {
                self.0.abort();
            }
        }
        let _close = Close(connection);
        let payload = if body.is_null() {
            vec![]
        } else {
            serde_json::to_vec(&body).map_err(|_| "failed to encode controller request")?
        };
        let closing_one = method == Method::DELETE && path.starts_with("/connections/");
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("Host", format!("127.0.0.1:{}", self.port))
            .header("Authorization", format!("Bearer {}", self.secret))
            .header("Content-Type", "application/json")
            .body(Full::new(Bytes::from(payload)))
            .map_err(|_| "invalid controller request")?;
        let resp = sender
            .send_request(req)
            .await
            .map_err(|_| "core controller request failed")?;
        if closing_one && resp.status() == hyper::StatusCode::NOT_FOUND {
            return Ok(Value::Null);
        }
        if !resp.status().is_success() {
            return Err(ControllerError::HttpRejected(resp.status().as_u16()));
        }
        let mut stream = resp.into_body();
        let mut data = Vec::new();
        while let Some(frame) = stream.frame().await {
            let frame = frame.map_err(|_| "core response interrupted")?;
            if let Some(chunk) = frame.data_ref() {
                if data.len() + chunk.len() > MAX_FRAME - 1024 {
                    return Err("core response exceeded frame limit".into());
                }
                data.extend_from_slice(chunk);
                if first_line {
                    if let Some(end) = data.iter().position(|c| *c == b'\n') {
                        data.truncate(end);
                        break;
                    }
                }
            }
        }
        if data.is_empty() {
            Ok(Value::Null)
        } else {
            serde_json::from_slice(&data).map_err(|_| "malformed core response".into())
        }
    }
    pub async fn reload(&self, config: &str) -> Result<(), ControllerError> {
        self.request(
            Method::PUT,
            "/configs?force=true".into(),
            json!({"payload":config}),
            false,
        )
        .await
        .map(drop)
    }
    pub async fn call(&self, op: CoreRequest) -> Result<Value, ControllerError> {
        use CoreRequest::*;
        let (method, path, body) = match &op {
            Version => (Method::GET, "/version".into(), Value::Null),
            Connections => (Method::GET, "/connections".into(), Value::Null),
            Traffic => (Method::GET, "/traffic".into(), Value::Null),
            CloseAllConnections => (Method::DELETE, "/connections".into(), Value::Null),
            CloseConnection { id } => (
                Method::DELETE,
                format!("/connections/{}", segment(id)?),
                Value::Null,
            ),
            Selected { group } => (
                Method::GET,
                format!("/proxies/{}", segment(group)?),
                Value::Null,
            ),
            Select { group, member } => {
                segment(member)?;
                (
                    Method::PUT,
                    format!("/proxies/{}", segment(group)?),
                    json!({"name":member}),
                )
            }
            Delay {
                proxy,
                url,
                timeout_ms,
            } => {
                super::config::test_url(url)?;
                if !(1..=30000).contains(timeout_ms) {
                    return Err("delay probe timeout out of allowed range".into());
                }
                (
                    Method::GET,
                    format!(
                        "/proxies/{}/delay?url={}&timeout={timeout_ms}",
                        segment(proxy)?,
                        utf8_percent_encode(url, NON_ALPHANUMERIC)
                    ),
                    Value::Null,
                )
            }
            _ => return Err("invalid core controller operation".into()),
        };
        let result = self
            .request(method, path, body, matches!(op, Traffic))
            .await?;
        Ok(match op {
            Selected { .. } => result["now"].clone(),
            Version => result["version"].clone(),
            Delay { .. } => result["delay"].clone(),
            _ => result,
        })
    }
    pub async fn ready(&self) -> Result<(), ControllerError> {
        loop {
            if self.call(CoreRequest::Version).await.is_ok() {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }
}
