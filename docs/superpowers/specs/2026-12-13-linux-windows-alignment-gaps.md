# Linux 版本对标 Windows 基准未对齐问题清单

- **日期**：2026-12-13
- **基准说明**：以 Windows 版本为功能基准，基于 `dev` 分支及当前工作区中的 Linux eBPF 防泄漏门卫与 Netlink 断连改动（`src-tauri/procsvc/src/linux_guard.rs`、`linux_bpf.rs`、`linux_btf.rs`、`linux_tcpkill.rs`）进行梳理。
- **范围排除**：本文档不纳入暂不计划对齐的 Windows 专属桌面特性（任务栏状态栏 `taskbar_status`、通知点击定位 `monitor-focus`、主机在线状态探测 `internet_access()`、冷启动缓存更新原生弹窗 `startup_gate`）。
- **跨平台兼容说明**：部分条目位于 Unix 共享层或跨端前端组件，已在对应条目注明对 macOS 的连带影响与差异化处理方式。

---

## 一、已实现底座但存在遗漏 / Bug 的「半对齐」项

### 1. 托盘菜单「TUN 模式」永久置灰及托盘交互差异
- **现状问题**：
  - `src-tauri/src/tray.rs` 已在 Unix 平台渲染了「TUN 模式」菜单项（`#[cfg(any(windows, unix))]`），但 `build_menu_view` 中的 `can_tun` 仍硬编码了 `cfg!(windows) && ...`，导致 Linux（及 macOS）托盘菜单中的「TUN 模式」始终处于禁用置灰状态，无法从托盘切换 TUN。
  - Linux `libappindicator` 机制下左/右键单击托盘图标均弹出菜单，无法像 Windows 一样左键直接唤起主窗口；原生 GNOME（未安装 AppIndicator 扩展）环境无 `StatusNotifierWatcher`，将自动降级为无托盘且禁用「关闭到托盘」（`src-tauri/src/lib.rs`）。
- **对齐方向**：移除 `can_tun` 中的 `cfg!(windows)` 限制，改按桌面端实际 TUN 可用能力与默认出口状态判定（Linux 与 macOS 同步生效）。

### 2. 添加/编辑应用弹窗隐藏了「浏览」选文件按钮
- **现状问题**：
  - 后端 `pick_exe_file`（`src-tauri/src/apps/commands.rs`）已完整支持 Linux（XDG Desktop Portal / GTK / `.desktop` 解析与图标提取）及 macOS（`osascript` `.app` 选择）。
  - 前端 `src/pages/apps/AppConfigModal.tsx` 中「启动程序」输入框右侧的「浏览」按钮仍被 `{isWin && ...}` 隐藏，且非 Windows 占位符固定写为 macOS 的 `/Applications/App.app`。
- **对齐方向**：对 Linux / macOS 开放「浏览」按钮；按平台区分输入框占位符（Linux 使用 `/usr/bin/app` 或 `/usr/share/applications/app.desktop`，macOS 使用 `/Applications/App.app`），并在回填时兼容 `.desktop` 与 `.app` 包。

### 3. 进程规则大小写敏感策略前后端不一致（Linux 下含大写字母的进程标签无法删除）
- **现状问题**：
  - Linux 文件系统与进程名区分大小写，`src/lib/processRule.ts` 中 `foldProcessKey` 在 Linux 下保留原始大小写（故 `group.key` 含大写字母，如 `Cursor`、`ChatGPT`）。
  - 但 `src/components/RoutingFormParts.tsx`（`ProcessGroupChipPopover` 与 `ProcessEntriesField`）在移除进程标签、取消勾选路径及匹配运行中进程时多处直接调用了 `.toLowerCase()` 与 `group.key` 比较，导致 Linux 下任何含大写字母的进程标签点击 `×` 或「移除」均无法删除。
  - 后端桌面侧 `src-tauri/src/procroute/learn.rs`（`exe_key`）、`src-tauri/src/model/normalize.rs`（`prune_learned`）、`src-tauri/src/model/validate.rs`（`validate_process_routing`、`validate_forbidden_exes`）也无条件使用 `.to_lowercase()`，与服务端 `src-tauri/procsvc/src/reconcile.rs` 和 `src-tauri/src/procroute/tun.rs` 的 Linux 大小写敏感匹配策略冲突。
- **对齐方向**：前后端统一复用平台感知的键折叠函数（Windows / macOS 不区分大小写，Linux 严格区分大小写）。

### 4. 门卫不支持（`guard_state === "Unsupported"`）时误隐藏 TUN DNS 设置与诊断操作
- **现状问题**：
  - 在不支持 eBPF 门卫（如缺少 BTF / cgroup v2 的 Linux 内核，以及当前无门卫实现的 macOS）但支持 TUN 与特权服务的环境中：
    - `src/pages/SettingsPage.tsx` 用 `procStatus.guard_state !== "Unsupported"` 控制「TUN DNS 模式（Fake-IP / 系统 DNS）」行，导致该设置被误隐藏；
    - `src/pages/DiagnosticsPage.tsx` 同样用 `guard_state` 判断，将「TUN 路由冲突」误显示为「当前平台不支持」，并隐藏了特权服务异常时的「启动组件 / 立即修复」按钮。
- **对齐方向**：将上述开关改为依据 `desktop.capabilities.tun` 与 `desktop.capabilities.process_routing` 判断，仅「故障阻断 / 清理残留阻断规则」保留按 `guard_state !== "Unsupported"` 控制（Linux 与 macOS 同步受益）。

---

## 二、特权服务（`procsvc`）与防泄漏门卫对标 Windows WFP 的差距

### 1. 服务停止后不支持免提权自动拉起（`auto_start_service`）
- **现状问题**：
  - Windows 安装服务时向 SCM DACL 授予所属用户 `SERVICE_START` 权限，服务停止时客户端可无感自动拉起（`auto_start_service: true`）。
  - Linux（`src-tauri/src/procroute/platform/unix.rs`）未配置 Polkit 规则，`auto_start_service: false`，服务停止时必须用户手动点击并通过 `pkexec` 弹窗输密码；在未运行 Polkit Authentication Agent 的轻量窗口管理器环境中 `pkexec` 会直接失败。
- **对齐方向**：在 Linux `--install` 时按需部署受限 Polkit 规则（仅允许登记的 `owner_uid` 启动/重启 `routa-procsvc.service`，不允许修改配置或卸载），并在 `pkexec` 缺失 Polkit Agent 时给出明确错误提示（macOS 仍维持 `launchd` `KeepAlive` 常驻与 `osascript` 手动拉起）。

### 2. 开机早期（Boot-time）防泄漏保护边界
- **现状问题**：
  - Windows WFP 同时注册 `PERSISTENT`（BFE 跨重启持久化）与 `BOOTTIME`（内核启动至服务就绪前生效）过滤器。
  - Linux `/sys/fs/bpf/routa` 挂载于内存文件系统 `bpffs`，仅能在服务进程崩溃（`SIGKILL`）期间维持内核阻断；系统重启后 `bpffs` 为空，在 `systemd` 启动 `routa-procsvc.service`（当前为 `Before=network-online.target`）并完成 `state.json` 回落前存在早期时间窗。
- **对齐方向**：将 `routa-procsvc.service` 的 systemd 依赖进一步前移至 `Before=network-pre.target`、`Wants=network-pre.target`、`DefaultDependencies=no`（保留 `After=local-fs.target sys-fs-bpf.mount`），使 eBPF 阻断在网卡拉起前装载就绪，并在文档中明确与 Windows `BOOTTIME` 的边界差异。

### 3. eBPF 加载失败静默降级 `Noop` 导致前端误报 `GuardState::Active`
- **现状问题**：
  - 桌面端 `src-tauri/src/procroute/platform/unix.rs`（`linux_guard_supported`）仅做静态文件存在性检查（内核 `>= 5.11`、`/sys/fs/cgroup/cgroup.controllers`、`/sys/kernel/btf/vmlinux`、`/sys/fs/bpf`）。
  - 若服务端 `LinuxGuard::new` 在解析 BTF 偏移或挂载 `fentry` / `cgroup_skb` 时失败，`src-tauri/procsvc/src/unix_service.rs` 会打印日志并静默退回 `UnixGuard::Noop`，同时 `build_status` 仍返回无错误的伪造规则状态，导致桌面端 `src-tauri/src/procroute/manager.rs` 将防泄漏门卫误判为 `GuardState::Active`（生效中）。
- **对齐方向**：在 `SvcStatus` 协议或服务端状态回报中显式携带门卫真实运行状态与降级原因，当服务端退回 `Noop` 时桌面端应如实展示 `GuardState::Degraded` 或 `GuardState::Unsupported`。

### 4. 服务端校验、精准清理与多语言细节缺失
- **现状问题**（位于 Unix 共享服务 `src-tauri/procsvc/src/unix_service.rs` 与 `core_host.rs`，同时影响 Linux 与 macOS）：
  - **缺少服务端 `validate` 与回落重试**：`unix_service.rs` 处理 `Apply` / `RetryApply` 时未像 Windows `server.rs` 一样校验重复规则 ID、非法路径/进程名、禁止指向 `routa-procsvc`/`routa-mihomo` 自身及守护路径冲突，也缺少回落部分失败时的 2 秒定时重试（`fallback_retry`）。
  - **缺少服务端默认路由冲突二次校验**：`src-tauri/procsvc/src/core_host.rs` 在 `ApplyConfig` 开启 TUN 前仅对 `#[cfg(windows)]` 执行了服务端路由冲突检查。
  - **`CleanupFilters` 语义不一致**：Windows `server.rs` 仅移除**不在当前活跃受保护集合内**的残留持久阻断；`unix_service.rs` 直接执行 `cleanup_all()` 清空全部 eBPF 阻断并删除 `state.json`。
  - **CLI 错误未本地化**：`unix_service.rs` 解析 `--lang` 后丢弃了语言标签（`_lang`），未复用 `locales/*.json` 中的 14 语言 `admin_required` 文案。
- **对齐方向**：将 `server.rs` 中平台无关的 `validate`、`remove_stale_blocks`、`fallback_retry` 及 14 语言错误目录抽离为跨平台共用模块，在 Windows 与 Unix 服务端统一复用。

### 5. 非特权本地内核（未开 TUN 时）缺少父进程强杀连带回收
- **现状问题**：
  - Windows 对桌面端直启的本地 `CoreProcess` 绑定了 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），桌面端崩溃或被强杀时 `mihomo.exe` 立即由内核回收（`src-tauri/src/core/process.rs`）。
  - Linux 仅在 `procsvc` 托管内核（`core_host/job.rs`）中设置了 `PR_SET_PDEATHSIG`，桌面端本地 `CoreProcess` 未设置，Routa 被 `SIGKILL` 后本地 `routa-mihomo` 会继续驻留占用端口，直至下次启动 Routa 时才通过 `mihomo.pid` 清理。
- **对齐方向**：在 Linux `CoreProcess::start` 中通过 `pre_exec` 补充 `prctl(PR_SET_PDEATHSIG, SIGTERM)`（保留 `mihomo.pid` 作为跨线程退出与 macOS 的兜底回收机制）。

---

## 三、安装、更新与卸载生命周期差距

### 1. `.deb` / `.rpm` 卸载脚本遗漏清理 `/sys/fs/bpf/routa` 持久阻断（高风险）
- **现状问题**：
  - `src-tauri/linux/prerm.sh` 与 `src-tauri/linux/preun.sh` 在卸载软件包时仅停用了 `routa-procsvc.service` 并删除 `/usr/local/libexec/routa-procsvc`、`/var/lib/routa-procsvc`、`/run/routa-procsvc`，**未调用 `routa-procsvc --uninstall` 或清理 `/sys/fs/bpf/routa` 下的 pinned eBPF 对象**。
  - 若卸载前存在已生效的「故障阻断」规则，通过 `apt remove` / `dnf remove` 卸载 Routa 后，内核中的 eBPF 阻断仍会持续拦截受保护应用联网，直至系统重启（Windows `src-tauri/nsis/hooks.nsh` 则会在卸载钩子中调用 `--uninstall` 清理持久 WFP 过滤器）。
- **对齐方向**：在 `prerm.sh`（`remove`）与 `preun.sh`（`$1 -eq 0`）中优先调用 `/usr/local/libexec/routa-procsvc/routa-procsvc --uninstall`（并兜底清理 `/sys/fs/bpf/routa`），确保彻底撤除 eBPF links 与 maps。

### 2. 软件包升级不同步特权服务，且应用内更新退出漏发 `Goodbye`
- **现状问题**：
  - **升级后服务必然 `NeedsUpdate`**：Windows NSIS 在 `POSTINSTALL` 钩子自动执行 `--check-install` / `--install` 同步更新特权服务；Linux `.deb` / `.rpm`（`src-tauri/tauri.linux.conf.json`）无 `postinst` 脚本。每次通过包管理器或应用内更新升级 Routa 后，`/usr/local/libexec/routa-procsvc` 下的旧二进制与 `/usr/bin` 下新二进制 SHA-256 不一致，服务立即进入 `ComponentState::NeedsUpdate`，需用户再次触发 `pkexec` 手动更新组件。
  - **应用内更新漏发 `Goodbye`**（同时影响 Linux 与 macOS）：`src-tauri/src/updater/mod.rs` 的 `InstallThenRestart` 分支在退出前手动关闭了系统代理和本地运行时，随后直接调用 `gate.mark_done()` 并 `app.exit(0)`，跳过了 `RunEvent::ExitRequested` 中的 `pr.goodbye()`，导致特权服务将应用内升级重启误判为客户端崩溃（`InterruptionReason::RoutaCrashed`）。
- **对齐方向**：
  - 在 Linux `.deb` / `.rpm` 增加 `postInstallScript`：仅当检测到 `/usr/local/libexec/routa-procsvc/owner.json` 已存在（即用户此前已授权安装过特权服务）时，以 root 身份自动用新包内的二进制刷新特权服务并重启 `routa-procsvc.service`（首次未安装过时不擅自注册服务）。
  - 在 `InstallThenRestart` 调用 `gate.mark_done()` 前显式执行 `pr.goodbye().await`（未送达时回退 `pr.settle_graceful`），对齐 Windows 升级退出语义。

### 3. 打包形态与架构覆盖差距
- **现状问题**：
  - `.github/workflows/release.yml`、`scripts/fetch-mihomo.mjs`、`scripts/build-artifacts.mjs` 目前在 Linux 平台仅支持 `x86_64` 的 `.deb` 与 `.rpm`，尚未覆盖 `aarch64-unknown-linux-gnu`（macOS 已支持 `aarch64` + `x86_64`），也未提供 AppImage / Arch Linux 包或便携归档包（且 `src-tauri/src/updater/mod.rs` 仅在 `/usr/bin` 或 `/usr/local/bin` 安装路径下启用自动更新）。
- **对齐方向**：按需评估补充 `aarch64` Linux 构建目标及非 Debian/RPM 发行版分发方式。

---

## 四、Linux 桌面环境与应用生态适配差距

### 1. 系统代理桌面环境覆盖范围
- **现状问题**：
  - `src-tauri/src/system_proxy.rs`（`detect_linux_driver`）目前支持 GNOME 系（`gsettings org.gnome.system.proxy`）及 KDE Plasma 5/6（`kwriteconfig5/6` + DBus 通知）。
  - 在 XFCE、LXQt、Sway、Hyprland、i3 等无上述配置工具的桌面环境中，开启系统代理会落入 `UnsupportedDriver` 并返回 `UnsupportedOnPlatform`。
- **对齐方向**：对于无统一系统代理注册表的窗口管理器环境，在界面或错误文案中明确引导改用 TUN 模式或独立监听端口。

### 2. Linux 应用包装方式与沙箱形态适配（Wrapper 脚本 / Flatpak / Snap / AppImage / CLI）
- **现状问题**：
  - **Shell / 语言运行时包装脚本与 CLI 工具**：Linux 下部分桌面包（如 `/usr/bin/cursor`、`/usr/bin/antigravity`）是 Shell 包装脚本而非符号链接，实际运行进程位于 `/usr/share/...`；`src-tauri/src/apps/detect.rs`（`LaunchTarget::matching_pids`）仅按 `canonicalize(exec)` 匹配 `/proc/<pid>/exe`，会导致「运行中」状态与窗口置前失配。内置 `presets/ai-apps.json` 中的 `codex` / `claude` 在 Linux 下多为 Node/CLI 程序（真实进程映像可能为 `node`，且点击「启动」时因无终端宿主、stdio 重定向至 `/dev/null` 而直接退出）。
  - **Flatpak `.desktop` 误识别**：`parse_desktop_exec_program` 解析 Flatpak 导出的 `.desktop`（`Exec=/usr/bin/flatpak run ... com.example.App`）时会将 `/usr/bin/flatpak` 提取为目标可执行文件，导致规则误作用于所有 Flatpak 应用。
  - **AppImage 动态 FUSE 挂载**：AppImage 每次启动挂载至随机临时目录 `/tmp/.mount_<App>XXXXXX/...`，路径与内核 `(s_dev, i_ino)` 每次均会变化，无法使用路径规则或基于 inode 的 eBPF 持久阻断跨启动守护。
  - **Snap 版本目录变更**：Snap 应用 `/proc/<pid>/exe` 解析后位于 `/snap/<app>/<revision>/...`，包升级后 `<revision>` 改变，目前 `UnixBackend::watch_package_updates` 返回 `None`（`src-tauri/src/procroute/platform/unix.rs`），无类似 Windows MSIX 的路径自动迁移。
- **对齐方向**：
  - 解析 `.desktop` 时识别 `flatpak run` / `snap run` 包装命令（对不支持按独立二进制区分的沙箱启动器给出明确提示或解析真实二进制路径）；
  - 运行态与窗口匹配补充结合 `StartupWMClass` / 应用配置中的 `processes` 进程名集合；
  - 对纯 CLI 工具禁用无终端直接启动或调用系统终端模拟器打开；
  - 评估 Snap `/snap/<app>/current/...` 修订目录更新时的已学习路径同步。

### 3. Wayland 主流桌面（GNOME / KDE）窗口置前能力受限
- **现状问题**：
  - `src-tauri/src/apps/launch.rs` 在 X11 下通过 `_NET_ACTIVE_WINDOW` 通用置前，但在 Wayland 下 `focus_wayland_compositor` 仅实现了 Sway（`swaymsg`）、Hyprland（`hyprctl`）、Niri（`niri`）三种合成器 IPC。
  - 在主流 GNOME Wayland（Mutter）与 KDE Plasma Wayland（KWin）下会回退至 `org.freedesktop.Application.Activate` 或 `gtk-launch`，且未从当前前台窗口签发有效的 `XDG_ACTIVATION_TOKEN`，非 `DBusActivatable` 应用可能仅触发系统“窗口已就绪”提示或额外打开新窗口。
- **对齐方向**：补充 KDE KWin 脚本/DBus 激活或通过 Wayland `xdg_activation_v1` / GTK 窗口上下文签发激活令牌后再调用应用激活接口。

### 4. 网卡枚举与 VPN 路由冲突判定颗粒度
- **现状问题**：
  - `src-tauri/src/netif.rs` 在 Linux 下硬编码过滤了所有 `tun*` / `tap*` 前缀接口（导致用户无法将第三方分流 `tun0` 选为监听器/进程规则的出站绑定网卡），`description` 恒为空字符串，且 `is_up` 仅按是否存在可路由 IP 推断而未校验内核 `IFF_UP | IFF_RUNNING` 标志。
  - `linux_route_conflicts` 遇到单条 `0.0.0.0/1` 或 `::/1` 路由（或任意策略路由表中的 `default`）即判定冲突，且未校验冲突网卡是否处于 `UP` 状态；而 Windows `src-tauri/procsvc-proto/src/netroute.rs` 要求同一网卡同时接管 `0/1` + `128/1`（或 `/0`）且网卡 `IfOperStatusUp` 才判定为全流量 VPN 冲突。
- **对齐方向**：仅排除 Routa 自身的 `RoutaTun`（保留具备可路由地址的其他虚拟网卡供出站绑定），补充 `IFF_UP` 状态校验，并将 Linux（及 macOS）的 `/1` 拆分路由冲突判定对齐为 `0/1` + `128/1` 成对匹配。
