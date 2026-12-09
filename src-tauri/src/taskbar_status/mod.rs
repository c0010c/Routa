//! Windows 11 taskbar status bar: traffic chart, rates, node and delay.

pub mod host;
pub mod paint;
mod placement;
pub mod view;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::core::process::CoreState;
use crate::desktop::Desktop;
use crate::runtime::Runtime;
use host::{Host, Snapshot};
use view::{candidates, capture_of, effective_rates, screen, History, Input, Screen};

const UPDATE_EVERY: Duration = Duration::from_secs(1);

pub struct TaskbarStatus {
    host: Arc<Host>,
    wake: Arc<tokio::sync::Notify>,
}

impl TaskbarStatus {
    pub fn shutdown(&self) {
        self.host.shutdown();
    }

    pub fn wake(&self) {
        self.wake.notify_one();
    }
}

fn snapshot(rt: &Runtime, desktop: &Desktop, history: &mut History) -> Snapshot {
    let (model, status) = (rt.model(), rt.status());
    let running = status.core == CoreState::Running;
    let no_rates = HashMap::new();
    let raw = status.traffic.as_ref().map_or(&no_rates, |t| &t.per_listener_rate);
    let tun = status.traffic.as_ref().map(|t| t.tun_rate.clone()).unwrap_or_default();
    let capture = capture_of(desktop.active_capture());
    let rates = effective_rates(raw, capture.as_ref(), &tun);
    history.record(running, &rates, &model, capture.as_ref());
    let input = Input { running, delays: &status.delays, rates: &rates, capture: capture.as_ref() };
    let views = candidates(&model, capture.as_ref())
        .iter()
        .filter_map(|id| match screen(&model, &input, history, Some(id)) {
            Screen::Listener(view) => Some(view),
            _ => None,
        })
        .collect();
    let prefs = desktop.taskbar_status();
    Snapshot { running, views, mode: prefs.mode, traffic: prefs.traffic }
}

/// `None` where the bar is unsupported (below Windows 11).
pub fn spawn(app: &AppHandle, rt: Arc<Runtime>, desktop: Arc<Desktop>) -> Option<TaskbarStatus> {
    let (close_app, close_desktop) = (app.clone(), desktop.clone());
    let host = Arc::new(Host::spawn(
        Box::new(move || {
            let (app, desktop) = (close_app.clone(), close_desktop.clone());
            tauri::async_runtime::spawn(async move {
                match desktop.disable_taskbar_status().await {
                    Ok(_) => {
                        let _ = app.emit("ui-preferences-changed", ());
                    }
                    Err(e) => eprintln!("taskbar status: {e}"),
                }
            });
        }),
    )?);
    let feed = host.clone();
    let wake = Arc::new(tokio::sync::Notify::new());
    let wake_loop = wake.clone();
    tauri::async_runtime::spawn(async move {
        let mut history = History::default();
        let mut tick = tokio::time::interval(UPDATE_EVERY);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                _ = wake_loop.notified() => {}
            }
            let enabled = desktop.taskbar_status().enabled;
            feed.set_visible(enabled);
            if enabled {
                feed.update(snapshot(&rt, &desktop, &mut history));
            } else {
                history = History::default();
            }
        }
    });
    Some(TaskbarStatus { host, wake })
}
