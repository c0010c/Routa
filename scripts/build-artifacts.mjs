import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const frontendReceipt = join(root, "dist/routa-frontend.json");
export const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function defaultTargetTriple(platform = process.platform, arch = process.arch) {
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-gnu";
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "darwin" && arch === "x64") return "x86_64-apple-darwin";
  throw new Error(`unsupported host platform/arch: ${platform}/${arch}`);
}

export function resolveTargetTriple(env = process.env, platform = process.platform, arch = process.arch) {
  const explicit = env.TAURI_ENV_TARGET_TRIPLE?.trim() || env.TARGET?.trim();
  if (explicit) return explicit;
  return defaultTargetTriple(platform, arch);
}

export function isWindowsTarget(env = process.env, platform = process.platform) {
  const cfgTargetOs = env.CARGO_CFG_TARGET_OS?.trim().toLowerCase();
  if (cfgTargetOs) return cfgTargetOs === "windows";
  const target = (env.TAURI_ENV_TARGET_TRIPLE || env.TARGET)?.trim().toLowerCase();
  if (target) return target.includes("-windows-");
  return platform === "win32";
}

export function serviceExeFor(triple = resolveTargetTriple()) {
  const ext = triple.includes("-windows-") ? ".exe" : "";
  return join(root, `src-tauri/binaries/routa-procsvc-${triple}${ext}`);
}

export function serviceReceiptFor(triple = resolveTargetTriple()) {
  return join(root, `src-tauri/binaries/routa-procsvc.${triple}.build.json`);
}

export function coreExeFor(triple = resolveTargetTriple()) {
  if (triple.includes("-windows-")) {
    return join(root, `src-tauri/binaries/mihomo-${triple}.exe`);
  }
  return join(root, `src-tauri/binaries/routa-mihomo-${triple}`);
}

export function coreDigestFor(triple = resolveTargetTriple()) {
  const targetFile = join(root, `src-tauri/procsvc/mihomo.${triple}.sha256`);
  if (existsSync(targetFile)) {
    return readFileSync(targetFile, "utf8").trim();
  }
  if (triple.includes("-windows-")) {
    return readFileSync(join(root, "src-tauri/procsvc/mihomo.sha256"), "utf8").trim();
  }
  throw new Error(`缺少 ${targetFile}，请先运行 node scripts/fetch-mihomo.mjs --target ${triple}`);
}

// Default Windows exports preserved for verify-installer.mjs and existing tests.
export const serviceExe = serviceExeFor("x86_64-pc-windows-msvc");
export const serviceReceipt = join(root, "src-tauri/binaries/routa-procsvc.build.json");
export const coreExe = coreExeFor("x86_64-pc-windows-msvc");
export const coreDigest = () => coreDigestFor("x86_64-pc-windows-msvc");

export function treeHash(base, inputs, exclude = []) {
  const skip = typeof exclude === "function" ? exclude : (rel) => exclude.includes(rel);
  const files = [];
  function visit(path) {
    if (!existsSync(path)) return;
    const rel = relative(base, path).replaceAll("\\", "/");
    if (skip(rel)) return;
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

export const serviceSources = (triple = resolveTargetTriple()) =>
  treeHash(
    root,
    [
      "src-tauri/procsvc",
      "src-tauri/procsvc-proto",
      "src-tauri/Cargo.toml",
      "src-tauri/Cargo.lock",
      "scripts/build-procsvc.mjs",
      "scripts/build-artifacts.mjs",
    ],
    (rel) =>
      rel.startsWith("src-tauri/procsvc/mihomo.") &&
      rel.endsWith(".sha256") &&
      rel !== `src-tauri/procsvc/mihomo.${triple}.sha256`,
  );

export const frontendSources = () => treeHash(root, [
  "src", "public", "index.html", "package.json", "pnpm-lock.yaml", "vite.config.ts",
  "tsconfig.json", "tsconfig.node.json", "scripts/build-frontend.mjs", "scripts/build-artifacts.mjs",
]);

export const guiSources = () => treeHash(root, [
  "src-tauri/src", "src-tauri/build.rs", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
  "src-tauri/tauri.conf.json", "src-tauri/tauri.macos.conf.json", "src-tauri/tauri.linux.conf.json",
  "src-tauri/Info.plist", "src-tauri/capabilities", "src-tauri/icons", "src-tauri/nsis", "src-tauri/linux",
]);
export const frontendFiles = () => treeHash(join(root, "dist"), ["."], ["routa-frontend.json"]);
export const protocolVersion = () => Number(readFileSync(join(root, "src-tauri/procsvc-proto/src/lib.rs"), "utf8")
  .match(/pub const PROTO_VERSION:\s*u32\s*=\s*(\d+)/)?.[1]);

export function hasBuildInfoMarker(exe) {
  return readFileSync(exe).includes(Buffer.from("ROUTA_BUILD_INFO_V1"));
}

export function readBuildInfo(exe) {
  // 老 GUI 不认识此参数时会正常启动；先检查标记，拒绝执行没有信息入口的旧程序。
  if (!hasBuildInfoMarker(exe)) {
    throw new Error(`构建信息缺失，请重新构建：${exe}`);
  }
  const info = JSON.parse(execFileSync(exe, ["--build-info"], { encoding: "utf8", timeout: 10000, windowsHide: true }));
  assertMatch(info.format, "ROUTA_BUILD_INFO_V1", "不支持的构建信息格式");
  return info;
}

export function assertMatch(actual, expected, message) {
  if (actual !== expected) throw new Error(message);
}

export function verifyCore({ triple = resolveTargetTriple() } = {}) {
  const exe = coreExeFor(triple);
  if (!existsSync(exe)) {
    throw new Error(`找不到内核二进制 ${exe}，请先运行 node scripts/fetch-mihomo.mjs --target ${triple}`);
  }
  assertMatch(sha256(exe), coreDigestFor(triple), `mihomo (${triple}) 与服务内置的 SHA-256 不一致，请运行 node scripts/fetch-mihomo.mjs --target ${triple}`);
}

export function verifyService({
  triple = resolveTargetTriple(),
  receiptPath,
  exe = serviceExeFor(triple),
  sourceHash = serviceSources(triple),
  protocol = protocolVersion(),
  canExec = triple === defaultTargetTriple(),
} = {}) {
  const resolvedReceipt =
    receiptPath ??
    (existsSync(serviceReceiptFor(triple)) ? serviceReceiptFor(triple) : serviceReceipt);
  if (!existsSync(resolvedReceipt) || !existsSync(exe)) {
    throw new Error(`找不到分流服务构建产物 (${triple})，请先运行 node scripts/build-procsvc.mjs --target ${triple}`);
  }
  const receipt = JSON.parse(readFileSync(resolvedReceipt, "utf8"));
  assertMatch(receipt.sourceSha256, sourceHash, "分流服务源码已变化，请先运行 node scripts/build-procsvc.mjs");
  assertMatch(receipt.exeSha256, sha256(exe), "分流服务 EXE 与构建记录不一致，请重新构建分流服务");
  if (!hasBuildInfoMarker(exe)) {
    throw new Error(`构建信息缺失，请重新构建：${exe}`);
  }
  if (receipt.protocolVersion !== undefined) {
    assertMatch(receipt.protocolVersion, protocol, "分流服务协议版本与 GUI 源码不一致");
  }
  if (canExec) {
    assertMatch(readBuildInfo(exe).protocolVersion, protocol, "分流服务协议版本与 GUI 源码不一致");
  }
  return receipt;
}

export function verifyFrontend() {
  const receipt = JSON.parse(readFileSync(frontendReceipt, "utf8"));
  assertMatch(receipt.sourceSha256, frontendSources(), "前端源码已变化，请先运行 node scripts/build-frontend.mjs");
  assertMatch(receipt.filesSha256, frontendFiles(), "前端产物与构建记录不一致，请重新构建前端");
  return receipt;
}
