# 发布流程（维护者）

## 首次启用

先将两个发布工作流和脚本合入默认分支。仓库需要允许 Actions 写入 Release 和 `routa-updates` 分支。配置签名密钥 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，公钥见 `src-tauri/tauri.conf.json`。

首次正式版必须同时发布 Windows、macOS、Linux，版本号高于现有正式版。确认 **Publish update channels** 成功后再部署 `website/site` 并开始分平台发布。无需手动创建清单分支。

## 日常发布

1. 按全局递增顺序更新 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 Cargo 锁文件，提交到待发布分支。允许平台跳过版本。
2. 在 Actions → **Release** → **Run workflow** 选择该分支，默认仅勾选 Windows（如需顺便发 macOS 或 Linux 再额外勾选）。标签由源码版本推导。可填写更新说明，留空时自动生成。推送 `vX.Y.Z` 标签仍会构建全平台，同一版本只使用一种触发方式。
3. 仅勾选部分平台时，工作流会自动从 `downloads.json` 中搬运未构建平台最近一次稳定版的安装包（`.dmg` / `.deb` / `.rpm` / `.exe`，不含 `.sig` 与 `.app.tar.gz`）到本次草稿的 Assets 并纳入 `SHA256SUMS.txt`，同时在 Release 说明末尾自动附上标明各平台版本号的 **Downloads** 下载表。预发布版本（标签含 `-`，如 `v2.0.0-beta.1`）不搬运旧平台稳定包，下载表仅列出本次实际构建的平台。
4. 检查草稿中的安装包、签名、校验文件、`targets.json` 和两份兼容清单。可编辑草稿说明（保留 `routa-downloads` 标记块即可，同步到客户端自动更新弹窗时会自动剔除下载表）。
5. 手动点击 **Publish release**。正式发布后，**Publish update channels** 仅根据 `targets.json` 更新本次新构建平台的 `stable/<target>/latest.json` 与官网 `downloads.json`，未构建平台的自动更新通道保持在原版本不变。草稿和预发布不更新稳定通道。请按版本顺序发布，等上一次同步成功再发布下一版。
6. 验证 `routa-updates` 分支的 `stable/downloads.json` 和对应平台清单。若同步失败，修复原因后在 **Publish update channels** 中输入已发布标签重试。已同步或更低的版本会被拒绝。

## 更新来源

- Tauri 按 `{{target}}` 读取 `stable/windows`、`stable/darwin` 或 `stable/linux` 下的 `latest-proxy.json` 和 `latest.json`。保留 Windows NSIS、macOS 双架构和 Linux DEB/RPM 的独立包匹配。
- 单平台或双平台发布时，旧客户端通过 GitHub Latest 获取的兼容清单继续指向最近一次全平台正式版。旧客户端升级后即可按平台检查。全平台草稿的兼容清单使用建稿时的说明。
- 请保留历史标签、Release 和安装包。不同平台和旧客户端可能仍引用较早版本的文件。
