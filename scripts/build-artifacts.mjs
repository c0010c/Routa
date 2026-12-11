import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const serviceExe = join(root, "src-tauri/binaries/routa-procsvc-x86_64-pc-windows-msvc.exe");
export const serviceReceipt = join(root, "src-tauri/binaries/routa-procsvc.build.json");
export const coreExe = join(root, "src-tauri/binaries/mihomo-x86_64-pc-windows-msvc.exe");
export const coreDigest = () => readFileSync(join(root, "src-tauri/procsvc/mihomo.sha256"), "utf8").trim();
export const frontendReceipt = join(root, "dist/routa-frontend.json");
export const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function treeHash(base, inputs, exclude = []) {
  const files = [];
  function visit(path) {
    if (!existsSync(path)) return;
    const rel = relative(base, path).replaceAll("\\", "/");
    if (exclude.includes(rel)) return;
    if (statSync(path).isDirectory()) {
      for (const child of readdirSync(path)) visit(join(path, child));
    } else files.push(path);
  }
  inputs.forEach((input) => visit(join(base, input)));
  const hash = createHash("sha256");
  for (const path of [...new Set(files)].sort()) {
    hash.update(relative(base, path).replaceAll("\\", "/")).update("\0");
    hash.update(readFileSync(path)).update("\0");
  }
  return hash.digest("hex");
}

export const serviceSources = () => treeHash(root, [
  "src-tauri/procsvc", "src-tauri/procsvc-proto", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
  "scripts/build-procsvc.mjs", "scripts/build-artifacts.mjs",
]);
export const frontendSources = () => treeHash(root, [
  "src", "public", "index.html", "package.json", "pnpm-lock.yaml", "vite.config.ts",
  "tsconfig.json", "tsconfig.node.json", "scripts/build-frontend.mjs", "scripts/build-artifacts.mjs",
]);
export function isWindowsTarget(env = process.env, platform = process.platform) {
  const cfgTargetOs = env.CARGO_CFG_TARGET_OS?.trim().toLowerCase();
  if (cfgTargetOs) return cfgTargetOs === "windows";
  const target = env.TARGET?.trim().toLowerCase();
  if (target) return target.includes("-windows-");
  return platform === "win32";
}

export const guiSources = () => treeHash(root, [
  "src-tauri/src", "src-tauri/build.rs", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
  "src-tauri/tauri.conf.json", "src-tauri/tauri.macos.conf.json", "src-tauri/tauri.linux.conf.json",
  "src-tauri/Info.plist", "src-tauri/capabilities", "src-tauri/icons", "src-tauri/nsis", "src-tauri/linux",
]);
export const frontendFiles = () => treeHash(join(root, "dist"), ["."], ["routa-frontend.json"]);
export const protocolVersion = () => Number(readFileSync(join(root, "src-tauri/procsvc-proto/src/lib.rs"), "utf8")
  .match(/pub const PROTO_VERSION:\s*u32\s*=\s*(\d+)/)?.[1]);

export function readBuildInfo(exe) {
  // 老 GUI 不认识此参数时会正常启动；先检查标记，拒绝执行没有信息入口的旧程序。
  if (!readFileSync(exe).includes(Buffer.from("ROUTA_BUILD_INFO_V1"))) {
    throw new Error(`构建信息缺失，请重新构建：${exe}`);
  }
  const info = JSON.parse(execFileSync(exe, ["--build-info"], { encoding: "utf8", timeout: 10000, windowsHide: true }));
  assertMatch(info.format, "ROUTA_BUILD_INFO_V1", "不支持的构建信息格式");
  return info;
}

export function assertMatch(actual, expected, message) {
  if (actual !== expected) throw new Error(message);
}

export function verifyCore() {
  assertMatch(sha256(coreExe), coreDigest(), "mihomo 与服务内置的 SHA-256 不一致，请运行 pnpm fetch-mihomo");
}

export function verifyService({ receiptPath = serviceReceipt, exe = serviceExe, sourceHash = serviceSources(), protocol = protocolVersion() } = {}) {
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  assertMatch(receipt.sourceSha256, sourceHash, "分流服务源码已变化，请先运行 node scripts/build-procsvc.mjs");
  assertMatch(receipt.exeSha256, sha256(exe), "分流服务 EXE 与构建记录不一致，请重新构建分流服务");
  assertMatch(readBuildInfo(exe).protocolVersion, protocol, "分流服务协议版本与 GUI 源码不一致");
  return receipt;
}

export function verifyFrontend() {
  const receipt = JSON.parse(readFileSync(frontendReceipt, "utf8"));
  assertMatch(receipt.sourceSha256, frontendSources(), "前端源码已变化，请先运行 node scripts/build-frontend.mjs");
  assertMatch(receipt.filesSha256, frontendFiles(), "前端产物与构建记录不一致，请重新构建前端");
  return receipt;
}
