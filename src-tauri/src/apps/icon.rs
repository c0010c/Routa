//! 本机已安装应用的图标：从商店包 / exe 取系统显示的那个图标，转成 PNG data URI。
//! 列表里的 `icon` 只是占位，拿不到本机图标时才用它。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::detect::LaunchTarget;

/// 取图尺寸（px）。卡片显示 48px，按 2 倍屏取。
#[cfg(any(windows, target_os = "linux", test))]
const ICON_PX: i32 = 96;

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
    cache.lock().unwrap_or_else(|e| e.into_inner()).insert(key, icon.clone());
    icon
}

#[cfg(windows)]
fn extract_data_uri(_target: &LaunchTarget, key: &str) -> Option<String> {
    use base64::Engine;
    extract(key).map(|png| {
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    })
}

#[cfg(target_os = "macos")]
fn extract_via_nsworkspace(path: &std::path::Path) -> Option<String> {
    const JXA: &str = r#"ObjC.import("AppKit");
function run(argv) {
  var img = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  if (!img || img.isNil()) return "";
  img.setSize($.NSMakeSize(96, 96));
  var tiff = img.TIFFRepresentation;
  if (!tiff || tiff.isNil()) return "";
  var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
  if (!rep || rep.isNil()) return "";
  var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png || png.isNil()) return "";
  return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
}"#;
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", JXA, "--"])
        .arg(path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!b64.is_empty()).then(|| format!("data:image/png;base64,{b64}"))
}

#[cfg(target_os = "macos")]
fn extract_data_uri(target: &LaunchTarget, _key: &str) -> Option<String> {
    use base64::Engine;
    use std::path::PathBuf;

    let primary_path: &std::path::Path = match target {
        LaunchTarget::AppBundle(p) | LaunchTarget::Exe(p) => p.as_path(),
        _ => return None,
    };
    if let Some(uri) = extract_via_nsworkspace(primary_path) {
        return Some(uri);
    }

    let bundle: PathBuf = match target {
        LaunchTarget::AppBundle(p) => p.clone(),
        LaunchTarget::Exe(p) => p
            .ancestors()
            .find(|a| a.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")))?
            .to_path_buf(),
        _ => return None,
    };
    let plist = bundle.join("Contents/Info.plist");
    let out = std::process::Command::new("plutil")
        .args(["-extract", "CFBundleIconFile", "raw", "-o", "-"])
        .arg(&plist)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut icon_name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if icon_name.is_empty() {
        return None;
    }
    if !icon_name.contains('.') {
        icon_name.push_str(".icns");
    }
    let icns = bundle.join("Contents/Resources").join(&icon_name);
    if !icns.is_file() {
        return None;
    }
    let tmp = std::env::temp_dir().join(format!("routa-icon-{}.png", uuid::Uuid::new_v4()));
    let sips = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "-z", "96", "96"])
        .arg(&icns)
        .arg("--out")
        .arg(&tmp)
        .output()
        .ok()?;
    let bytes = if sips.status.success() {
        std::fs::read(&tmp).ok()
    } else {
        None
    };
    let _ = std::fs::remove_file(&tmp);
    bytes.map(|png| {
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    })
}

#[cfg(target_os = "linux")]
const MAX_SVG_BYTES: usize = 256 * 1024;

#[cfg(target_os = "linux")]
const MAX_RAW_PNG_BYTES: usize = 256 * 1024;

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
fn normalize_png_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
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

#[cfg(target_os = "linux")]
fn encode_icon_file(path: &std::path::Path) -> Option<String> {
    use base64::Engine;

    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    let is_png = ext.as_deref() == Some("png") || bytes.starts_with(b"\x89PNG\r\n\x1a\n");
    if is_png {
        // 避免读取异常巨大的文件占用过多内存（上限 8 MiB）。
        if bytes.len() > 8 * 1024 * 1024 {
            return None;
        }
        let png = if bytes.len() <= MAX_RAW_PNG_BYTES {
            normalize_png_bytes(&bytes).unwrap_or(bytes)
        } else {
            normalize_png_bytes(&bytes)?
        };
        return Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        ));
    }
    let is_svg = ext.as_deref() == Some("svg")
        || bytes.starts_with(b"<svg")
        || bytes.starts_with(b"<?xml");
    if is_svg && bytes.len() <= MAX_SVG_BYTES {
        return Some(format!(
            "data:image/svg+xml;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ));
    }
    None
}

#[cfg(target_os = "linux")]
fn active_icon_themes() -> Vec<String> {
    let mut themes = Vec::new();
    let mut push_theme = |t: String| {
        let t = t.trim().to_string();
        if !t.is_empty() && !themes.contains(&t) {
            themes.push(t);
        }
    };
    if let Ok(home) = std::env::var("HOME") {
        let home = std::path::PathBuf::from(home);
        for rel in [".config/gtk-3.0/settings.ini", ".config/gtk-4.0/settings.ini"] {
            if let Ok(text) = std::fs::read_to_string(home.join(rel)) {
                for line in text.lines() {
                    if let Some(val) = line.trim().strip_prefix("gtk-icon-theme-name") {
                        if let Some(name) = val.trim_start().strip_prefix('=') {
                            push_theme(name.trim().trim_matches('"').to_string());
                        }
                    }
                }
            }
        }
    }
    push_theme("hicolor".into());
    push_theme("Adwaita".into());
    push_theme("breeze".into());
    themes
}

#[cfg(target_os = "linux")]
fn resolve_icon_name(icon_name: &str) -> Option<String> {
    use std::path::Path;

    let direct = Path::new(icon_name);
    if direct.is_absolute() && direct.is_file() {
        return encode_icon_file(direct);
    }

    let stem = icon_name
        .strip_suffix(".png")
        .or_else(|| icon_name.strip_suffix(".svg"))
        .unwrap_or(icon_name);

    let data_dirs = super::detect::xdg_data_dirs();
    let themes = active_icon_themes();
    let std_sizes = ["128x128", "96x96", "64x64", "256x256", "48x48", "512x512", "scalable"];
    let alt_sizes = ["128", "96", "64", "48", "scalable"];

    for theme in &themes {
        for data_dir in &data_dirs {
            let theme_dir = data_dir.join("icons").join(theme);
            if !theme_dir.is_dir() {
                continue;
            }
            for size in std_sizes {
                for ext in ["png", "svg"] {
                    let cand = theme_dir.join(size).join("apps").join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
            for size in alt_sizes {
                for ext in ["png", "svg"] {
                    let cand = theme_dir.join("apps").join(size).join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
        }
    }

    for data_dir in &data_dirs {
        let pix = data_dir.join("pixmaps");
        for ext in ["png", "svg"] {
            let cand = pix.join(format!("{stem}.{ext}"));
            if cand.is_file() {
                if let Some(uri) = encode_icon_file(&cand) {
                    return Some(uri);
                }
            }
        }
    }
    for ext in ["png", "svg"] {
        let cand = std::path::PathBuf::from("/usr/share/pixmaps").join(format!("{stem}.{ext}"));
        if cand.is_file() {
            if let Some(uri) = encode_icon_file(&cand) {
                return Some(uri);
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn probe_adjacent_icons(exe_path: &std::path::Path) -> Option<String> {
    use std::path::PathBuf;

    let canon = dunce::canonicalize(exe_path).unwrap_or_else(|_| exe_path.to_path_buf());
    let mut dirs = Vec::new();
    for p in [exe_path, canon.as_path()] {
        if let Some(dir) = p.parent() {
            let dir_buf = dir.to_path_buf();
            if !dirs.contains(&dir_buf) {
                dirs.push(dir_buf);
            }
        }
    }

    let mut stems = Vec::new();
    for p in [exe_path, canon.as_path()] {
        if let Some(s) = p.file_stem().and_then(|n| n.to_str()).filter(|s| !s.is_empty()) {
            let own = s.to_string();
            let low = s.to_ascii_lowercase();
            if !stems.contains(&own) {
                stems.push(own);
            }
            if !stems.contains(&low) {
                stems.push(low);
            }
        }
    }

    for dir in &dirs {
        let dir_icon = dir.join(".DirIcon");
        if dir_icon.is_file() {
            if let Some(uri) = encode_icon_file(&dir_icon) {
                return Some(uri);
            }
        }
        let search_dirs: [PathBuf; 5] = [
            dir.clone(),
            dir.join("resources/app"),
            dir.join("resources"),
            dir.join("icons"),
            dir.join("share"),
        ];
        for sd in &search_dirs {
            if !sd.is_dir() {
                continue;
            }
            for stem in &stems {
                for ext in ["png", "svg"] {
                    let cand = sd.join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
            for generic in ["icon.png", "icon.svg", "app.png", "app.svg"] {
                let cand = sd.join(generic);
                if cand.is_file() {
                    if let Some(uri) = encode_icon_file(&cand) {
                        return Some(uri);
                    }
                }
            }
        }

        // 若位于 <prefix>/bin/<exe>，检查 <prefix>/share/icons 与 <prefix>/share/pixmaps。
        if dir.file_name().and_then(|n| n.to_str()) == Some("bin") {
            if let Some(prefix) = dir.parent() {
                let share = prefix.join("share");
                for stem in &stems {
                    for size in ["128x128", "96x96", "64x64", "256x256", "48x48", "scalable"] {
                        for ext in ["png", "svg"] {
                            let cand = share
                                .join("icons/hicolor")
                                .join(size)
                                .join("apps")
                                .join(format!("{stem}.{ext}"));
                            if cand.is_file() {
                                if let Some(uri) = encode_icon_file(&cand) {
                                    return Some(uri);
                                }
                            }
                        }
                    }
                    for ext in ["png", "svg"] {
                        let cand = share.join("pixmaps").join(format!("{stem}.{ext}"));
                        if cand.is_file() {
                            if let Some(uri) = encode_icon_file(&cand) {
                                return Some(uri);
                            }
                        }
                    }
                }
            }
        }
    }

    None
}

#[cfg(target_os = "linux")]
fn is_generic_runtime_stem(stem: &str) -> bool {
    matches!(
        stem.to_ascii_lowercase().as_str(),
        "sh" | "bash" | "zsh" | "dash" | "fish" | "env" | "python" | "python3" | "node" | "java"
            | "ruby" | "perl" | "php"
    )
}

#[cfg(target_os = "linux")]
fn extract_data_uri(target: &LaunchTarget, _key: &str) -> Option<String> {
    match target {
        LaunchTarget::Desktop { icon: Some(icon), .. } => resolve_icon_name(icon),
        LaunchTarget::Desktop { exec, .. } | LaunchTarget::Exe(exec) => {
            if let Some(info) = super::detect::find_desktop_for_exe(exec) {
                if let Some(ref icon_name) = info.icon {
                    if let Some(uri) = resolve_icon_name(icon_name) {
                        return Some(uri);
                    }
                }
            }
            if let Some(uri) = probe_adjacent_icons(exec) {
                return Some(uri);
            }
            let stem = exec.file_stem().and_then(|n| n.to_str())?;
            if is_generic_runtime_stem(stem) {
                return None;
            }
            resolve_icon_name(stem)
                .or_else(|| {
                    let low = stem.to_ascii_lowercase();
                    (low != stem).then(|| resolve_icon_name(&low)).flatten()
                })
        }
        _ => None,
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn extract_data_uri(_target: &LaunchTarget, _key: &str) -> Option<String> {
    None
}

/// Shell 给出的 32 位位图是否为预乘 alpha：预乘时每个颜色分量都不超过 alpha。
#[cfg(any(windows, test))]
fn premultiplied(bgra: &[u8]) -> bool {
    bgra.chunks_exact(4).all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
}

/// BGRA（可能预乘、可能整张无 alpha）→ 直通 alpha 的 RGBA。
#[cfg(any(windows, test))]
fn to_rgba(mut px: Vec<u8>) -> Vec<u8> {
    let no_alpha = px.chunks_exact(4).all(|p| p[3] == 0);
    let unpremultiply = !no_alpha && premultiplied(&px);
    for p in px.chunks_exact_mut(4) {
        p.swap(0, 2);
        if no_alpha {
            p[3] = 255;
        } else if unpremultiply && p[3] > 0 && p[3] < 255 {
            let a = u32::from(p[3]);
            for c in &mut p[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    px
}

#[cfg(any(windows, target_os = "linux", test))]
fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut w = enc.write_header().ok()?;
    w.write_image_data(rgba).ok()?;
    w.finish().ok()?;
    Some(out)
}

#[cfg(windows)]
fn extract(parsing_name: &str) -> Option<Vec<u8>> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};

    unsafe {
        // 线程已是 MTA 时返回 RPC_E_CHANGED_MODE：照样能取图，只是不能配对反初始化。
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| {
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(&HSTRING::from(parsing_name), None::<&IBindCtx>).ok()?;
            let bmp = factory.GetImage(SIZE { cx: ICON_PX, cy: ICON_PX }, SIIGBF_ICONONLY).ok()?;
            let mut info = BITMAP::default();
            let got = GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut _ as *mut _));
            let (w, h) = (info.bmWidth, info.bmHeight.abs());
            let px = (got > 0 && w > 0 && h > 0).then(|| {
                let mut bi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h, // 自上而下
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut buf = vec![0u8; (w * h * 4) as usize];
                let dc = GetDC(None);
                let lines = GetDIBits(dc, bmp, 0, h as u32, Some(buf.as_mut_ptr().cast()), &mut bi, DIB_RGB_COLORS);
                ReleaseDC(None, dc);
                (lines == h).then_some(buf)
            });
            let _ = DeleteObject(bmp.into());
            encode_png(w as u32, h as u32, &to_rgba(px.flatten()?))
        })();
        if com {
            CoUninitialize();
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parsing_names() {
        assert_eq!(parsing_name(&LaunchTarget::Aumid("F_x!App".into())), "shell:AppsFolder\\F_x!App");
        assert_eq!(parsing_name(&LaunchTarget::Exe(PathBuf::from("C:\\a\\b.exe"))), "C:\\a\\b.exe");
    }

    #[test]
    fn rgba_from_premultiplied_bgra() {
        // 半透明纯红（预乘：R=128,A=128）与不透明蓝。
        let out = to_rgba(vec![0, 0, 128, 128, 255, 0, 0, 255]);
        assert_eq!(out, vec![255, 0, 0, 128, 0, 0, 255, 255]);
    }

    #[test]
    fn rgba_from_straight_bgra_is_kept() {
        // 颜色分量大于 alpha：不是预乘，原样保留。
        assert_eq!(to_rgba(vec![10, 20, 200, 100]), vec![200, 20, 10, 100]);
    }

    #[test]
    fn rgba_without_alpha_becomes_opaque() {
        assert_eq!(to_rgba(vec![1, 2, 3, 0, 4, 5, 6, 0]), vec![3, 2, 1, 255, 6, 5, 4, 255]);
    }

    #[test]
    fn encodes_png() {
        let png = encode_png(1, 1, &[1, 2, 3, 4]).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }

    /// 本机检查：把已安装列表应用的图标写到临时目录下的 routa-app-icons。
    #[test]
    #[ignore]
    fn icons_real_machine() {
        use base64::Engine;
        let dir = std::env::temp_dir().join("routa-app-icons");
        std::fs::create_dir_all(&dir).unwrap();
        for app in crate::apps::bundled().apps {
            let icon = crate::apps::detect::detect(&app).and_then(|t| local_icon(&t));
            println!("{}: {}", app.id, icon.as_ref().map_or(0, |s| s.len()));
            if let Some(b64) = icon.as_deref().and_then(|s| s.strip_prefix("data:image/png;base64,")) {
                let png = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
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
        std::fs::write(&exe, b"#!/bin/sh\n").unwrap();
        let sample_png = encode_png(2, 2, &[255; 16]).unwrap();
        std::fs::write(icon_dir.join("my-custom-tool.png"), &sample_png).unwrap();

        let uri = probe_adjacent_icons(&exe).expect("should find icon under prefix share/icons");
        assert!(uri.starts_with("data:image/png;base64,"));
    }

    #[cfg(windows)]
    #[test]
    fn extracts_icon_of_a_system_exe() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let uri = local_icon(&LaunchTarget::Exe(PathBuf::from(format!("{windir}\\explorer.exe")))).unwrap();
        assert!(uri.starts_with("data:image/png;base64,"));
    }
}
