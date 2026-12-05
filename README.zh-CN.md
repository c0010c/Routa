# Routa

[English](README.md) | 简体中文

基于 [mihomo](https://github.com/MetaCubeX/mihomo) 的 Windows 桌面代理管理工具。可管理多个代理端口、分流规则与出站网卡，全程无需手写 YAML。

> 仅支持 Windows x64，应用界面目前为简体中文。

## 功能

- **系统代理与 TUN**。可以使用 Windows 系统代理，或开启 TUN 并指定默认出口。独立启用的应用规则也能自动开启 TUN。
- **独立代理端口**：创建 `mixed`（HTTP + SOCKS5）、`http` 或 `socks` 监听器，在同一处配置端口使用的节点、策略组或直连出口，以及出站网卡、认证和局域网访问。
- **网卡隔离**：配置的出口不可用或绑定网卡断开时，停用受影响的监听器，避免悄悄改走直连或默认网卡；网卡恢复后自动恢复。
- **端口分流规则**：按顺序匹配完整域名、域名后缀或 IPv4 CIDR，选择代理、直连或拒绝；支持设置未匹配流量的去向，并在编辑器内验证示例目标。
- **订阅与节点**：导入 Clash/mihomo YAML 或 base64 分享链接订阅，设置自动更新及订阅下载的备用代理。HTTP/SOCKS5 节点可用表单创建，其他 mihomo 节点可通过 YAML 导入，支持批量导入、搜索、延迟排序和自建分组。
- **策略组与 Tailscale**：支持 `url-test`、`fallback`、`load-balance`、`select` 策略，以及 Tailscale 节点、登录状态和出口设置。
- **进程分流**：按进程名或完整路径将程序送往指定节点或直连，并可绑定出站网卡。可在进程分流页查看连接与流量。
- **监控与诊断**：分别查看内核与接管状态、实时及累计流量、活动连接及其实际路径、内核日志、端口冲突和组件状态。
- **桌面集成**：内置 mihomo 内核，配置热重载、内核崩溃后自动重启，支持开机启动、启动后自动连接，以及关闭窗口时最小化到托盘或退出。
- **自动更新**。NSIS 安装版在后台下载新版本，经你确认后安装。Routa 为更新而退出时会应用所选的退出策略。

## 安装

从 [Releases](https://github.com/c0010c/Routa/releases) 下载 `routa_<版本>_x64-setup.exe` 并运行。可用对应 Release 中的 `SHA256SUMS.txt` 校验下载文件。构建内置 mihomo，源码使用的固定版本见 [`MIHOMO_VERSION`](src-tauri/binaries/MIHOMO_VERSION)。

运行需要 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。Windows 11 和保持更新的 Windows 10 已自带；没有时，普通安装包会在安装过程中从微软下载。如果电脑没有 WebView2 且无法访问微软，请改用 `routa_<版本>_x64-offline-setup.exe`：它内置 WebView2 离线安装程序，体积大得多。自动更新始终使用普通安装包。

**从旧版应用规则升级**时，首次启动会清空旧应用规则及其自动创建的隐藏监听器和出口，不生成备份。订阅、节点和用户自建代理保留。请按需重建应用规则。组件安装程序按驱动映像路径识别并清理 Routa 自有的旧驱动登记。

## 快速开始

1. 在 **订阅** 或 **节点** 页面添加资源。
2. 在 **代理** 页面新建代理，配置端口、节点/策略组/直连，以及可选的分流规则、出站网卡、认证和局域网访问。
3. 将客户端指向该端口，或在 **概览 → 运行概况** 用监听本机 IPv4 的 Mixed 监听器开启系统代理。开启 TUN 时选择可用默认出口即可，监听器可选。
4. 在 **进程分流** 中为应用选择节点或直连，也可绑定出站网卡。在 **概览 → 连接 / 日志** 查看实际连接和内核日志。

关闭系统代理和手动 TUN 后，代理端口仍可使用。启用第一条应用规则会自动开启 TUN，未匹配流量和局域网流量直连。停用最后一条规则会关闭自动 TUN。手动开启 TUN 时，未匹配流量走所选默认出口。

## 进程分流组件

Windows 服务 RoutaProcSvc 托管 mihomo，并通过 Windows 筛选平台（WFP）守护应用流量。安装时会请求管理员授权以注册服务。若跳过授权，仍可用本地内核运行代理端口和系统代理，需要 TUN 或应用分流时再启用组件。

卸载时会一并删除服务。若删除失败，可在管理员 PowerShell 中执行以下命令，再删除 `%ProgramFiles%\Routa\ProcessRouting` 文件夹：

```powershell
& "$env:ProgramFiles\Routa\ProcessRouting\routa-procsvc.exe" --uninstall
```

注意事项：

- 启动 TUN 前会检查 VPN 默认路由，并在冲突时显示网卡名称。只接管部分网段的 VPN 可以并用；已运行 TUN 期间新出现的冲突会触发告警。
- 在 **设置 → 网络与内核 → TUN DNS 模式** 选择 Fake-IP（默认）或系统 DNS。开启 TUN 时切换会热重载。系统 DNS 可看到防泄漏应用查询的域名。
- 在应用页、进程分流页或托盘选择 **暂停全部应用分流**。自动 TUN 随之关闭；手动开启的 TUN 继续使用默认出口。防泄漏规则默认保持阻断，开启退出提示后可选择本次解除。重启后保留这一选择，恢复分流时按原有规则运行。
- 规则选择节点或直连，可选出站网卡。按完整路径匹配优先于按进程名匹配。
- WFP 按已确认的完整路径守护程序。使用进程名规则时，Routa 会从实际 TUN 连接中学习路径。受保护程序可访问回环和局域网，访问公网须经 TUN。
- Windows 为受保护路径登记持久过滤器和开机阶段过滤器。在 Windows 沙盒中，强制结束内核或桌面程序后、同版本覆盖修复期间，以及客体重启后，受保护程序的公网连接均被阻断。从开机到服务就绪的连续防护仍待实测。TUN 失效时，系统 DNS 服务代发的查询仍可能暴露域名。详见[整机验收记录](ACCEPTANCE.md)。

## 从源码构建

建议使用与 CI 一致的 Node.js 24、pnpm 10，以及 Rust 工具链和 [Tauri 2 Windows 构建依赖](https://tauri.app/start/prerequisites/)（MSVC 生成工具、WebView2）。

准备依赖与内置组件：

```powershell
pnpm install --frozen-lockfile
pnpm fetch-mihomo       # 下载并校验固定版本内核
pnpm build-procsvc      # 编译进程分流服务
```

运行或打包应用：

```powershell
pnpm tauri dev        # 开发模式
pnpm tauri build      # NSIS 安装包位于 src-tauri/target/release/bundle
```

`pnpm tauri build` 会自动重新构建服务和前端。

直接运行 `cargo build --release --features custom-protocol` 前，需要先执行 `node scripts/build-procsvc.mjs` 和 `node scripts/build-frontend.mjs`。

### 检查

```powershell
pnpm typecheck
pnpm test
pnpm build
node --test scripts/build-artifacts.test.mjs scripts/updater-manifest.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
```

部分 Rust 测试需要管理员权限或真实内核，默认跳过。运行真实内核集成测试：

```powershell
$env:MIHOMO_BIN = (Resolve-Path src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe).Path
$env:NO_PROXY = ''
cargo test --locked --manifest-path src-tauri/Cargo.toml --test e2e_real_core -- --ignored --nocapture
```

项目使用 Tauri 2（Rust、tokio）、React、TypeScript、Vite 和 Semi Design，前后端绑定由 tauri-specta 生成。

## 许可证

Routa 使用 [MIT 许可证](LICENSE)。随包组件遵循各自的许可证。
