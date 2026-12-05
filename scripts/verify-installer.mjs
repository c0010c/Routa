// Inspect the built NSIS without launching the installer or registering a service.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  root, assertMatch, coreDigest, guiSources, protocolVersion, readBuildInfo, sha256,
  verifyFrontend, verifyService,
} from "./build-artifacts.mjs";

const { productName, version } = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const release = join(process.env.CARGO_TARGET_DIR || join(root, "src-tauri/target"), "release");
const archive = join(release, "bundle/nsis", `${productName}_${version}_x64-setup.exe`);
const gui = `${productName}.exe`;
const service = "routa-procsvc.exe";
const core = "mihomo.exe";
const webview = "$TEMP/MicrosoftEdgeWebView2RuntimeInstaller.exe";
const expected = [gui, service, core];
if (process.argv.includes("--offline")) expected.push(webview);

const listing = execFileSync("7z", ["l", "-slt", "-ba", "-sccUTF-8", archive], { encoding: "utf8" });
const paths = Array.from(listing.matchAll(/^Path = (.+)$/gm), ([, name]) => name.trimEnd().replaceAll("\\", "/"));
const applicationFiles = paths.filter((name) =>
  !name.startsWith("$PLUGINSDIR/") && name !== "[NSIS].nsi" && name !== "uninstall.exe");
assertMatch(JSON.stringify(applicationFiles.sort()), JSON.stringify([...expected].sort()),
  `安装包文件与预期不符：${applicationFiles.join(", ")}`);
if (paths.some((name) => /windivert|proxybridge/i.test(name))) throw new Error("安装包含有旧分流组件");
execFileSync("7z", ["t", archive], { stdio: "inherit" });

const temporary = mkdtempSync(join(tmpdir(), "routa-installer-"));
try {
  execFileSync("7z", ["x", `-o${temporary}`, archive, gui, service, core]);
  // A clean Windows 10/11 installation provides UCRT, but not the optional Visual C++ runtime.
  const vswhere = join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
  const dumpbin = execFileSync(vswhere, ["-utf8", "-latest", "-products", "*", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-find", "VC\\Tools\\MSVC\\*\\bin\\Hostx64\\x64\\dumpbin.exe"],
    { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  for (const name of [gui, service, core]) {
    const imports = execFileSync(dumpbin, ["/nologo", "/dependents", join(temporary, name)], { encoding: "utf8" });
    const runtime = imports.match(/\b(?:vcruntime|msvcp|vcomp|concrt)\d+[\w]*\.dll\b/i);
    if (runtime) throw new Error(`${name} 需要安装包中未提供的 ${runtime[0]}`);
  }
  const serviceInfo = verifyService({ exe: join(temporary, service) });
  const frontend = verifyFrontend();
  const info = readBuildInfo(join(temporary, gui));
  // Tauri stamps the bundle type into the packaged EXE and restores the standalone EXE.
  const standalone = readFileSync(join(release, gui));
  const marker = "__TAURI_BUNDLE_TYPE_VAR_UNK";
  const offset = standalone.indexOf(marker);
  if (offset < 0) throw new Error("生产 GUI 缺少 Tauri 安装类型标记");
  standalone.write("__TAURI_BUNDLE_TYPE_VAR_NSS", offset, "ascii");
  assertMatch(readFileSync(join(temporary, gui)).equals(standalone), true, "安装包中的 GUI 与本次构建不同");
  assertMatch(sha256(join(temporary, core)), coreDigest(), "安装包中的 mihomo 与固定摘要不一致");
  assertMatch(info.serviceSha256, serviceInfo.exeSha256, "GUI 与安装包内的服务版本不匹配");
  assertMatch(info.frontendSha256, frontend.filesSha256, "GUI 与前端构建记录不匹配");
  assertMatch(info.sourceSha256, guiSources(), "GUI 与当前源码不匹配");
  assertMatch(info.protocolVersion, protocolVersion(), "GUI 与服务的协议版本不同");
  assertMatch(info.customProtocol, true, "GUI 未嵌入生产前端");
  console.log(`${archive}: ${sha256(archive)}\n${expected.join(", ")}\nprotocol ${info.protocolVersion}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
