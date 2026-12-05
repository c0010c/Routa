use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
};
#[derive(Default)]
pub(super) struct Tail {
    cursor: u64,
    lines: VecDeque<String>,
}
impl Tail {
    pub fn after(&self, after: u64) -> Value {
        let first = self.cursor.saturating_sub(self.lines.len() as u64);
        let skip = if after > self.cursor {
            0
        } else {
            after.saturating_sub(first) as usize
        };
        json!({"cursor":self.cursor,"lines":self.lines.iter().skip(skip).collect::<Vec<_>>()})
    }
    fn push(&mut self, line: String) {
        self.cursor += 1;
        if self.lines.len() == 32 {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }
}
pub(super) fn capture(
    pipe: File,
    dir: PathBuf,
    secret: String,
    tail: Arc<Mutex<Tail>>,
) -> io::Result<thread::JoinHandle<()>> {
    let path = dir.join("mihomo.log");
    let mut log = OpenOptions::new().create(true).append(true).open(&path)?;
    thread::Builder::new()
        .name("mihomo-log".into())
        .spawn(move || {
            let mut bytes = log.metadata().map_or(0, |m| m.len());
            let mut rd = BufReader::new(pipe);
            let mut line = Vec::new();
            loop {
                let Ok(buf) = rd.fill_buf() else { break };
                let end = buf.iter().position(|c| *c == b'\n');
                let used = end.unwrap_or(buf.len());
                let eof = buf.is_empty();
                line.extend_from_slice(&buf[..used.min(2048 - line.len())]);
                rd.consume(used + usize::from(end.is_some()));
                if end.is_some() || (eof && !line.is_empty()) {
                    let text = String::from_utf8_lossy(&line)
                        .trim_end()
                        .replace(&secret, "[redacted]");
                    if bytes >= 5 * 1024 * 1024 {
                        drop(log);
                        let _ = fs::rename(&path, dir.join("mihomo.log.1"));
                        let Ok(file) = File::create(&path) else { break };
                        log = file;
                        bytes = 0;
                    }
                    if writeln!(log, "{text}").is_err() {
                        break;
                    }
                    bytes += text.len() as u64 + 1;
                    tail.lock().unwrap_or_else(|e| e.into_inner()).push(text);
                    line.clear();
                }
                if eof {
                    break;
                }
            }
        })
}
