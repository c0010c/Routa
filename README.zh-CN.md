<div align="center">
  <img src="src-tauri/icons/128x128.png" width="72" height="72" alt="Routa Logo" />
  <h1>Routa</h1>
  <p>基于 <a href="https://github.com/MetaCubeX/mihomo">mihomo</a> 的跨平台桌面代理管理工具<br/>专注<strong>多独立代理端口与严格网卡隔离</strong>，以及 <strong>Windows 应用/进程级分流与防泄漏保护</strong>。</p>

  <p>
    <a href="https://github.com/c0010c/Routa/releases"><img src="https://img.shields.io/github/v/release/c0010c/Routa?style=flat-square" alt="Latest Release" /></a>
    <a href="https://github.com/c0010c/Routa/releases"><img src="https://img.shields.io/github/downloads/c0010c/Routa/total?style=flat-square" alt="Downloads" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6?style=flat-square" alt="Platform: Windows | macOS | Linux" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/c0010c/Routa?style=flat-square" alt="MIT License" /></a>
    <a href="https://www.routa.cn"><img src="https://img.shields.io/badge/website-routa.cn-2563EB?style=flat-square" alt="Website" /></a>
  </p>

  <p>
    <a href="README.md">English</a> ·
    <strong>简体中文</strong> ·
    <a href="https://www.routa.cn">官网</a> ·
    <a href="https://github.com/c0010c/Routa/releases">下载安装</a>
  </p>
</div>

> 支持 **Windows 10/11 (x64)**、**macOS 12+（Apple Silicon & Intel）** 与 **Linux x86_64（`.deb` / `.rpm`）**。应用界面内置 **14 种语言**（含阿拉伯语、波斯语 RTL 布局），默认跟随系统语言自动切换。注：应用/进程级分流、TUN、WFP 防泄漏及 Win11 任务栏状态栏目前仅支持 Windows。

<p align="center">
  <img src="assets/screenshots/overview.png" width="820" alt="Routa 首页" />
</p>
<p align="center">
  <img src="assets/screenshots/apps.png" width="405" alt="应用与防泄漏保护" />
  <img src="assets/screenshots/listeners.png" width="405" alt="多独立代理端口" />
</p>

## 核心特性

### 1. 应用与进程级分流 & 防泄漏保护（目前仅 Windows）
- **独立应用控制**：在 **应用** 页面管理内置常用应用（ChatGPT、Antigravity、Claude、Cursor）与自定义程序，支持逐个启用分流、配置「故障阻断」（防泄漏）及受保护应用启动前就绪检查。
- **精细进程规则**：在 **进程分流** 页面按完整路径或进程名将流量送往指定节点或直连，并可绑定出站网卡。
- **按需自动 TUN**：无需全局接管；启用第一条应用/进程规则时自动拉起托管 TUN，未匹配流量与局域网流量直连，停用最后一条规则后自动关闭。
- **WFP 系统级守护**：由 Windows 服务 `RoutaProcSvc` 结合 Windows 筛选平台（WFP）在系统层拦截受保护程序的公网裸连，核心异常或退出时仍可维持阻断。

### 2. 多独立代理端口与严格网卡隔离（Windows / macOS / Linux）
- **一端口一方案**：在 **代理** 页面自由创建多个 `mixed`（HTTP + SOCKS5）、`http` 或 `socks` 监听器，在同一处配置各自的出口（节点 / 策略组 / 直连）、域名与 IPv4 CIDR 分流规则、出站网卡、认证及局域网访问。
- **绝不静默回落**：当某端口绑定的出口不可用或出站网卡断开时，Routa 会立即停用该监听器，避免流量悄悄改走直连或默认网卡；待网卡恢复后自动重新启用。

### 3. 开箱即用的桌面体验（Windows / macOS / Linux）
- **系统代理与分流模式**：在 **首页** 一键切换「关闭 / 系统代理 / TUN（仅 Windows）」与「规则 / 全局 / 直连」。系统代理内置托管本地混合端口（默认 `7881`，可在 **设置 → 常规** 修改），无需手动先建监听器。
- **订阅、节点与策略组**：支持 Clash/mihomo YAML 与 base64 分享链接订阅（定时更新、更新预览、配额与到期展示、下载备用代理）；表单创建或 YAML 批量导入节点；支持 `url-test`、`fallback`、`load-balance`、`select` 策略组及 Tailscale 节点管理。
- **可观测性与告警**：独立的 **连接** 与 **日志** 页面实时查看流量与路由路径；支持定时 **节点监测**，连续失败时发送系统通知。
- **多语言界面**：内置 14 种语言（简体中文、繁體中文、English、Русский、فارسی、Татар、Bahasa Indonesia、العربية、한국어、Türkçe、Deutsch、Español、日本語、Português），支持跟随系统自动切换、阿拉伯语与波斯语 RTL 布局，以及托盘菜单、任务栏状态栏与系统通知本地化（可在 **设置 → 常规** 切换）。
- **跨平台桌面集成**：内置 mihomo 内核、热重载与崩溃自启；支持 Windows、macOS（`networksetup`）与 Linux（GNOME / KDE Plasma 5 & 6）系统代理；托盘图标随接管模式着色并支持接管模式与默认出口快捷切换/测速（Linux 托盘依赖 AppIndicator / `StatusNotifierWatcher`）；可选 Windows 11 任务栏状态栏；支持后台定时检查、静默下载验签并在用户确认后升级。

## 典型使用场景

| 场景 | 适用平台 | 推荐做法 |
| --- | --- | --- |
| 只让特定桌面应用走指定节点，且禁止断线裸连 | Windows | 在 **应用** 或 **进程分流** 中开启对应规则并启用「故障阻断」 |
| 不同浏览器 / 终端 / 工具分别走不同节点与物理网卡 | 全平台 | 在 **代理** 页面创建多个独立监听端口，分别绑定出口与出站网卡 |
| 日常全局或按域名规则代理整机流量 | 全平台 | 在 **首页** 选择默认出口，直接开启 **系统代理**（Windows 亦可选 **TUN**） |

## 安装

从 [Releases](https://github.com/c0010c/Routa/releases) 下载对应平台安装包，可用同版本的 `SHA256SUMS.txt` 校验文件。安装包均内置固定版本的 mihomo 内核（版本号见 [`MIHOMO_VERSION`](src-tauri/binaries/MIHOMO_VERSION)）。

- **Windows 10 / 11 (x64)**：下载 `routa_<版本>_x64-setup.exe` 并运行。运行依赖 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 及最新 Windows 10 已自带）；若目标机器缺少 WebView2 且无法联网安装，请改用内置离线运行时的 `routa_<版本>_x64-offline-setup.exe`（后续应用内更新均统一拉取标准安装包）。
- **macOS 12.0+**：按芯片下载 `routa_<版本>_aarch64.dmg`（Apple Silicon）或 `routa_<版本>_x64.dmg`（Intel）。当前构建采用 ad-hoc 签名，打开 `.dmg` 后请务必将 Routa 拖入「应用程序（`/Applications`）」目录再启动，以避开 App Translocation（否则会禁用开机自启与自动更新）。
- **Linux (x86_64)**：Debian / Ubuntu 系下载 `routa_<版本>_amd64.deb`，Fedora / RHEL 系下载 `routa-<版本>-1.x86_64.rpm`。需 glibc 2.35+（如 Ubuntu 22.04+ / Debian 12+）与 WebKitGTK 4.1，托盘图标依赖 AppIndicator / `StatusNotifierWatcher`。

> [!NOTE]
> **Windows 从旧版应用规则升级**时，首次启动会清空旧应用规则及其自动创建的隐藏监听器和出口（不生成备份），订阅、节点和用户自建代理保留，请按需重建应用规则。组件安装程序仅按驱动映像路径清理 Routa 自有的旧驱动登记。

## 快速开始

1. **导入资源**：在 **订阅** 或 **节点** 页面添加订阅链接或节点。
2. **开启系统代理 / TUN**：在 **首页** 选择默认出口，按需开启 **系统代理**（Windows 亦可选 **TUN**），并切换 **规则 / 全局 / 直连** 模式（端口与规则在 **设置 → 常规** 调整）。
3. **配置应用分流（Windows）**：在 **应用** 或 **进程分流** 页面为需要独立分流或防泄漏的程序启用规则。
4. **创建独立端口（可选）**：在 **代理** 页面新建监听端口并绑定节点、规则与出站网卡；随时可在 **连接** 和 **日志** 页面核对实际流量路径。

---

<details>
<summary><strong>进程分流组件与防泄漏机制说明（Windows）</strong></summary>

Windows 服务 `RoutaProcSvc` 托管 mihomo，并通过 Windows 筛选平台（WFP）守护应用流量。安装时会请求管理员授权以注册服务；若跳过授权，仍可使用本地内核运行独立代理端口与系统代理，待需要 TUN 或应用分流时再启用组件。

卸载程序会一并移除服务，也可在 **设置 → 进程分流** 中清理残留阻断规则或卸载组件。若卸载失败，可在管理员 PowerShell 中运行以下命令，再手动删除 `%ProgramFiles%\Routa\ProcessRouting` 目录：

```powershell
& "$env:ProgramFiles\Routa\ProcessRouting\routa-procsvc.exe" --uninstall
```

注意事项：

- **VPN 冲突检测**：启动 TUN 前会检查全流量 VPN 默认路由并提示冲突网卡名称；仅接管部分网段的 VPN 可共存；TUN 运行期间新出现的冲突会触发告警。
- **TUN DNS 模式**：在 **设置 → 网络与内核 → TUN DNS 模式** 中选择 Fake-IP（默认）或系统 DNS，TUN 运行时切换会热重载。使用系统 DNS 时，系统解析器可见防泄漏应用查询的域名。
- **路径匹配与学习**：完整路径规则优先于进程名规则。WFP 按已确认的完整路径实施守护；使用进程名规则时，Routa 会从实际 TUN 连接中自动学习路径。受保护程序可访问回环和局域网，公网流量必须经由 TUN。
- **持久化防护边界**：Windows 为受保护路径登记持久过滤器和开机阶段过滤器。在 Windows 沙盒验收中，强制结束内核或桌面端、同版本修复安装及重启后，受保护程序的公网连接均保持阻断；从开机到服务就绪的连续防护仍待实测，且 TUN 失效时系统 DNS 服务代发的查询仍可能暴露域名。

</details>

<details>
<summary><strong>从源码构建与开发检查</strong></summary>

建议使用与 CI 一致的 **Node.js 24**、**pnpm 10**、**Rust 工具链**，以及对应平台的 [Tauri 2 构建依赖](https://tauri.app/start/prerequisites/)（Windows 需 MSVC 生成工具与 WebView2；macOS 需 Xcode Command Line Tools；Linux 需 WebKitGTK 4.1 与 libayatana-appindicator3 开发包）。

准备依赖与内置组件：

```bash
pnpm install --frozen-lockfile
pnpm fetch-mihomo       # 下载并校验当前平台固定版本内核
pnpm build-procsvc      # 仅 Windows：编译进程分流服务
```

运行或打包：

```bash
pnpm tauri dev          # 开发模式
pnpm tauri build        # 生成当前平台安装包（src-tauri/target/release/bundle）
```

`pnpm tauri build` 会通过 `scripts/before-build.mjs` 自动构建前端（Windows 下同时构建 `procsvc`）。直接运行 `cargo build --release --features custom-protocol` 前，需先执行 `node scripts/build-frontend.mjs`（Windows 下另需 `node scripts/build-procsvc.mjs`）。

### 检查与测试

```bash
pnpm typecheck
pnpm test
pnpm build
node --test scripts/build-artifacts.test.mjs scripts/updater-manifest.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
```

Windows 下还可运行 `./scripts/test-managed-core.ps1`。部分 Rust 测试需要管理员权限或真实内核，默认跳过；运行真实内核集成测试（Windows PowerShell 示例）：

```powershell
$env:MIHOMO_BIN = (Resolve-Path src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe).Path
$env:NO_PROXY = ''
cargo test --locked --manifest-path src-tauri/Cargo.toml --test e2e_real_core -- --ignored --nocapture
```

技术栈：Tauri 2（Rust、tokio）、React、TypeScript、Vite、Semi Design，前后端绑定由 tauri-specta 生成。

</details>

## 许可证

Routa 使用 [MIT 许可证](LICENSE)。随包组件遵循各自的许可证。
