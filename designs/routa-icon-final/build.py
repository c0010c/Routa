"""Routa 最终图标（C7「钉钉蓝 · 轨道」透明底版）：主图标、小尺寸版、托盘状态图标，以及多尺寸 ICO。"""
import math
import struct
from pathlib import Path

ROOT = Path(__file__).parent
SVG = ROOT / "svg"
PNG = ROOT / "png"
SVG.mkdir(exist_ok=True)
PNG.mkdir(exist_ok=True)

BLUE_TOP, BLUE_BOTTOM = "#2BA6FF", "#0071E6"
FAR_NODE = "#7CC4FF"
FAR_NODE_SMALL = "#5CB8FF"


def pt(a):
    return math.cos(math.radians(a)), math.sin(math.radians(a))


def orbit(rx, ry, ring_w, radii, colors, ring_color="#fff", cy=132, ring_extra=""):
    """倾斜 -18° 的椭圆轨道 + 三个节点（左后、右上远、正前）。"""
    nodes = "".join(
        f'<circle cx="{128 + rx * pt(a)[0]:.1f}" cy="{cy + ry * pt(a)[1]:.1f}" r="{r}" fill="{c}"/>'
        for a, r, c in zip((205, 330, 85), radii, colors) if c)
    return (f'<g transform="rotate(-18 128 {cy})"><ellipse cx="128" cy="{cy}" rx="{rx}" ry="{ry}" fill="none" '
            f'stroke="{ring_color}" stroke-width="{ring_w}" {ring_extra}/>{nodes}</g>')


def doc(body, defs=""):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><defs>{defs}</defs>{body}</svg>'


BLUE_GRAD = (f'<linearGradient id="sg" x1="0" y1="0" x2="1" y2="1">'
             f'<stop offset="0" stop-color="{BLUE_TOP}"/>'
             f'<stop offset="1" stop-color="{BLUE_BOTTOM}"/></linearGradient>')


def fit(glyph, s, cx=124, cy=136):
    """将轨道图形视觉外框中心 (cx, cy) 对齐到画布中心 (128, 128)。"""
    return f'<g transform="translate(128 128) scale({s}) translate({-cx} {-cy})">{glyph}</g>'


# 1) 主图标（48 px 及以上，无背景底板）
MASTER_SCALE = 1.05
master = doc(
    fit(orbit(100, 44, 16, (25, 19, 33), (BLUE_BOTTOM, FAR_NODE, BLUE_TOP), ring_color="url(#sg)"), MASTER_SCALE, cx=122, cy=135),
    BLUE_GRAD,
)

# 2) 小尺寸版（16 / 24 / 32 px，无背景底板）：轨道加粗、节点放大、远处节点稍深以保证浅色任务栏清晰度
SMALL_SCALE = 1.02
small = doc(
    fit(orbit(96, 52, 24, (30, 24, 38), (BLUE_BOTTOM, FAR_NODE_SMALL, BLUE_TOP), ring_color="url(#sg)"), SMALL_SCALE, cx=123, cy=136),
    BLUE_GRAD,
)

# 3) 托盘状态（无背景底板，纯透明底）：图形本身配色表达状态，兼顾浅色与深色任务栏对比度。
# 未连接使用 SVG mask 镂空斜杠后的透明间隙，避免实心底色遮挡。
TRAY_SCALE = 1.00


def tray_bare(ring_color, node_colors, defs="", slash_color=None):
    glyph = fit(orbit(94, 58, 26, (28, 22, 36), node_colors, ring_color=ring_color), TRAY_SCALE, cx=123, cy=138)
    if slash_color:
        mask = (
            '<mask id="slash-cut">'
            '<rect width="256" height="256" fill="#fff"/>'
            '<path d="M36 36 220 220" stroke="#000" stroke-width="58" stroke-linecap="round"/>'
            '</mask>'
        )
        slash = f'<path d="M36 36 220 220" stroke="{slash_color}" stroke-width="26" stroke-linecap="round"/>'
        return doc(f'<g mask="url(#slash-cut)">{glyph}</g>{slash}', defs + mask)
    return doc(glyph, defs)


tray = {
    "tray-connected": tray_bare("url(#sg)", (BLUE_BOTTOM, FAR_NODE_SMALL, BLUE_TOP), defs=BLUE_GRAD),
    "tray-warning": tray_bare("#F59E0B", ("#D97706", "#FBBF24", "#F59E0B")),
    "tray-idle": tray_bare("#73849A", ("#5B6C82", "#9AA8BA", "#73849A")),
    "tray-disconnected": tray_bare("#73849A", ("#5B6C82", "#9AA8BA", "#73849A"), slash_color="#64748B"),
}

files = {"master": master, "small": small, **tray}
for name, content in files.items():
    (SVG / f"{name}.svg").write_text(content, encoding="utf-8")
print("svg:", ", ".join(files))


def render_pngs():
    import resvg_py
    specs = [
        ("master", (48, 64, 128, 256, 1024)),
        ("small", (16, 24, 32)),
        ("tray-connected", (16, 32, 64)),
        ("tray-warning", (16, 32, 64)),
        ("tray-idle", (16, 32, 64)),
        ("tray-disconnected", (16, 32, 64)),
    ]
    for name, sizes in specs:
        svg_str = (SVG / f"{name}.svg").read_text(encoding="utf-8")
        for s in sizes:
            data = resvg_py.svg_to_bytes(svg_string=svg_str, width=s, height=s)
            (PNG / f"{name}-{s}.png").write_bytes(data)
    print("rendered pngs")


def build_ico(out, entries):
    """entries: [(size, png_path)]，把 PNG 直接打包进 ICO（Vista+ 支持 PNG 压缩条目）。"""
    blobs = [(s, Path(p).read_bytes()) for s, p in entries]
    header = struct.pack("<HHH", 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    dirs, data = b"", b""
    for s, b in blobs:
        dirs += struct.pack("<BBBBHHII", 0 if s >= 256 else s, 0 if s >= 256 else s, 0, 0, 1, 32, len(b), offset + len(data))
        data += b
    Path(out).write_bytes(header + dirs + data)


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1 and sys.argv[1] in ("all", "png"):
        render_pngs()
    if len(sys.argv) > 1 and sys.argv[1] in ("all", "ico"):
        build_ico(ROOT / "icon.ico",
                  [(s, PNG / f"small-{s}.png") for s in (16, 24, 32)] + [(s, PNG / f"master-{s}.png") for s in (48, 64, 128, 256)])
        print("wrote icon.ico")
