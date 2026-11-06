//! Icon helpers: extracting an exe's icon as PNG (Windows) and building data URLs.

use std::path::Path;

use base64::Engine;

/// `data:image/png;base64,...` URL for PNG bytes.
pub fn icon_data_url(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png))
}

#[cfg(not(windows))]
pub fn exe_icon_png(_path: &Path) -> Option<Vec<u8>> {
    None
}

/// Extract the large shell icon of `path` as a PNG. Every GDI handle is released on all
/// paths (drop guards below); any failure yields `None`.
#[cfg(windows)]
pub fn exe_icon_png(path: &Path) -> Option<Vec<u8>> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
    };
    use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

    struct Icon(HICON);
    impl Drop for Icon {
        fn drop(&mut self) {
            unsafe { DestroyIcon(self.0) };
        }
    }
    struct Bitmap(HBITMAP);
    impl Drop for Bitmap {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteObject(self.0) };
            }
        }
    }
    struct Dc(HDC);
    impl Drop for Dc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteDC(self.0) };
            }
        }
    }

    /// Read a bitmap as top-down 32bpp BGRA.
    unsafe fn read_bgra(dc: HDC, bmp: HBITMAP, w: i32, h: i32) -> Option<Vec<u8>> {
        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        };
        let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = GetDIBits(dc, bmp, 0, h as u32, buf.as_mut_ptr().cast(), &mut bi, DIB_RGB_COLORS);
        (lines == h).then_some(buf)
    }

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        let mut sfi: SHFILEINFOW = std::mem::zeroed();
        let r = SHGetFileInfoW(
            wide.as_ptr(),
            0,
            &mut sfi,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if r == 0 || sfi.hIcon.is_null() {
            return None;
        }
        let icon = Icon(sfi.hIcon);
        let mut info: ICONINFO = std::mem::zeroed();
        if GetIconInfo(icon.0, &mut info) == 0 {
            return None;
        }
        let color = Bitmap(info.hbmColor);
        let mask = Bitmap(info.hbmMask);
        if color.0.is_null() {
            return None; // monochrome icons are not supported
        }
        let mut bm: BITMAP = std::mem::zeroed();
        if GetObjectW(color.0, std::mem::size_of::<BITMAP>() as i32, (&mut bm as *mut BITMAP).cast()) == 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        if w <= 0 || h <= 0 || w > 1024 || h > 1024 {
            return None;
        }
        let dc = Dc(CreateCompatibleDC(std::ptr::null_mut()));
        if dc.0.is_null() {
            return None;
        }
        let mut px = read_bgra(dc.0, color.0, w, h)?;
        if px.chunks_exact(4).all(|p| p[3] == 0) {
            // No alpha channel: derive it from the AND mask (black = opaque).
            let m = if mask.0.is_null() { None } else { read_bgra(dc.0, mask.0, w, h) };
            for (i, p) in px.chunks_exact_mut(4).enumerate() {
                p[3] = match &m {
                    Some(m) if m[i * 4] != 0 => 0,
                    _ => 255,
                };
            }
        }
        // BGRA -> RGBA
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2);
        }
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w as u32, h as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut wr = enc.write_header().ok()?;
            wr.write_image_data(&px).ok()?;
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn extracts_an_icon_from_notepad() {
        let png = exe_icon_png(Path::new(r"C:\Windows\System32\notepad.exe")).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn data_url_has_prefix() {
        assert_eq!(icon_data_url(b"abc"), "data:image/png;base64,YWJj");
    }
}
