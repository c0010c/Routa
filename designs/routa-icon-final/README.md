# Routa 图标（C7「钉钉蓝 · 轨道」透明底版）

倾斜椭圆轨道 + 三个近大远小的节点：三个节点沿同一条轨道运行，表达「连接」与「路由」。任务栏主图标与托盘图标均为无背景透明底版本。

## 文件

| 文件 | 用途 |
|---|---|
| `svg/master.svg` | 主图标母版（48 px 及以上，透明底） |
| `svg/small.svg` | 小尺寸专用版（16 / 24 / 32 px，透明底）：轨道加粗、节点放大 |
| `svg/tray-connected.svg` | 托盘状态：已连接（品牌蓝渐变轨道，透明底） |
| `svg/tray-warning.svg` | 托盘状态：部分异常（琥珀色轨道，透明底） |
| `svg/tray-idle.svg` | 托盘状态：启动中（灰蓝轨道，透明底） |
| `svg/tray-disconnected.svg` | 托盘状态：未连接（灰蓝轨道 + 镂空斜杠，透明底） |
| `png/` | 以上 SVG 的各尺寸 PNG |
| `icon.ico` | 多尺寸 ICO：16 / 24 / 32 用小尺寸版，48 / 64 / 128 / 256 用主图标 |
| `build.py` | `python build.py all` 重新生成全部 SVG、PNG 和多尺寸 ICO |

## 规格

- 背景：无背景底板（纯透明）
- 主图标与已连接托盘：轨道渐变 `#2BA6FF` → `#0071E6`，三节点 `#0071E6` / `#7CC4FF`（小尺寸 `#5CB8FF`）/ `#2BA6FF`
- 状态色：已连接品牌蓝、异常 `#F59E0B`、启动中/未连接 `#73849A`（未连接加斜杠）

## 已应用到项目

`src-tauri/icons/` 下原有的 17 个文件已全部替换：其中 `icon.ico` 用本目录打包的多尺寸版本，`32x32.png` 用小尺寸版，其余由 `tauri icon` 从 `png/master-1024.png` 生成。

托盘已接入：`png/tray-*-32.png` 拷贝到 `src-tauri/icons/tray/`，由 `src-tauri/src/tray.rs` 按连接状态（启动中 / 已连接 / 部分异常 / 未连接）切换。
