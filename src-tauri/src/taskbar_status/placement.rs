//! Uses only the space immediately before the notification area. When that gap
//! is full, hide the status instead of moving it elsewhere on the taskbar.

use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::*;
use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowExW, GetWindowRect};

const POLL: Duration = Duration::from_millis(500);
const MAX_AGE: Duration = Duration::from_secs(2);

/// The fixed slot immediately before the tray, with clearance from app buttons.
/// Never search for another gap on the left.
fn right_x(notify_left: i32, width: i32, gap: i32, occupied: &[(i32, i32)]) -> Option<i32> {
    let x = notify_left - gap - width;
    if width <= 0 || x < gap {
        return None;
    }
    occupied
        .iter()
        .filter(|(l, r)| l < r)
        .all(|(l, r)| x + width <= l.saturating_sub(gap) || x >= r.saturating_add(gap))
        .then_some(x)
}

struct Measured {
    tray: isize,
    bounds: (i32, i32, i32, i32),
    notify_left: Option<i32>,
    occupied: Vec<(i32, i32)>,
    at: Instant,
}

pub(super) struct PlacementProbe {
    latest: Arc<Mutex<Option<Measured>>>,
    // Dropping the sender wakes and ends the worker, without waiting on a UIA provider.
    _stop: mpsc::Sender<()>,
}

impl PlacementProbe {
    pub fn spawn() -> Self {
        let latest = Arc::new(Mutex::new(None));
        let output = latest.clone();
        let (stop, stopped) = mpsc::channel();
        // UIA must never run on the window thread attached to Explorer's input
        // queue. Keep COM objects on this dedicated, windowless MTA thread.
        let _ = std::thread::Builder::new()
            .name("taskbar-placement".into())
            .spawn(move || unsafe {
                if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                    return;
                }
                {
                    if let Ok(automation) = CoCreateInstance::<_, IUIAutomation>(
                        &CUIAutomation,
                        None,
                        CLSCTX_INPROC_SERVER,
                    ) {
                        loop {
                            let measured = measure(&automation).ok();
                            *output.lock().unwrap() = measured;
                            if stopped.recv_timeout(POLL) != Err(mpsc::RecvTimeoutError::Timeout) {
                                break;
                            }
                        }
                    }
                }
                CoUninitialize();
            });
        Self {
            latest,
            _stop: stop,
        }
    }

    pub fn x(&self, tray: isize, bounds: &RECT, width: i32, gap: i32) -> Option<i32> {
        let latest = self.latest.lock().unwrap();
        let m = latest.as_ref()?;
        if m.tray != tray
            || m.bounds != (bounds.left, bounds.top, bounds.right, bounds.bottom)
            || m.at.elapsed() > MAX_AGE
        {
            return None;
        }
        right_x(m.notify_left?, width, gap, &m.occupied)
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn window_rect(window: windows_sys::Win32::Foundation::HWND) -> windows::core::Result<RECT> {
    let mut rect = RECT::default();
    if window.is_null() || unsafe { GetWindowRect(window, &mut rect) } == 0 {
        return Err(windows::core::Error::from_thread());
    }
    Ok(rect)
}

unsafe fn measure(automation: &IUIAutomation) -> windows::core::Result<Measured> {
    unsafe {
        let at = Instant::now();
        let tray = FindWindowExW(
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            wide("Shell_TrayWnd").as_ptr(),
            std::ptr::null(),
        );
        let bounds = window_rect(tray)?;
        let notify = FindWindowExW(
            tray,
            std::ptr::null_mut(),
            wide("TrayNotifyWnd").as_ptr(),
            std::ptr::null(),
        );
        let notify_left = Some(window_rect(notify)?.left - bounds.left);
        let root = automation.ElementFromHandle(HWND(tray))?;
        let cache = automation.CreateCacheRequest()?;
        for property in [
            UIA_ControlTypePropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_IsOffscreenPropertyId,
        ] {
            cache.AddProperty(property)?;
        }
        let elements = root.FindAllBuildCache(
            TreeScope_Descendants,
            &automation.CreateTrueCondition()?,
            &cache,
        )?;
        let mut occupied = Vec::new();
        for index in 0..elements.Length()? {
            let element = elements.GetElement(index)?;
            let kind = element.CachedControlType()?;
            if ![
                UIA_ButtonControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_SplitButtonControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_ComboBoxControlTypeId,
                UIA_EditControlTypeId,
                UIA_ListItemControlTypeId,
            ]
            .contains(&kind)
            {
                continue;
            }
            if element.CachedIsOffscreen()?.as_bool() {
                continue;
            }
            let r = element.CachedBoundingRectangle()?;
            if r.right > r.left && r.bottom > bounds.top && r.top < bounds.bottom {
                occupied.push((r.left - bounds.left, r.right - bounds.left));
            }
        }
        // A provider returning no buttons is incomplete, not an empty taskbar.
        if occupied.is_empty() {
            return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
                0x80004005u32 as i32,
            )));
        }
        Ok(Measured {
            tray: tray as isize,
            bounds: (bounds.left, bounds.top, bounds.right, bounds.bottom),
            notify_left,
            occupied,
            at,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_in_the_right_gap_before_the_tray() {
        assert_eq!(
            right_x(1500, 100, 4, &[(600, 1000), (1500, 1920)]),
            Some(1396)
        );
    }

    #[test]
    fn hides_when_the_right_gap_is_too_small_even_if_the_left_side_is_empty() {
        assert_eq!(right_x(1500, 100, 4, &[(600, 1450), (1500, 1920)]), None);
    }

    #[test]
    fn never_falls_back_to_other_gaps_between_buttons() {
        assert_eq!(
            right_x(
                1500,
                82,
                4,
                &[(100, 200), (600, 800), (1300, 1490), (1500, 1920)]
            ),
            None
        );
    }

    #[test]
    fn returns_to_the_same_right_slot_when_space_recovers() {
        assert_eq!(
            right_x(1500, 100, 4, &[(600, 1000), (1500, 1920)]),
            Some(1396)
        );
        assert_eq!(right_x(1500, 100, 4, &[(600, 1450), (1500, 1920)]), None);
        assert_eq!(
            right_x(1500, 100, 4, &[(600, 1000), (1500, 1920)]),
            Some(1396)
        );
    }

    #[test]
    fn respects_both_margins_at_the_exact_fit_boundary() {
        assert_eq!(
            right_x(1500, 100, 4, &[(600, 1392), (1500, 1920), (50, 50)]),
            Some(1396)
        );
        assert_eq!(right_x(1500, 100, 4, &[(600, 1393), (1500, 1920)]), None);
    }

    #[test]
    fn hides_until_geometry_is_known_and_after_explorer_or_dpi_changes() {
        let (stop, _) = mpsc::channel();
        let probe = PlacementProbe {
            latest: Arc::new(Mutex::new(None)),
            _stop: stop,
        };
        let bounds = RECT {
            left: -1920,
            top: 1000,
            right: 0,
            bottom: 1048,
        };
        assert_eq!(probe.x(7, &bounds, 100, 4), None);
        *probe.latest.lock().unwrap() = Some(Measured {
            tray: 7,
            bounds: (-1920, 1000, 0, 1048),
            notify_left: Some(1500),
            occupied: vec![(500, 1000), (1500, 1920)],
            at: Instant::now(),
        });
        assert_eq!(probe.x(7, &bounds, 100, 4), Some(1396));
        assert_eq!(probe.x(8, &bounds, 100, 4), None);
        assert_eq!(
            probe.x(
                7,
                &RECT {
                    right: 100,
                    ..bounds
                },
                100,
                4
            ),
            None
        );
        probe.latest.lock().unwrap().as_mut().unwrap().at =
            Instant::now() - MAX_AGE - Duration::from_secs(1);
        assert_eq!(probe.x(7, &bounds, 100, 4), None);
    }

    #[test]
    #[ignore = "read-only live Explorer geometry diagnostic"]
    fn live_taskbar_geometry() {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
            {
                let automation: IUIAutomation =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).unwrap();
                let m = measure(&automation).unwrap();
                let x = m
                    .notify_left
                    .and_then(|left| right_x(left, 82, 4, &m.occupied));
                println!(
                    "taskbar={:?}, notify_left={:?}, occupied={:?}, status_x={x:?}",
                    m.bounds, m.notify_left, m.occupied
                );
                assert!(
                    m.notify_left.is_some(),
                    "Notification area boundary was not detected"
                );
                if let Some(x) = x {
                    assert!(m
                        .occupied
                        .iter()
                        .all(|(l, r)| x + 82 <= l - 4 || x >= r + 4));
                }
            }
            CoUninitialize();
        }
    }
}
