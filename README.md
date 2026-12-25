<div align="center">
  <img src="src-tauri/icons/128x128.png" width="72" height="72" alt="Routa Logo" />
  <h1>Routa</h1>
  <p>A cross-platform desktop proxy manager built on <a href="https://github.com/MetaCubeX/mihomo">mihomo</a><br/>Focused on <strong>independent proxy ports with strict NIC isolation</strong> and <strong>cross-platform app &amp; process routing with leak protection</strong>.</p>

  <p>
    <a href="https://github.com/c0010c/Routa/releases"><img src="https://img.shields.io/github/v/release/c0010c/Routa?style=flat-square" alt="Latest Release" /></a>
    <a href="https://github.com/c0010c/Routa/releases"><img src="https://img.shields.io/github/downloads/c0010c/Routa/total?style=flat-square" alt="Downloads" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6?style=flat-square" alt="Platform: Windows | macOS | Linux" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/c0010c/Routa?style=flat-square" alt="MIT License" /></a>
    <a href="https://www.routa.cn"><img src="https://img.shields.io/badge/website-routa.cn-2563EB?style=flat-square" alt="Website" /></a>
  </p>

  <p>
    <strong>English</strong> ·
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="https://www.routa.cn">Website</a> ·
    <a href="https://github.com/c0010c/Routa/releases">Download</a>
  </p>
</div>

> Supports **Windows 10/11 (x64)**, **macOS 12+ (Apple Silicon & Intel)**, and **Linux x86_64 (`.deb` / `.rpm`)**. The UI supports **14 languages** (including RTL layouts for Arabic and Persian) with automatic system-language detection. Note: app/process routing and TUN are available on all three platforms; **system-level leak protection (fault-blocking)** currently supports **Windows (WFP)** and **Linux (eBPF)** (not yet on macOS); the **taskbar status bar** is Windows 11-only.

<p align="center">
  <img src="assets/screenshots/en/overview.png" width="820" alt="Routa Overview" />
</p>
<p align="center">
  <img src="assets/screenshots/en/apps.png" width="405" alt="Apps & Leak Protection" />
  <img src="assets/screenshots/en/listeners.png" width="405" alt="Independent Proxy Ports" />
</p>

## Key Features

### 1. App & Process Routing with Leak Protection (Windows / macOS / Linux)
- **Per-app control**: manage built-in presets (ChatGPT, Antigravity, Claude, Cursor, with cross-platform background catalog hot-updates) and custom programs on the **Apps** page, with independent toggles, card pinning and drag/keyboard reordering, status and search filtering, fault-blocking (leak protection on Windows / Linux), and pre-launch readiness checks for protected apps.
- **Process-level rules**: route programs by full executable path or process name on **Process Rules** to a chosen node or directly, with an optional outbound network interface.
- **On-demand automatic TUN**: no global capture required — enabling the first app or process rule starts managed TUN automatically while unmatched and LAN traffic stays direct; disabling the last rule stops automatic TUN.
- **System-level leak guard (Windows / Linux)**: `RoutaProcSvc` on Windows (via Windows Filtering Platform / WFP) and `routa-procsvc` on Linux (via pure-Rust eBPF with Netlink TCP termination) keep protected programs blocked from direct public access even if the core or UI exits unexpectedly.

### 2. Independent Proxy Ports & Strict NIC Isolation (Windows / macOS / Linux)
- **One port, one profile**: create multiple `mixed` (HTTP + SOCKS5), `http`, or `socks` listeners on the **Proxies** page, each with its own outbound (node, proxy group, or direct), domain/IPv4 CIDR routing rules, outbound interface, authentication, and LAN access.
- **No silent fallback**: if a configured outbound fails or its bound network adapter disconnects, Routa disables the affected listener instead of silently falling back to direct or the default adapter, and resumes it when the adapter returns.

### 3. Ready-to-Use Desktop Experience (Windows / macOS / Linux)
- **System proxy & proxy modes**: switch between Off / System Proxy / TUN and Rule / Global / Direct modes on **Home**. System proxy includes a managed local Mixed port (default `7881`, configurable under **Settings → General**), with no manual listener required.
- **Subscriptions, nodes & proxy groups**: import Clash/mihomo YAML or base64 subscriptions with scheduled updates, update previews, quota/expiry display, and a fallback download proxy; create HTTP/SOCKS5 nodes via form or batch-import YAML nodes; manage `url-test`, `fallback`, `load-balance`, `select` groups and Tailscale nodes.
- **Observability & alerts**: inspect active connections, routes, and core logs on dedicated **Connections** and **Logs** pages; enable periodic **node monitoring** for system notifications on outage.
- **Multi-language UI**: built-in support for 14 languages (English, Simplified/Traditional Chinese, Russian, Persian, Tatar, Indonesian, Arabic, Korean, Turkish, German, Spanish, Japanese, and Portuguese) with automatic system-language detection, RTL layout support for Arabic and Persian, and localized tray menus, taskbar status bar, and notifications (switchable under **Settings → General**).
- **Cross-platform desktop integration**: bundled mihomo core with hot reload and crash recovery; unified custom window titlebar and cross-page filter shortcut (`Ctrl/Cmd+F`); system proxy integration on Windows, macOS (`networksetup`), and Linux (GNOME / KDE Plasma 5 & 6); capture-mode-aware tray icons with quick capture-mode and default-outbound switching/latency testing (Linux tray requires AppIndicator / `StatusNotifierWatcher`); optional Windows 11 taskbar status bar; independent per-platform update channels with background checks, signature verification, and user-confirmed installation.

## Common Use Cases

| Use Case | Platforms | Recommended Setup |
| --- | --- | --- |
| Route specific desktop apps through a node and prevent leaks on failure | All (leak protection on Windows / Linux) | Enable rules on **Apps** or **Process Rules**; turn on fault-blocking on Windows / Linux |
| Assign separate nodes and physical NICs to different browsers or CLI tools | All | Create dedicated listeners on **Proxies** bound to each outbound & interface |
| Route general system traffic globally or by domain rules | All | Pick a default outbound on **Home** and enable **System Proxy** or **TUN** |

## Install

Download the installer for your platform from [Releases](https://github.com/c0010c/Routa/releases) and verify it against `SHA256SUMS.txt`. All builds bundle a pinned mihomo core (see [`MIHOMO_VERSION`](src-tauri/binaries/MIHOMO_VERSION)).

- **Windows 10 / 11 (x64)**: download and run `routa_<version>_x64-setup.exe`. Requires the [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (pre-installed on Windows 11 and up-to-date Windows 10). For offline machines without WebView2, use `routa_<version>_x64-offline-setup.exe` (in-app updates always use the standard installer).
- **macOS 12.0+**: download `Routa_<version>_aarch64.dmg` (Apple Silicon) or `Routa_<version>_x64.dmg` (Intel). Builds are ad-hoc signed; drag Routa into `/Applications` before launching to avoid App Translocation (which disables autostart and in-app updates).
- **Linux (x86_64)**: download `routa_<version>_amd64.deb` (Debian / Ubuntu) or `routa-<version>-1.x86_64.rpm` (Fedora / RHEL). Requires glibc 2.35+ (e.g. Ubuntu 22.04+ / Debian 12+) and WebKitGTK 4.1; system tray requires AppIndicator / `StatusNotifierWatcher`. System-level eBPF leak protection requires Linux kernel 5.11+, cgroup v2, BTF (`/sys/kernel/btf/vmlinux`), and `bpffs` support.

## Quick Start

1. **Add resources**: import subscriptions or nodes on **Subscriptions** or **Nodes**.
2. **Enable System Proxy or TUN**: pick a default outbound on **Home**, enable **System Proxy** or **TUN**, and choose **Rule** / **Global** / **Direct** mode (adjust the managed port and rules under **Settings → General**).
3. **Configure app routing**: enable per-app routing on **Apps** or **Process Rules** (with leak protection available on Windows and Linux).
4. **Create dedicated ports (optional)**: add listeners on **Proxies** with their own outbound, rules, and NIC; inspect routes and traffic on **Connections** and **Logs**.

---

<details>
<summary><strong>Process-Routing Service & Leak-Protection Notes (Windows / Linux / macOS)</strong></summary>

The privileged `routa-procsvc` service hosts mihomo for TUN and enforces system-level leak protection on supported platforms. If the service is not installed yet, port listeners and the system proxy can still run with a local unprivileged core, and the service can be enabled later under **Settings → Process Routing**.

Platform service details and manual uninstallation (prefer cleaning up or uninstalling from **Settings → Process Routing** first):

- **Windows**: runs as the `RoutaProcSvc` service with Windows Filtering Platform (WFP) leak protection. The installer requests administrator approval to register the service, and uninstalling removes it automatically. For manual cleanup, run the following in an administrator PowerShell, then remove `%ProgramFiles%\Routa\ProcessRouting`:
  ```powershell
  & "$env:ProgramFiles\Routa\ProcessRouting\routa-procsvc.exe" --uninstall
  ```
- **Linux**: installed to `/usr/local/libexec/routa-procsvc` as `routa-procsvc.service` (systemd), with a minimal Polkit rule (`/etc/polkit-1/rules.d/60-routa-procsvc.rules`) allowing the owning user to start it without a password. On kernels 5.11+ with cgroup v2, `/sys/kernel/btf/vmlinux`, and `bpffs` support, it enables pure-Rust eBPF leak protection (`fentry` + `SK_STORAGE` + `cgroup_skb/egress`) with `inotify`-based inode refresh across binary upgrades and Netlink TCP termination. Uninstalling the `.deb` / `.rpm` package removes the service automatically; for manual cleanup:
  ```bash
  sudo /usr/local/libexec/routa-procsvc/routa-procsvc --uninstall
  ```
- **macOS**: installed to `/Library/Application Support/Routa/service` as the `/Library/LaunchDaemons/com.routa.procsvc.plist` LaunchDaemon for privileged TUN and app/process routing (system-level leak blocking is not yet supported on macOS). Dragging `Routa.app` to the Trash does not remove the LaunchDaemon; uninstall the service from **Settings → Process Routing** beforehand, or run:
  ```bash
  sudo "/Library/Application Support/Routa/service/routa-procsvc" --uninstall
  ```

Notes:

- **VPN conflict check**: before enabling TUN, Routa checks for a full-tunnel VPN and identifies the conflicting adapter. Split tunnels can coexist; conflicts appearing while TUN is active trigger a warning.
- **TUN DNS mode**: choose Fake-IP (default) or System DNS under **Settings → Network & Core → TUN DNS Mode**. Changing it reloads an active TUN. In System DNS mode, the system resolver can see domains queried by protected apps.
- **Path matching & learning**: full-path rules take precedence over executable names. System-level guards protect confirmed executable paths; for name-based rules, Routa learns paths from live TUN connections. Protected paths can reach loopback and LAN, while public traffic must use TUN.
- **Persistence boundaries**: Windows registers persistent and boot-time filters for protected paths. On Linux, pinned BPF objects under `/sys/fs/bpf/routa` keep blocking across service crashes/restarts, and `routa-procsvc.service` restores persisted blocks after an OS reboot. In Windows Sandbox testing, protected programs remained blocked after forced termination of the core or app, during same-version repair, and after reboot. Continuous protection from power-on through service startup still needs verification, and DNS queries issued by the system DNS service when TUN stops may still reveal domains.
- **Upgrading from legacy Windows app rules**: on Windows, upgrading from an older rule format clears legacy app routing rules and their hidden listeners/outbounds on first launch without creating a backup. Subscriptions, nodes, and user-created proxies are preserved. Legacy driver registrations are cleaned up only when their image paths belong to Routa.

</details>

<details>
<summary><strong>Build from Source & Checks</strong></summary>

Use **Node.js 24**, **pnpm 10**, the **Rust toolchain**, and platform [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) (Windows: MSVC build tools & WebView2; macOS: Xcode Command Line Tools; Linux: `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, `patchelf` — see [`.github/workflows/ci.yml`](.github/workflows/ci.yml) for the exact CI list).

Prepare dependencies and bundled components:

```bash
pnpm install --frozen-lockfile
pnpm prebuild           # Fetch/verify the pinned mihomo core and build routa-procsvc for the current platform
```

You can also run `pnpm fetch-mihomo` and `pnpm build-procsvc` separately.

Run or package:

```bash
pnpm tauri dev          # Development mode
pnpm tauri build        # Bundle installer for the current platform in src-tauri/target/release/bundle
```

`pnpm tauri build` runs `scripts/build-frontend.mjs` automatically; make sure `pnpm prebuild` has been run first. Before a direct `cargo build --release --features custom-protocol`, run `node scripts/build-frontend.mjs` and `pnpm prebuild`.

### Checks

```bash
pnpm typecheck
pnpm test
pnpm build
node --test scripts/build-artifacts.test.mjs scripts/updater-manifest.test.mjs scripts/release-channels.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
```

You can also run `node scripts/verify-build.mjs` on any platform to verify core/service/frontend artifact fingerprints (and `./scripts/test-managed-core.ps1` on Windows). Some Rust tests are ignored by default because they need administrator rights or a real core. To run the real-core integration test (Windows PowerShell example; on macOS/Linux point `MIHOMO_BIN` to `src-tauri/binaries/routa-mihomo-<target-triple>`):

```powershell
$env:MIHOMO_BIN = (Resolve-Path src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe).Path
$env:NO_PROXY = ''
cargo test --locked --manifest-path src-tauri/Cargo.toml --test e2e_real_core -- --ignored --nocapture
```

Built with Tauri 2 (Rust and tokio), React, TypeScript, Vite, and Semi Design. Frontend/backend bindings are generated with tauri-specta.

</details>

## License

Routa uses the [MIT license](LICENSE). Bundled components retain their own licenses.
