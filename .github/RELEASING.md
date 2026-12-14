# 发布流程（维护者）

## 首次启用

先将两个发布工作流和脚本合入默认分支。仓库需要允许 Actions 写入 Release 和 `routa-updates` 分支。配置签名密钥 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，公钥见 `src-tauri/tauri.conf.json`。

首次正式版必须同时发布 Windows、macOS、Linux，版本号高于现有正式版。确认 **Publish update channels** 成功后再部署 `website/site` 并开始分平台发布。无需手动创建清单分支。

## 日常发布

1. 按全局递增顺序更新 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 Cargo 锁文件，提交到待发布分支。允许平台跳过版本。
2. 在 Actions → **Release** → **Run workflow** 选择该分支，仅勾选本次发布的平台。标签由源码版本推导。可填写更新说明，留空时自动生成。推送 `vX.Y.Z` 标签仍会构建全平台，同一版本只使用一种触发方式。
3. 检查草稿中的安装包、签名、校验文件、`targets.json` 和两份兼容清单。可编辑草稿说明，建议写明涉及的平台和各平台跳过版本期间的相关变化。
4. 手动点击 **Publish release**。正式发布后，**Publish update channels** 读取最终说明和签名，一次提交所选平台的清单与官网下载索引。草稿和预发布不更新稳定通道。请按版本顺序发布，等上一次同步成功再发布下一版。
5. 验证 `routa-updates` 分支的 `stable/downloads.json` 和对应平台清单。若同步失败，修复原因后在 **Publish update channels** 中输入已发布标签重试。已同步或更低的版本会被拒绝。

## 更新来源

- Tauri 按 `{{target}}` 读取 `stable/windows`、`stable/darwin` 或 `stable/linux` 下的 `latest-proxy.json` 和 `latest.json`。保留 Windows NSIS、macOS 双架构和 Linux DEB/RPM 的独立包匹配。
- 单平台或双平台发布时，旧客户端通过 GitHub Latest 获取的兼容清单继续指向最近一次全平台正式版。旧客户端升级后即可按平台检查。全平台草稿的兼容清单使用建稿时的说明。
- 请保留历史标签、Release 和安装包。不同平台和旧客户端可能仍引用较早版本的文件。
