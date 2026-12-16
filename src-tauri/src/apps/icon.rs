//! 本机已安装应用的图标：从商店包 / exe / `.app` / `.desktop` 取系统显示的图标，转成 PNG/SVG data URI。
//! 列表里的 `icon` 只是占位，拿不到本机图标时才用它。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::detect::LaunchTarget;

/// 取图尺寸（px）。卡片显示 48px，按 2 倍屏取。
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) const ICON_PX: i32 = 96;

/// Shell 解析名：商店应用走 AppsFolder，exe / bundle 用路径本身。
pub fn parsing_name(target: &LaunchTarget) -> String {
    match target {
        LaunchTarget::Aumid(aumid) => format!("shell:AppsFolder\\{aumid}"),
        LaunchTarget::Exe(path) | LaunchTarget::AppBundle(path) => {
            path.to_string_lossy().into_owned()
        }
        LaunchTarget::Desktop { id, icon, .. } => {
            format!("desktop:{id}:{}", icon.as_deref().unwrap_or(""))
        }
    }
}

/// 本机图标的 data URI；取不到为 None。按解析名缓存（含失败），每次列表刷新不重复取图。
pub fn local_icon(target: &LaunchTarget) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let key = parsing_name(target);
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return hit.clone();
    }
    let icon = extract_data_uri(target, &key);
    if icon.is_none() {
        eprintln!("apps: no local icon for {key}");
    }
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, icon.clone());
    icon
}

#[cfg(windows)]
fn extract_data_uri(_target: &LaunchTarget, key: &str) -> Option<String> {
    super::platform::windows::extract_icon_data_uri(key, ICON_PX)
}

#[cfg(target_os = "macos")]
fn extract_data_uri(target: &LaunchTarget, _key: &str) -> Option<String> {
    super::platform::macos::extract_icon_data_uri(target)
}

#[cfg(target_os = "linux")]
fn extract_data_uri(target: &LaunchTarget, _key: &str) -> Option<String> {
    super::platform::linux::extract_icon_data_uri(target)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn extract_data_uri(_target: &LaunchTarget, _key: &str) -> Option<String> {
    None
}

#[cfg(any(target_os = "linux", test))]
fn resize_rgba_bilinear(src: &[u8], src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> Vec<u8> {
    let mut dst = vec![0u8; (dst_w * dst_h * 4) as usize];
    for y in 0..dst_h {
        let fy = if dst_h > 1 {
            (y as f32) * ((src_h - 1) as f32) / ((dst_h - 1) as f32)
        } else {
            0.0
        };
        let y0 = (fy.floor() as u32).min(src_h - 1);
        let y1 = (y0 + 1).min(src_h - 1);
        let wy = fy - y0 as f32;
        for x in 0..dst_w {
            let fx = if dst_w > 1 {
                (x as f32) * ((src_w - 1) as f32) / ((dst_w - 1) as f32)
            } else {
                0.0
            };
            let x0 = (fx.floor() as u32).min(src_w - 1);
            let x1 = (x0 + 1).min(src_w - 1);
            let wx = fx - x0 as f32;

            let idx = |px: u32, py: u32| ((py * src_w + px) * 4) as usize;
            let c00 = idx(x0, y0);
            let c10 = idx(x1, y0);
            let c01 = idx(x0, y1);
            let c11 = idx(x1, y1);
            let out_idx = ((y * dst_w + x) * 4) as usize;
            for ch in 0..4 {
                let top = src[c00 + ch] as f32 * (1.0 - wx) + src[c10 + ch] as f32 * wx;
                let bot = src[c01 + ch] as f32 * (1.0 - wx) + src[c11 + ch] as f32 * wx;
                let val = top * (1.0 - wy) + bot * wy;
                dst[out_idx + ch] = val.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    dst
}

/// 将 PNG 图标归一化到 <= 96x96（对齐 Windows/macOS 基准），避免大尺寸高清图标被直接丢弃。
#[cfg(any(target_os = "linux", test))]
pub(crate) fn normalize_png_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let (w, h) = (info.width, info.height);
    if w == 0 || h == 0 || w > 4096 || h > 4096 {
        return None;
    }
    let max_dim = ICON_PX as u32;
    if w <= max_dim && h <= max_dim && bytes.len() <= 256 * 1024 {
        return Some(bytes.to_vec());
    }
    let buf_size = reader.output_buffer_size()?;
    let mut raw = vec![0u8; buf_size];
    let frame = reader.next_frame(&mut raw).ok()?;
    let pixels = &raw[..frame.buffer_size()];
    let rgba: Vec<u8> = match frame.color_type {
        png::ColorType::Rgba => pixels.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for p in pixels.chunks_exact(3) {
                out.extend_from_slice(&[p[0], p[1], p[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for p in pixels.chunks_exact(2) {
                out.extend_from_slice(&[p[0], p[0], p[0], p[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for &g in pixels {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        _ => return None,
    };
    let (dst_w, dst_h) = if w >= h {
        let dw = max_dim.min(w);
        let dh = ((h as f32 * dw as f32 / w as f32).round() as u32).max(1);
        (dw, dh)
    } else {
        let dh = max_dim.min(h);
        let dw = ((w as f32 * dh as f32 / h as f32).round() as u32).max(1);
        (dw, dh)
    };
    let scaled = resize_rgba_bilinear(&rgba, w, h, dst_w, dst_h);
    encode_png(dst_w, dst_h, &scaled)
}

#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut w = enc.write_header().ok()?;
    w.write_image_data(rgba).ok()?;
    w.finish().ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::platform::windows::to_rgba;
    use std::path::PathBuf;

    #[test]
    fn parsing_names() {
        assert_eq!(
            parsing_name(&LaunchTarget::Aumid("F_x!App".into())),
            "shell:AppsFolder\\F_x!App"
        );
        assert_eq!(
            parsing_name(&LaunchTarget::Exe(PathBuf::from("C:\\a\\b.exe"))),
            "C:\\a\\b.exe"
        );
    }

    #[test]
    fn rgba_from_premultiplied_bgra() {
        let out = to_rgba(vec![0, 0, 128, 128, 255, 0, 0, 255]);
        assert_eq!(out, vec![255, 0, 0, 128, 0, 0, 255, 255]);
    }

    #[test]
    fn rgba_from_straight_bgra_is_kept() {
        assert_eq!(to_rgba(vec![10, 20, 200, 100]), vec![200, 20, 10, 100]);
    }

    #[test]
    fn rgba_without_alpha_becomes_opaque() {
        assert_eq!(
            to_rgba(vec![1, 2, 3, 0, 4, 5, 6, 0]),
            vec![3, 2, 1, 255, 6, 5, 4, 255]
        );
    }

    #[test]
    fn encodes_png() {
        let png = encode_png(1, 1, &[1, 2, 3, 4]).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    #[ignore]
    fn icons_real_machine() {
        use base64::Engine;
        let dir = std::env::temp_dir().join("routa-app-icons");
        std::fs::create_dir_all(&dir).unwrap();
        for app in crate::apps::bundled().apps {
            let icon = crate::apps::detect::detect(&app).and_then(|t| local_icon(&t));
            println!("{}: {}", app.id, icon.as_ref().map_or(0, |s| s.len()));
            if let Some(b64) = icon
                .as_deref()
                .and_then(|s| s.strip_prefix("data:image/png;base64,"))
            {
                let png = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .unwrap();
                std::fs::write(dir.join(format!("{}.png", app.id)), png).unwrap();
            }
        }
    }

    #[test]
    fn normalizes_large_png_down_to_icon_px_preserving_aspect() {
        let big_rgba = vec![200u8; 200 * 100 * 4];
        let big_png = encode_png(200, 100, &big_rgba).unwrap();
        let norm = normalize_png_bytes(&big_png).unwrap();
        let dec = png::Decoder::new(std::io::Cursor::new(&norm));
        let reader = dec.read_info().unwrap();
        assert_eq!(reader.info().width, 96);
        assert_eq!(reader.info().height, 48);

        let small_rgba = vec![100u8; 32 * 32 * 4];
        let small_png = encode_png(32, 32, &small_rgba).unwrap();
        assert_eq!(normalize_png_bytes(&small_png).unwrap(), small_png);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn extracts_icon_for_linux_exe_from_adjacent_and_prefix_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let bin_dir = dir.path().join("bin");
        let icon_dir = dir.path().join("share/icons/hicolor/64x64/apps");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(&icon_dir).unwrap();
        let exe = bin_dir.join("my-custom-tool");
        std::fs::write(&exe, b"\x7fELF\x02\x01\x01\x00").unwrap();
        let sample_png = encode_png(2, 2, &[255; 16]).unwrap();
        std::fs::write(icon_dir.join("my-custom-tool.png"), &sample_png).unwrap();

        let uri = crate::apps::platform::linux::probe_adjacent_icons(&exe)
            .expect("should find icon under prefix share/icons");
        assert!(uri.starts_with("data:image/png;base64,"));
    }

    #[cfg(windows)]
    #[test]
    fn extracts_icon_of_a_system_exe() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let uri = local_icon(&LaunchTarget::Exe(PathBuf::from(format!(
            "{windir}\\explorer.exe"
        ))))
        .unwrap();
        assert!(uri.starts_with("data:image/png;base64,"));
    }
}
