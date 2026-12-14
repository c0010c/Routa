import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  root,
  treeHash,
  assertMatch,
  isWindowsTarget,
  serviceExe,
  verifyService,
  sha256,
  protocolVersion,
  readBuildInfo,
  resolveTargetTriple,
  serviceSources,
} from "./build-artifacts.mjs";
import { resolveProcsvcBuildArgs } from "./build-procsvc.mjs";
import { parsePrebuildArgs } from "./prebuild.mjs";
import { MIHOMO_TARGETS, MIHOMO_VERSION, defaultTargetTriple } from "./fetch-mihomo.mjs";

test("isWindowsTarget prefers CARGO_CFG_TARGET_OS, then TARGET, then host platform", () => {
  assert.equal(isWindowsTarget({ CARGO_CFG_TARGET_OS: "windows", TARGET: "x86_64-unknown-linux-gnu" }, "linux"), true);
  assert.equal(isWindowsTarget({ CARGO_CFG_TARGET_OS: "linux", TARGET: "x86_64-pc-windows-msvc" }, "win32"), false);
  assert.equal(isWindowsTarget({ CARGO_CFG_TARGET_OS: "macos" }, "win32"), false);
  assert.equal(isWindowsTarget({ TARGET: "x86_64-pc-windows-msvc" }, "linux"), true);
  assert.equal(isWindowsTarget({ TARGET: "aarch64-apple-darwin" }, "win32"), false);
  assert.equal(isWindowsTarget({ TARGET: "x86_64-unknown-linux-gnu" }, "win32"), false);
  assert.equal(isWindowsTarget({}, "win32"), true);
  assert.equal(isWindowsTarget({}, "darwin"), false);
  assert.equal(isWindowsTarget({}, "linux"), false);
});

test("platform Tauri override configs isolate Unix sidecars and never clobber app.windows", () => {
  const base = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
  const macos = JSON.parse(readFileSync(join(root, "src-tauri/tauri.macos.conf.json"), "utf8"));
  const linux = JSON.parse(readFileSync(join(root, "src-tauri/tauri.linux.conf.json"), "utf8"));

  assert.equal(base.build.beforeBuildCommand, "node scripts/build-frontend.mjs");
  assert.deepEqual(base.bundle.externalBin, ["binaries/mihomo", "binaries/routa-procsvc"]);
  assert.deepEqual(macos.bundle.externalBin, ["binaries/routa-mihomo", "binaries/routa-procsvc"]);
  assert.deepEqual(linux.bundle.externalBin, ["binaries/routa-mihomo", "binaries/routa-procsvc"]);
  assert.equal(macos.bundle.macOS.signingIdentity, "-");
  assert.equal(macos.bundle.macOS.minimumSystemVersion, "12.0");
  // RFC 7396 JSON Merge Patch replaces entire arrays; platform overrides must not redefine app.windows.
  assert.equal(macos.app?.windows, undefined);
  assert.equal(linux.app?.windows, undefined);
});

test("fetch-mihomo target table pins exact compatible/arm64 assets and sidecar names", () => {
  assert.equal(defaultTargetTriple("win32", "x64"), "x86_64-pc-windows-msvc");
  assert.equal(defaultTargetTriple("linux", "x64"), "x86_64-unknown-linux-gnu");
  assert.equal(defaultTargetTriple("darwin", "arm64"), "aarch64-apple-darwin");
  assert.equal(defaultTargetTriple("darwin", "x64"), "x86_64-apple-darwin");

  assert.equal(MIHOMO_TARGETS["x86_64-pc-windows-msvc"].outputFile, "mihomo-x86_64-pc-windows-msvc.exe");
  assert.equal(MIHOMO_TARGETS["x86_64-unknown-linux-gnu"].assetName, `mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz`);
  assert.equal(MIHOMO_TARGETS["x86_64-unknown-linux-gnu"].outputFile, "routa-mihomo-x86_64-unknown-linux-gnu");
  assert.equal(MIHOMO_TARGETS["x86_64-apple-darwin"].assetName, `mihomo-darwin-amd64-compatible-${MIHOMO_VERSION}.gz`);
  assert.equal(MIHOMO_TARGETS["x86_64-apple-darwin"].outputFile, "routa-mihomo-x86_64-apple-darwin");
  assert.equal(MIHOMO_TARGETS["aarch64-apple-darwin"].assetName, `mihomo-darwin-arm64-${MIHOMO_VERSION}.gz`);
  assert.equal(MIHOMO_TARGETS["aarch64-apple-darwin"].outputFile, "routa-mihomo-aarch64-apple-darwin");

  for (const [triple, spec] of Object.entries(MIHOMO_TARGETS)) {
    assert.match(spec.archiveSha256, /^[0-9a-f]{64}$/, `${triple} archiveSha256 must be 64 hex chars`);
  }
});

test("source fingerprint catches same-size edits and added files, ignoring generated receipts", () => {
  const dir = mkdtempSync(join(tmpdir(), "routa-build-test-"));
  try {
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested/a.rs"), "old");
    const initial = treeHash(dir, ["."]);
    writeFileSync(join(dir, "nested/a.rs"), "new");
    const modified = treeHash(dir, ["."]);
    assert.notEqual(initial, modified);
    writeFileSync(join(dir, "receipt.json"), "{}");
    assert.equal(treeHash(dir, ["."], ["receipt.json"]), modified);
    writeFileSync(join(dir, "nested/b.rs"), "another input");
    assert.notEqual(treeHash(dir, ["."], ["receipt.json"]), modified);
    assert.throws(() => assertMatch(initial, modified, "stale service"), /stale service/);
    const oldGui = join(dir, "old-routa.exe");
    writeFileSync(oldGui, "old GUI with no informational CLI");
    assert.throws(() => readBuildInfo(oldGui), /构建信息缺失/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("prebuild and build-procsvc enforce explicit CI target and propagate env target to cargo", () => {
  assert.throws(() => parsePrebuildArgs([], { CI: "true" }), /requires an explicit/);
  assert.deepEqual(parsePrebuildArgs(["--target", "x86_64-apple-darwin", "--locked"], { CI: "true" }), {
    targetTriple: "x86_64-apple-darwin",
    cargoExtra: ["--locked"],
  });

  const cross = resolveProcsvcBuildArgs(
    [],
    { CI: "true", TAURI_ENV_TARGET_TRIPLE: "x86_64-apple-darwin" },
    "aarch64-apple-darwin",
  );
  assert.equal(cross.targetTriple, "x86_64-apple-darwin");
  assert.ok(cross.cargoArgs.includes("--locked"));
  const targetIdx = cross.cargoArgs.indexOf("--target");
  assert.ok(targetIdx >= 0 && cross.cargoArgs[targetIdx + 1] === "x86_64-apple-darwin");
  assert.ok(cross.builtExe.endsWith(join("x86_64-apple-darwin", "release", "routa-procsvc")));

  assert.equal(
    resolveTargetTriple({ TAURI_ENV_TARGET_TRIPLE: "x86_64-apple-darwin" }, "darwin", "arm64"),
    "x86_64-apple-darwin",
  );
});

test("service verification works cross-platform and isolates per-target mihomo sha256 files", () => {
  const dir = mkdtempSync(join(tmpdir(), "routa-cross-svc-"));
  const fakeSiblingDigest = join(root, "src-tauri/procsvc/mihomo.fake-sibling-target.sha256");
  try {
    const exe = join(dir, "routa-procsvc-test");
    writeFileSync(exe, "binary payload with ROUTA_BUILD_INFO_V1 marker");
    const receiptPath = join(dir, "receipt.json");
    const proto = protocolVersion();
    const receipt = {
      sourceSha256: "src-1",
      exeSha256: sha256(exe),
      format: "ROUTA_BUILD_INFO_V1",
      protocolVersion: proto,
    };
    writeFileSync(receiptPath, JSON.stringify(receipt));

    const opts = {
      triple: "x86_64-apple-darwin",
      receiptPath,
      exe,
      sourceHash: "src-1",
      protocol: proto,
      canExec: false,
    };
    assert.deepEqual(verifyService(opts), receipt);
    assert.throws(() => verifyService({ ...opts, protocol: proto + 1 }), /协议版本与 GUI 源码不一致/);

    const armHashBefore = serviceSources("aarch64-apple-darwin");
    writeFileSync(fakeSiblingDigest, `${"a".repeat(64)}\n`);
    const armHashAfter = serviceSources("aarch64-apple-darwin");
    assert.equal(armHashBefore, armHashAfter, "sibling target sha256 file must not invalidate other target receipt");
  } finally {
    rmSync(fakeSiblingDigest, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "service verification rejects stale sources, overwritten EXEs, and mismatched protocols",
  { skip: process.platform !== "win32" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "routa-service-test-"));
    try {
      const receiptPath = join(dir, "receipt.json");
      const receipt = { sourceSha256: "current source", exeSha256: sha256(serviceExe) };
      writeFileSync(receiptPath, JSON.stringify(receipt));
      const options = { receiptPath, exe: serviceExe, sourceHash: receipt.sourceSha256, protocol: protocolVersion() };
      assert.deepEqual(verifyService(options), receipt);
      assert.throws(() => verifyService({ ...options, sourceHash: "new protocol source" }), /源码已变化/);
      writeFileSync(receiptPath, JSON.stringify({ ...receipt, exeSha256: "old executable hash" }));
      assert.throws(() => verifyService(options), /EXE 与构建记录不一致/);
      writeFileSync(receiptPath, JSON.stringify(receipt));
      assert.throws(() => verifyService({ ...options, protocol: protocolVersion() + 1 }), /协议版本与 GUI 源码不一致/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
);
