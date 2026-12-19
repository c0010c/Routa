import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import {
  buildDownloadsMarkdown,
  getCarryOverAssets,
  stripDownloadsSection,
  updateChannels,
  validateTag,
} from "./release-channels.mjs";

const SCRIPT = fileURLToPath(new URL("./release-channels.mjs", import.meta.url));

const all = ["windows", "darwin", "linux"];
const read = path => JSON.parse(readFileSync(path, "utf8"));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "routa-channels-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function release(version, targets = all) {
    const prefix = `routa_${version}_`;
    const macPrefix = `Routa_${version}_`;
    const bundles = {
      windows: [prefix + "x64-setup.exe", prefix + "x64-offline-setup.exe"],
      darwin: ["aarch64", "x64"].flatMap(a => [macPrefix + a + ".app.tar.gz", macPrefix + a + ".dmg"]),
      linux: [prefix + "amd64.deb", `routa-${version}-1.x86_64.rpm`],
    };
    const names = ["SHA256SUMS.txt", ...targets.flatMap(k => bundles[k])];
    for (const file of names.filter(n => /setup.exe$|gz$|deb$|rpm$/.test(n) && !n.includes("offline"))) {
      names.push(file + ".sig");
      writeFileSync(join(root, file + ".sig"), "signature");
    }
    return { tag: "v" + version, root, targets, signatures: root, repo: "c0010c/Routa",
      assets: names.map(name => ({ name, size: 123 })), notes: "changes", date: "2026-12-14T00:00:00Z" };
  }
  return { root, release };
}

test("all seven platform selections preserve other channels and legacy compatibility", t => {
  for (let mask = 1; mask <= 7; mask++) {
    const { root, release } = fixture(t);
    updateChannels(release("0.10.1"));
    const selected = all.filter((_, i) => mask & (1 << i));
    const plan = release("0.10.2", selected);
    updateChannels({ ...plan, draft: root });
    assert.equal(read(join(root, "latest.json")).version, mask === 7 ? "0.10.2" : "0.10.1");
    assert.equal(read(join(root, "downloads.json")).latest, "v0.10.1");
    updateChannels(plan);
    for (const target of all) {
      const expected = selected.includes(target) ? "0.10.2" : "0.10.1";
      const direct = read(join(root, target, "latest.json"));
      const proxy = read(join(root, target, "latest-proxy.json"));
      assert.equal(direct.version, expected);
      assert.equal(proxy.version, expected);
      assert.equal(Object.keys(direct.platforms).length, 2);
      for (const [key, entry] of Object.entries(direct.platforms)) {
        assert.ok(key.startsWith(target + "-"));
        assert.ok(entry.url.includes("/v" + expected + "/"));
        assert.equal(proxy.platforms[key].url, "https://gh-proxy.org/" + entry.url);
      }
    }
  }
});

test("reject incomplete migration, missing assets, stale versions and prereleases", t => {
  const { root, release } = fixture(t);
  assert.throws(() => updateChannels(release("0.10.1", ["linux"])), /migration/);
  updateChannels(release("0.10.9"));
  const plan = release("0.10.10", ["darwin"]);
  plan.assets.pop();
  assert.throws(() => updateChannels(plan), /sig/);
  assert.throws(() => updateChannels(release("0.10.8")), /must follow/);
  assert.throws(() => updateChannels(release("0.11.0-beta")), /Stable/);
  assert.equal(read(join(root, "downloads.json")).latest, "v0.10.9");
  validateTag("v0.10.10", "v0.10.9");
});

test("website switches version and checksum while retaining each platform's downloads", t => {
  const { root, release } = fixture(t);
  updateChannels(release("0.10.1"));
  updateChannels(release("0.10.2", ["windows"]));
  updateChannels(release("0.10.3", ["darwin"]));
  const source = readFileSync(new URL("../website/site/assets/app.js", import.meta.url), "utf8");
  const version = {}, checksum = {};
  const context = { URL, data: read(join(root, "downloads.json")), document: {
    documentElement: { lang: "en" },
    querySelectorAll: selector => selector === "[data-release-version]" ? [version] :
      selector === "[data-dl-checksum]" ? [checksum] : [],
  }};
  runInNewContext(source.slice(0, source.indexOf("currentEnv = detectEnvironmentSync();")) +
    "applyRelease(parseChannels(data));", context);
  for (const [os, key, tag] of [["windows", "win-standard", "v0.10.2"], ["macos", "mac-x64", "v0.10.3"], ["linux", "linux-rpm", "v0.10.1"]]) {
    const url = runInNewContext(`selectedPlatform = "${os}"; applyPlatformMetadata(); latestRelease.assets["${key}"].url`, context);
    assert.equal(version.textContent, tag);
    assert.ok(checksum.href.endsWith(tag + "/SHA256SUMS.txt"));
    assert.ok(url.includes(tag + "/"));
  }
});

test("windows-only release carries over prior macOS/Linux installers, builds downloads table, and keeps updater channels isolated", t => {
  const { root, release } = fixture(t);
  updateChannels(release("1.9.0"));

  assert.deepEqual(getCarryOverAssets(all, root), []);
  const carryOver = getCarryOverAssets(["windows"], root);
  assert.deepEqual(carryOver, [
    { target: "darwin", tag: "v1.9.0", name: "Routa_1.9.0_aarch64.dmg" },
    { target: "darwin", tag: "v1.9.0", name: "Routa_1.9.0_x64.dmg" },
    { target: "linux", tag: "v1.9.0", name: "routa_1.9.0_amd64.deb" },
    { target: "linux", tag: "v1.9.0", name: "routa-1.9.0-1.x86_64.rpm" },
  ]);

  const winPlan = release("2.0.0", ["windows"]);
  const combinedAssets = [
    ...winPlan.assets,
    ...carryOver.map(({ name }) => ({ name, size: 456 })),
  ];
  const { downloadsMarkdown } = updateChannels({
    ...winPlan,
    assets: combinedAssets,
    draft: root,
  });

  assert.match(downloadsMarkdown, /\| Windows \| `v2\.0\.0` \| \[routa_2\.0\.0_x64-setup\.exe\]\(https:\/\/github\.com\/c0010c\/Routa\/releases\/download\/v2\.0\.0\/routa_2\.0\.0_x64-setup\.exe\)/);
  assert.match(downloadsMarkdown, /\| macOS \| \[`v1\.9\.0`\]\(https:\/\/github\.com\/c0010c\/Routa\/releases\/tag\/v1\.9\.0\) \| \[Routa_1\.9\.0_aarch64\.dmg\]\(https:\/\/github\.com\/c0010c\/Routa\/releases\/download\/v2\.0\.0\/Routa_1\.9\.0_aarch64\.dmg\)/);
  assert.match(downloadsMarkdown, /\| Linux \| \[`v1\.9\.0`\]\(https:\/\/github\.com\/c0010c\/Routa\/releases\/tag\/v1\.9\.0\) \| \[routa_1\.9\.0_amd64\.deb\]\(https:\/\/github\.com\/c0010c\/Routa\/releases\/download\/v2\.0\.0\/routa_1\.9\.0_amd64\.deb\)/);

  const releaseBody = `Windows 2.0 changes\n\n${downloadsMarkdown}\n`;
  assert.equal(stripDownloadsSection(releaseBody), "Windows 2.0 changes");

  updateChannels({
    ...winPlan,
    assets: combinedAssets,
    notes: releaseBody,
  });

  const winManifest = read(join(root, "windows", "latest.json"));
  const macManifest = read(join(root, "darwin", "latest.json"));
  const linuxManifest = read(join(root, "linux", "latest.json"));
  assert.equal(winManifest.version, "2.0.0");
  assert.equal(winManifest.notes, "Windows 2.0 changes");
  assert.equal(macManifest.version, "1.9.0");
  assert.equal(linuxManifest.version, "1.9.0");

  const index = read(join(root, "downloads.json"));
  assert.equal(index.latest, "v2.0.0");
  assert.equal(index.windows.tag_name, "v2.0.0");
  assert.equal(index.macos.tag_name, "v1.9.0");
  assert.equal(index.linux.tag_name, "v1.9.0");
});

test("multi-step partial releases preserve per-platform versions and canonical asset ordering", t => {
  const { root, release } = fixture(t);
  const asciiOrder = plan => ({
    ...plan,
    assets: [...plan.assets].sort((a, b) => a.name.localeCompare(b.name)),
  });

  // 1.9.0 full release (with ASCII-sorted assets as returned by GitHub Release API)
  updateChannels(asciiOrder(release("1.9.0")));
  // 2.0.0 Windows-only release
  updateChannels(asciiOrder(release("2.0.0", ["windows"])));

  // 2.0.1 macOS-only release: carries over Windows 2.0.0 and Linux 1.9.0
  const carryOver = getCarryOverAssets(["darwin"], root, "v2.0.1");
  assert.deepEqual(carryOver, [
    { target: "windows", tag: "v2.0.0", name: "routa_2.0.0_x64-setup.exe" },
    { target: "windows", tag: "v2.0.0", name: "routa_2.0.0_x64-offline-setup.exe" },
    { target: "linux", tag: "v1.9.0", name: "routa_1.9.0_amd64.deb" },
    { target: "linux", tag: "v1.9.0", name: "routa-1.9.0-1.x86_64.rpm" },
  ]);

  const macPlan = release("2.0.1", ["darwin"]);
  const { downloadsMarkdown } = updateChannels({
    ...macPlan,
    assets: [...macPlan.assets, ...carryOver.map(({ name }) => ({ name, size: 456 }))],
    draft: root,
  });

  const winRow = downloadsMarkdown.split("\n").find(l => l.startsWith("| Windows |"));
  const macRow = downloadsMarkdown.split("\n").find(l => l.startsWith("| macOS |"));
  const linuxRow = downloadsMarkdown.split("\n").find(l => l.startsWith("| Linux |"));
  assert.ok(winRow.indexOf("routa_2.0.0_x64-setup.exe") < winRow.indexOf("routa_2.0.0_x64-offline-setup.exe"));
  assert.ok(macRow.indexOf("Routa_2.0.1_aarch64.dmg") < macRow.indexOf("Routa_2.0.1_x64.dmg"));
  assert.ok(linuxRow.indexOf("routa_1.9.0_amd64.deb") < linuxRow.indexOf("routa-1.9.0-1.x86_64.rpm"));
});

test("prerelease skips stable carry-over assets and omits unselected platforms from downloads table", t => {
  const { root, release } = fixture(t);
  updateChannels(release("2.0.0"));

  assert.deepEqual(getCarryOverAssets(["windows"], root, "v2.1.0-beta.1"), []);

  const betaPlan = release("2.1.0-beta.1", ["windows"]);
  const { downloadsMarkdown } = updateChannels({ ...betaPlan, draft: root });
  assert.match(downloadsMarkdown, /\| Windows \| `v2\.1\.0-beta\.1` \|/);
  assert.doesNotMatch(downloadsMarkdown, /\| macOS \|/);
  assert.doesNotMatch(downloadsMarkdown, /\| Linux \|/);
});

test("stripDownloadsSection handles CRLF at end and in the middle of release notes", () => {
  const block = [
    "<!-- routa-downloads:start -->",
    "## Downloads",
    "",
    "| Platform | Version | Assets |",
    "| --- | --- | --- |",
    "| Windows | `v2.0.0` | [setup](https://example.com) |",
    "<!-- routa-downloads:end -->",
  ].join("\r\n");

  const atEnd = `Release summary\r\n\r\n${block}\r\n`;
  assert.equal(stripDownloadsSection(atEnd), "Release summary");
  assert.ok(!stripDownloadsSection(atEnd).includes("\r"));

  const inMiddle = `Before section\r\n\r\n${block}\r\n\r\nAfter section\r\n`;
  assert.equal(stripDownloadsSection(inMiddle), "Before section\n\nAfter section");
  assert.ok(!stripDownloadsSection(inMiddle).includes("\r"));
  assert.doesNotMatch(stripDownloadsSection(inMiddle), /\n{3,}/);
});

test("carry-over filters non-installers and unsafe filenames, and rejects invalid tags or targets", t => {
  const { root } = fixture(t);
  writeFileSync(
    join(root, "downloads.json"),
    JSON.stringify({
      latest: "v1.9.0",
      macos: {
        tag_name: "v1.9.0",
        assets: [
          { name: "Routa_1.9.0_x64.dmg" },
          { name: "Routa_1.9.0_aarch64.dmg" },
          { name: "Routa_1.9.0_aarch64.app.tar.gz" },
          { name: "Routa_1.9.0_aarch64.app.tar.gz.sig" },
          { name: "latest.json" },
          { name: "SHA256SUMS.txt" },
          { name: "../evil.dmg" },
          { name: "bad*.dmg" },
          { name: "has space.dmg" },
        ],
      },
      linux: {
        tag_name: "v1.9.0",
        assets: [
          { name: "routa-1.9.0-1.x86_64.rpm" },
          { name: "routa_1.9.0_amd64.deb" },
          { name: "routa_1.9.0_amd64.deb.sig" },
        ],
      },
    }),
  );

  const items = getCarryOverAssets(["windows"], root, "v2.0.0");
  assert.deepEqual(items, [
    { target: "darwin", tag: "v1.9.0", name: "Routa_1.9.0_aarch64.dmg" },
    { target: "darwin", tag: "v1.9.0", name: "Routa_1.9.0_x64.dmg" },
    { target: "linux", tag: "v1.9.0", name: "routa_1.9.0_amd64.deb" },
    { target: "linux", tag: "v1.9.0", name: "routa-1.9.0-1.x86_64.rpm" },
  ]);

  const md = buildDownloadsMarkdown({
    tag: "v2.0.0",
    targets: ["windows"],
    repo: "c0010c/Routa",
    files: { windows: ["routa_2.0.0_x64-setup.exe"] },
    names: ["routa_2.0.0_x64-setup.exe"],
    root,
  });
  assert.doesNotMatch(md, /app\.tar\.gz|\.sig|latest\.json|evil|bad\*|has space/);

  assert.throws(() => getCarryOverAssets([], root, "v2.0.0"), /Invalid release targets/);
  assert.throws(() => getCarryOverAssets(["windows", "windows"], root, "v2.0.0"), /Invalid release targets/);
  assert.throws(() => getCarryOverAssets(["freebsd"], root, "v2.0.0"), /Invalid release targets/);

  writeFileSync(
    join(root, "downloads.json"),
    JSON.stringify({
      latest: "v1.9.0",
      macos: { tag_name: "v1.9.0-beta.1", assets: [{ name: "Routa_1.9.0_aarch64.dmg" }] },
    }),
  );
  assert.throws(() => getCarryOverAssets(["windows"], root, "v2.0.0"), /Expected stable vX\.Y\.Z/);
});

test("CLI carry-over and draft subcommands work end-to-end and draft is idempotent", t => {
  const work = mkdtempSync(join(tmpdir(), "routa-cli-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const stableRoot = join(work, "channels", "stable");
  mkdirSync(stableRoot, { recursive: true });
  const { root: seedRoot, release } = fixture(t);
  updateChannels(release("1.9.0"));
  // Seed channels/stable from fixture
  mkdirSync(join(stableRoot, "legacy"), { recursive: true });
  writeFileSync(join(stableRoot, "downloads.json"), readFileSync(join(seedRoot, "downloads.json")));
  writeFileSync(join(stableRoot, "legacy", "latest.json"), readFileSync(join(seedRoot, "legacy", "latest.json")));
  writeFileSync(join(stableRoot, "legacy", "latest-proxy.json"), readFileSync(join(seedRoot, "legacy", "latest-proxy.json")));

  const baseEnv = { ...process.env, GITHUB_REPOSITORY: "c0010c/Routa" };

  // carry-over for stable Windows-only release
  const tsv = execFileSync(process.execPath, [SCRIPT, "carry-over"], {
    cwd: work,
    env: { ...baseEnv, TAG: "v2.0.0", TARGETS: "windows" },
    encoding: "utf8",
  });
  assert.equal(
    tsv.trim(),
    [
      "v1.9.0\tRouta_1.9.0_aarch64.dmg",
      "v1.9.0\tRouta_1.9.0_x64.dmg",
      "v1.9.0\trouta_1.9.0_amd64.deb",
      "v1.9.0\trouta-1.9.0-1.x86_64.rpm",
    ].join("\n"),
  );

  // carry-over for prerelease returns empty output
  const betaTsv = execFileSync(process.execPath, [SCRIPT, "carry-over"], {
    cwd: work,
    env: { ...baseEnv, TAG: "v2.1.0-beta.1", TARGETS: "windows" },
    encoding: "utf8",
  });
  assert.equal(betaTsv, "");

  // carry-over with empty TARGETS fails
  assert.throws(() =>
    execFileSync(process.execPath, [SCRIPT, "carry-over"], {
      cwd: work,
      env: { ...baseEnv, TAG: "v2.0.0", TARGETS: "" },
      stdio: "pipe",
    }),
  );

  // draft subcommand writes downloads table and is idempotent when invoked twice
  const assetsDir = join(work, "release-assets");
  mkdirSync(assetsDir, { recursive: true });
  for (const name of [
    "SHA256SUMS.txt",
    "routa_2.0.0_x64-setup.exe",
    "routa_2.0.0_x64-offline-setup.exe",
    "Routa_1.9.0_aarch64.dmg",
    "Routa_1.9.0_x64.dmg",
    "routa_1.9.0_amd64.deb",
    "routa-1.9.0-1.x86_64.rpm",
  ]) {
    writeFileSync(join(assetsDir, name), "");
  }
  writeFileSync(join(assetsDir, "routa_2.0.0_x64-setup.exe.sig"), "SIG_WIN\n");
  writeFileSync(join(work, "release-notes.md"), "Initial notes\r\n");

  const runDraft = () =>
    execFileSync(process.execPath, [SCRIPT, "draft"], {
      cwd: work,
      env: { ...baseEnv, TAG: "v2.0.0", TARGETS: "windows" },
    });

  runDraft();
  const firstNotes = readFileSync(join(work, "release-notes.md"), "utf8");
  assert.match(firstNotes, /^Initial notes\n\n<!-- routa-downloads:start -->/);
  assert.match(firstNotes, /\| Windows \| `v2\.0\.0` \|/);
  assert.match(firstNotes, /\| macOS \| \[`v1\.9\.0`\]/);
  assert.match(firstNotes, /\| Linux \| \[`v1\.9\.0`\]/);

  runDraft();
  const secondNotes = readFileSync(join(work, "release-notes.md"), "utf8");
  assert.equal(secondNotes, firstNotes);
});
