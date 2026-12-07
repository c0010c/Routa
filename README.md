<div align="center">
  <img src="src-tauri/icons/128x128.png" width="72" height="72" alt="Routa Logo" />
  <h1>Routa</h1>
  <p>A Windows desktop proxy manager built on <a href="https://github.com/MetaCubeX/mihomo">mihomo</a><br/>Focused on <strong>app &amp; process routing with leak protection</strong> and <strong>independent proxy ports with strict NIC isolation</strong> — without writing YAML.</p>

  <p>
    <a href="https://github.com/c0010c/Routa/releases"><img src="https://img.shields.io/github/v/release/c0010c/Routa?style=flat-square" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20x64-0078D6?style=flat-square" alt="Platform: Windows x64" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/c0010c/Routa?style=flat-square" alt="MIT License" /></a>
    <a href="https://www.routa.cn"><img src="https://img.shields.io/badge/website-routa.cn-2563EB?style=flat-square" alt="Website" /></a>
  </p>

  <p>
    <strong>English</strong> ·
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="https://www.routa.cn">Website</a> ·
    <a href="https://github.com/c0010c/Routa/releases">Download</a> ·
    <a href="ACCEPTANCE.md">Acceptance Record</a>
  </p>
</div>

> Windows x64 only; the application UI is currently in Simplified Chinese.

<p align="center">
  <img src="assets/screenshots/overview.png" width="820" alt="Routa Overview" />
</p>
<p align="center">
  <img src="assets/screenshots/apps.png" width="405" alt="Apps & Leak Protection" />
  <img src="assets/screenshots/listeners.png" width="405" alt="Independent Proxy Ports" />
</p>

## Key Features

### 1. App & Process Routing with Leak Protection
- **Per-app control**: manage built-in presets and custom programs on the **应用** (Apps) page with independent toggles, fault-blocking (leak protection), and pre-launch readiness checks for protected apps.
- **Process-level rules**: route programs by full executable path or process name on **进程分流** (Process routing) to a chosen node or directly, with an optional outbound network interface.
- **On-demand automatic TUN**: no global capture required — enabling the first app or process rule starts managed TUN automatically while unmatched and LAN traffic stays direct; disabling the last rule stops automatic TUN.
- **System-level WFP guard**: the `RoutaProcSvc` Windows service enforces Windows Filtering Platform (WFP) rules so protected programs stay blocked from direct public access even if the core or UI exits unexpectedly.

### 2. Independent Proxy Ports & Strict NIC Isolation
- **One port, one profile**: create multiple `mixed` (HTTP + SOCKS5), `http`, or `socks` listeners on the **代理** (Proxies) page, each with its own outbound (node, proxy group, or direct), domain/IPv4 CIDR routing rules, outbound interface, authentication, and LAN access.
- **No silent fallback**: if a configured outbound fails or its bound network adapter disconnects, Routa disables the affected listener instead of silently falling back to direct or the default adapter, and resumes it when the adapter returns.

### 3. Ready-to-Use Desktop Experience
- **System proxy & proxy modes**: switch between Off / System proxy / TUN and Rule / Global / Direct modes on **首页** (Overview). System proxy and TUN share a managed local Mixed port (default `7881`, configurable under **设置 → 常规**), with no manual listener required.
- **Subscriptions, nodes & proxy groups**: import Clash/mihomo YAML or base64 subscriptions with scheduled updates, update previews, and a fallback download proxy; create HTTP/SOCKS5 nodes via form or batch-import YAML nodes; manage `url-test`, `fallback`, `load-balance`, `select` groups and Tailscale nodes.
- **Observability & alerts**: inspect active connections, routes, and core logs on dedicated **连接** (Connections) and **日志** (Logs) pages; enable periodic **node monitoring** for system notifications on outage.
- **Windows integration**: bundled mihomo core with hot reload and crash recovery; capture-mode-aware tray icons (TUN / System / Off) with quick switching; optional Windows 11 taskbar status bar (live speed values or chart, node, and latency, auto-hidden when space is tight); background auto-updates.

## Common Use Cases

| Use Case | Recommended Setup |
| --- | --- |
| Route specific desktop apps through a node and prevent leaks on failure | Enable rules with fault-blocking on **应用** (Apps) or **进程分流** (Process routing) |
| Assign separate nodes and physical NICs to different browsers or CLI tools | Create dedicated listeners on **代理** (Proxies) bound to each outbound & interface |
| Route general system traffic globally or by domain rules | Pick a default outbound on **首页** (Overview) and enable **系统代理** or **TUN** |

## Install

Download `routa_<version>_x64-setup.exe` from [Releases](https://github.com/c0010c/Routa/releases) and verify it against `SHA256SUMS.txt`. Builds bundle a pinned mihomo core (see [`MIHOMO_VERSION`](src-tauri/binaries/MIHOMO_VERSION)).

Requires the [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (pre-installed on Windows 11 and up-to-date Windows 10). For offline machines without WebView2, use `routa_<version>_x64-offline-setup.exe`. Auto-updates always use the regular installer.

> [!NOTE]
> **Upgrading from an older rule format** clears legacy app routing rules and their hidden listeners/outbounds on first launch without creating a backup. Subscriptions, nodes, and user-created proxies are preserved. Legacy driver registrations are cleaned up only when their image paths belong to Routa.

## Quick Start

1. **Add resources**: import subscriptions or nodes on **订阅** (Subscriptions) or **节点** (Nodes).
2. **Enable System proxy or TUN**: pick a default outbound on **首页** (Overview), enable **系统代理** or **TUN**, and choose **规则** / **全局** / **直连** mode (adjust the managed port and rules under **设置 → 常规**).
3. **Configure app routing**: enable per-app routing and leak protection on **应用** (Apps) or **进程分流** (Process routing).
4. **Create dedicated ports (optional)**: add listeners on **代理** (Proxies) with their own outbound, rules, and NIC; inspect routes and traffic on **连接** (Connections) and **日志** (Logs).

---

<details>
<summary><strong>Process-Routing Component & Leak-Protection Notes</strong></summary>

The `RoutaProcSvc` Windows service hosts mihomo and uses Windows Filtering Platform (WFP) to guard protected apps. The installer requests administrator approval to register the service; if declined, port listeners and the system proxy can still run with a local core, and the component can be enabled later for TUN and app routing.

Uninstalling removes the service as well, and you can also clean up residual block rules or uninstall the component from **设置 → 进程分流** (Settings → Process routing). If uninstallation fails, run the following in an administrator PowerShell, then remove `%ProgramFiles%\Routa\ProcessRouting`:

```powershell
& "$env:ProgramFiles\Routa\ProcessRouting\routa-procsvc.exe" --uninstall
```

Notes:

- **VPN conflict check**: before enabling TUN, Routa checks for a full-tunnel VPN and identifies the conflicting adapter. Split tunnels can coexist; conflicts appearing while TUN is active trigger a warning.
- **TUN DNS mode**: choose Fake-IP (default) or system DNS under **设置 → 网络与内核 → TUN DNS 模式**. Changing it reloads an active TUN. In system DNS mode, the system resolver can see domains queried by protected apps.
- **Path matching & learning**: full-path rules take precedence over executable names. WFP guards confirmed executable paths; for name-based rules, Routa learns paths from live TUN connections. Protected paths can reach loopback and LAN, while public traffic must use TUN.
- **Persistence boundaries**: Windows registers persistent and boot-time filters for protected paths. In Windows Sandbox testing, protected programs remained blocked after forced termination of the core or app, during same-version repair, and after reboot. Continuous protection from power-on through service startup still needs verification, and DNS queries issued by the system DNS service when TUN stops may still reveal domains. See the [Windows acceptance record](ACCEPTANCE.md).

</details>

<details>
<summary><strong>Build from Source & Checks</strong></summary>

Use **Node.js 24**, **pnpm 10**, the **Rust toolchain**, and [Tauri 2 Windows prerequisites](https://tauri.app/start/prerequisites/) (MSVC build tools and WebView2) to match CI.

Prepare dependencies and bundled components:

```powershell
pnpm install --frozen-lockfile
pnpm fetch-mihomo       # Download and verify the pinned core
pnpm build-procsvc      # Build the process-routing service
```

Run or package:

```powershell
pnpm tauri dev          # Development mode
pnpm tauri build        # NSIS installer in src-tauri/target/release/bundle
```

`pnpm tauri build` rebuilds the service and frontend automatically. Before a direct `cargo build --release --features custom-protocol`, run `node scripts/build-procsvc.mjs` and `node scripts/build-frontend.mjs`.

### Checks

```powershell
pnpm typecheck
pnpm test
pnpm build
node --test scripts/build-artifacts.test.mjs scripts/updater-manifest.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
./scripts/test-managed-core.ps1
```

Some Rust tests are ignored by default because they need administrator rights or a real core. To run the real-core integration test:

```powershell
$env:MIHOMO_BIN = (Resolve-Path src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe).Path
$env:NO_PROXY = ''
cargo test --locked --manifest-path src-tauri/Cargo.toml --test e2e_real_core -- --ignored --nocapture
```

Built with Tauri 2 (Rust and tokio), React, TypeScript, Vite, and Semi Design. Frontend/backend bindings are generated with tauri-specta.

</details>

## License

Routa uses the [MIT license](LICENSE). Bundled components retain their own licenses.
