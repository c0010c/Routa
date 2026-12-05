# Routa

English | [简体中文](README.zh-CN.md)

A Windows desktop proxy manager built on [mihomo](https://github.com/MetaCubeX/mihomo). Manage multiple proxy ports, routing rules, and network interfaces without writing YAML.

> Windows x64 only; the application UI is currently in Simplified Chinese.

## Features

- **System proxy and TUN**. Use the Windows system proxy or enable TUN for a default outbound. Independent app rules can start TUN automatically.
- **Independent proxy ports**: create `mixed` (HTTP + SOCKS5), `http`, or `socks` listeners. Configure each port's node, proxy group or direct outbound, network interface, authentication, and LAN access together.
- **Network interface isolation**: when a configured outbound becomes unavailable or its bound adapter disconnects, the affected listener is disabled rather than silently switching to direct or the default adapter. It resumes when the adapter is available again.
- **Per-port routing rules**: match an exact domain, domain suffix, or IPv4 CIDR in order, then proxy, connect directly, or reject. Set the action for unmatched traffic and check sample destinations in the editor.
- **Subscriptions and nodes**: import Clash/mihomo YAML or base64 share-link subscriptions, schedule updates, and select a fallback proxy for subscription downloads. Create HTTP/SOCKS5 nodes with a form or import other mihomo node types from YAML, including batch imports. Search nodes, sort by latency, and organize custom groups.
- **Proxy groups and Tailscale**: use `url-test`, `fallback`, `load-balance`, or `select` groups; manage Tailscale nodes, login state, and exit settings.
- **Process routing**: route a group of programs through a node or directly, with an optional outbound interface. Match by executable name or full path and inspect connections and traffic per rule.
- **Monitoring and diagnostics**: view core and capture status separately, live and total traffic, active connections and their routes, core logs, port conflicts, and component status.
- **Desktop integration**: bundled mihomo core, configuration hot reload, automatic core restart after a crash, Windows startup, optional auto-connect, and a choice of minimizing to the tray or exiting when closing the window.
- **Automatic updates**. NSIS installs download available updates in the background and ask before installing. Routa applies your exit policy when it shuts down for an update.

## Install

Download `routa_<version>_x64-setup.exe` from [Releases](https://github.com/c0010c/Routa/releases) and run it. Verify downloads against `SHA256SUMS.txt` on the corresponding release. Builds bundle mihomo; the source pins its version in [`MIHOMO_VERSION`](src-tauri/binaries/MIHOMO_VERSION).

The [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) is required. Windows 11 and up-to-date Windows 10 already include it; otherwise the regular installer downloads it from Microsoft during setup. For PCs without WebView2 that cannot reach Microsoft, use `routa_<version>_x64-offline-setup.exe` instead: it is much larger because it bundles the WebView2 offline installer. Auto-updates always use the regular installer.

**Upgrading from an older rule format** clears application routing rules and their automatically created hidden listeners and outbounds on first launch. Routa keeps subscriptions, nodes and user-created proxies. It creates no backup. Recreate the app rules you need. The component installer removes legacy driver registrations only when their image paths belong to Routa.

## Quick start

1. Add subscriptions or nodes from **订阅** (Subscriptions) or **节点** (Nodes).
2. Create a proxy on **代理** (Proxies): set its port, outbound node/group/direct connection, and optionally routing rules, network interface, authentication, or LAN access.
3. Point a client at the port, or enable the system proxy in **概览 → 运行概况** (Overview → Runtime summary) with a Mixed listener bound to local IPv4. For TUN, select an available default outbound. A listener is optional.
4. In **进程分流** (Process routing), choose a node or direct routing for the application. Optionally bind an outbound interface. Inspect **概览 → 连接 / 日志** (Overview → Connections / Logs) to check the route.

With system proxy and manual TUN off, proxy ports remain available. The first enabled app rule starts automatic TUN. Unmatched traffic goes directly, as does local network traffic. Disabling the last rule stops automatic TUN. With manual TUN on, unmatched traffic uses your default outbound.

## Process-routing component

The RoutaProcSvc Windows service hosts mihomo and uses Windows Filtering Platform (WFP) to enforce per-application protection. The installer requests administrator approval to register the service. If you decline, port listeners and the system proxy can use a local core. Enable the component later for TUN and app routing.

Uninstalling removes the service as well. If that fails, run this in an administrator PowerShell, then delete the `%ProgramFiles%\Routa\ProcessRouting` folder:

```powershell
& "$env:ProgramFiles\Routa\ProcessRouting\routa-procsvc.exe" --uninstall
```

Notes:

- Before enabling TUN, Routa checks for a full-tunnel VPN and identifies the conflicting adapter. Split tunnels can coexist. A conflict that appears while TUN is running produces a warning.
- Under **设置 → 网络与内核 → TUN DNS 模式** (Settings → Network and core → TUN DNS mode), choose Fake-IP (default) or system DNS. An active TUN reloads the setting. The system resolver can see domains requested by protected apps in system DNS mode.
- Choose **暂停全部应用分流** (Pause all app routing) on the Apps page, the Process routing page, or the tray. An automatic TUN closes. A manually enabled TUN keeps its default outbound. Protected rules stay blocked by default. With exit confirmation enabled, you can release the block for this pause. The choice persists across restarts until you resume the original rules.
- Rules select a node or direct routing with an optional outbound network interface. Full-path rules take precedence over executable names.
- WFP guards confirmed executable paths. For name-based rules, Routa learns paths from live TUN connections. A protected path can reach loopback and local networks. Public traffic must use TUN.
- Windows registers persistent and boot-time filters for protected paths. In Windows Sandbox, a protected program stayed blocked after forced termination of the core or desktop app, during a same-version repair, and after a guest restart. Continuous protection from power-on through service startup still needs verification. If TUN stops, DNS queries sent by the system DNS service can still reveal domains. See the [Windows acceptance record](ACCEPTANCE.md).

## Build from source

Use Node.js 24 and pnpm 10 to match CI, plus the Rust toolchain and [Tauri 2 Windows prerequisites](https://tauri.app/start/prerequisites/) (MSVC build tools and WebView2).

Prepare dependencies and bundled components:

```powershell
pnpm install --frozen-lockfile
pnpm fetch-mihomo       # Download and verify the pinned core
pnpm build-procsvc      # Build the process-routing service
```

Run or package the application:

```powershell
pnpm tauri dev        # Development mode
pnpm tauri build      # NSIS installer in src-tauri/target/release/bundle
```

`pnpm tauri build` rebuilds the service and frontend automatically.

Before a direct `cargo build --release --features custom-protocol`, run `node scripts/build-procsvc.mjs` and `node scripts/build-frontend.mjs`.

### Checks

```powershell
pnpm typecheck
pnpm test
pnpm build
node --test scripts/build-artifacts.test.mjs scripts/updater-manifest.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
```

Some Rust tests are ignored by default because they need administrator rights or a real core. To run the real-core integration test:

```powershell
$env:MIHOMO_BIN = (Resolve-Path src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe).Path
$env:NO_PROXY = ''
cargo test --locked --manifest-path src-tauri/Cargo.toml --test e2e_real_core -- --ignored --nocapture
```

Built with Tauri 2 (Rust and tokio), React, TypeScript, Vite and Semi Design. Frontend/backend bindings are generated with tauri-specta.

## License

Routa uses the [MIT license](LICENSE). Bundled components retain their own licenses.
