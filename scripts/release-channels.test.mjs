import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { updateChannels, validateTag } from "./release-channels.mjs";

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
