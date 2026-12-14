const RELEASE_API = 'https://raw.githubusercontent.com/c0010c/Routa/refs/heads/routa-updates/stable/downloads.json';
const CACHE_KEY = 'routa_channels_v1';
const CACHE_TTL_MS = 15 * 60 * 1000;

const FALLBACK_VERSION = 'v0.10.0';
const FALLBACK_BASE = `https://github.com/c0010c/Routa/releases/download/${FALLBACK_VERSION}`;
const FALLBACK_ASSETS = {
  'win-standard': `${FALLBACK_BASE}/routa_0.10.0_x64-setup.exe`,
  'win-offline': `${FALLBACK_BASE}/routa_0.10.0_x64-offline-setup.exe`,
  'mac-arm64': `${FALLBACK_BASE}/routa_0.10.0_aarch64.dmg`,
  'mac-x64': `${FALLBACK_BASE}/routa_0.10.0_x64.dmg`,
  'linux-deb': `${FALLBACK_BASE}/routa_0.10.0_amd64.deb`,
  'linux-rpm': `${FALLBACK_BASE}/routa-0.10.0-1.x86_64.rpm`,
};

const ASSET_MATCHERS = {
  'win-standard': (name) => /^routa_[\d.]+_x64-setup\.exe$/i.test(name),
  'win-offline': (name) => /^routa_[\d.]+_x64-offline-setup\.exe$/i.test(name),
  'mac-arm64': (name) => /^routa_[\d.]+_aarch64\.dmg$/i.test(name),
  'mac-x64': (name) => /^routa_[\d.]+_x64\.dmg$/i.test(name),
  'linux-deb': (name) => /^routa_[\d.]+_amd64\.deb$/i.test(name),
  'linux-rpm': (name) => /^routa[_-][\d.]+(?:-\d+)?\.x86_64\.rpm$/i.test(name),
};

const PLATFORM_ICONS = {
  windows: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.5 2.6 7.3 1.8v5.6H1.5V2.6Zm6.6-.9L14.5.8v6.6H8.1V1.7ZM1.5 8.2h5.8v5.6l-5.8-.8V8.2Zm6.6 0h6.4v6.6l-6.4-.9V8.2Z"/></svg>',
  macos: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.6 8.5c0-1.7 1.4-2.5 1.5-2.6-.8-1.2-2.1-1.3-2.5-1.4-1.1-.1-2.1.6-2.6.6-.6 0-1.4-.6-2.3-.6-1.2 0-2.3.7-2.9 1.7-1.2 2.1-.3 5.3.9 7 .6.8 1.3 1.8 2.2 1.7.9 0 1.2-.6 2.3-.6s1.4.6 2.3.6c1 0 1.6-.8 2.2-1.7.7-1 1-2 1-2-.1 0-2.1-.8-2.1-2.7ZM9.9 3.4c.5-.6.8-1.4.7-2.2-.7 0-1.6.5-2.1 1.1-.4.5-.8 1.4-.7 2.2.8.1 1.6-.4 2.1-1.1Z"/></svg>',
  linux: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.75" y="2.5" width="12.5" height="11" rx="2"/><path d="m4.8 6.5 2.2 1.8-2.2 1.8M8.4 10.1h2.8"/></svg>',
};

const IS_EN = (document.documentElement.lang || '').toLowerCase().startsWith('en');

let latestRelease = null;
let selectedPlatform = 'windows';
let currentEnv = null;

function validReleaseAssetUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'github.com' &&
      url.pathname.startsWith('/c0010c/Routa/releases/download/') &&
      !url.username &&
      !url.password &&
      !url.port
    )
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function detectMacArchByWebGL() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || '';
    const r = String(renderer).toLowerCase();
    if (r.includes('apple')) return 'arm64';
    if (r.includes('intel') || r.includes('amd') || r.includes('radeon') || r.includes('nvidia')) return 'x64';
  } catch {
    // Ignore WebGL unavailability
  }
  return null;
}

function detectEnvironmentSync() {
  const override = new URLSearchParams(window.location.search).get('os')?.toLowerCase();
  if (override === 'windows' || override === 'win') {
    return { os: 'windows', arch: 'x64', distro: null };
  }
  if (override === 'macos-arm64' || override === 'mac-arm64' || override === 'macos') {
    return { os: 'macos', arch: 'arm64', distro: null };
  }
  if (override === 'macos-x64' || override === 'mac-x64' || override === 'macos-intel') {
    return { os: 'macos', arch: 'x64', distro: null };
  }
  if (override === 'linux-deb' || override === 'linux') {
    return { os: 'linux', arch: 'x64', distro: override === 'linux-deb' ? 'deb' : null };
  }
  if (override === 'linux-rpm') {
    return { os: 'linux', arch: 'x64', distro: 'rpm' };
  }

  const uaDataPlatform = (navigator.userAgentData?.platform || '').toLowerCase();
  const rawPlatform = (navigator.platform || '').toLowerCase();
  const ua = (navigator.userAgent || '').toLowerCase();

  if (uaDataPlatform.includes('mac') || rawPlatform.includes('mac') || ua.includes('macintosh')) {
    return { os: 'macos', arch: detectMacArchByWebGL(), distro: null };
  }
  if (
    uaDataPlatform.includes('linux') ||
    (rawPlatform.includes('linux') && !ua.includes('android')) ||
    (ua.includes('linux') && !ua.includes('android'))
  ) {
    let distro = null;
    if (/ubuntu|debian|mint|pop!_os|elementary|kali/i.test(ua)) distro = 'deb';
    else if (/fedora|red hat|rhel|centos|rocky|alma|opensuse|suse/i.test(ua)) distro = 'rpm';
    return { os: 'linux', arch: 'x64', distro };
  }
  return { os: 'windows', arch: 'x64', distro: null };
}

async function refineEnvironment(env) {
  if (new URLSearchParams(window.location.search).has('os')) return env;
  if (env.os !== 'macos' || !navigator.userAgentData?.getHighEntropyValues) return env;
  try {
    const hints = await navigator.userAgentData.getHighEntropyValues(['architecture']);
    const arch = String(hints?.architecture || '').toLowerCase();
    if (arch.includes('arm')) return { ...env, arch: 'arm64' };
    if (arch.includes('x86')) return { ...env, arch: 'x64' };
  } catch {
    // Keep sync detection
  }
  return env;
}

function getPrimarySpec(env) {
  if (env.os === 'macos') {
    if (env.arch === 'arm64') {
      return {
        os: 'macos',
        assetKey: 'mac-arm64',
        label: IS_EN ? 'Download macOS (Apple Silicon)' : '下载 macOS Apple Silicon 版',
        secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
      };
    }
    if (env.arch === 'x64') {
      return {
        os: 'macos',
        assetKey: 'mac-x64',
        label: IS_EN ? 'Download macOS (Intel)' : '下载 macOS Intel 版',
        secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
      };
    }
    return {
      os: 'macos',
      assetKey: null,
      label: IS_EN ? 'Download for macOS' : '下载 macOS 版',
      secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
    };
  }

  if (env.os === 'linux') {
    if (env.distro === 'deb') {
      return {
        os: 'linux',
        assetKey: 'linux-deb',
        label: IS_EN ? 'Download Linux (.deb)' : '下载 Linux .deb 版',
        secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
      };
    }
    if (env.distro === 'rpm') {
      return {
        os: 'linux',
        assetKey: 'linux-rpm',
        label: IS_EN ? 'Download Linux (.rpm)' : '下载 Linux .rpm 版',
        secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
      };
    }
    return {
      os: 'linux',
      assetKey: null,
      label: IS_EN ? 'Download Linux (.deb / .rpm)' : '下载 Linux 版 (.deb / .rpm)',
      secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
    };
  }

  return {
    os: 'windows',
    assetKey: 'win-standard',
    label: IS_EN ? 'Download Windows Standard' : '下载 Windows 标准版',
    secondaryLabel: IS_EN ? 'All Platforms & Checksums' : '查看全平台与校验文件',
  };
}

const platformKeys = {
  windows: ['win-standard', 'win-offline'],
  macos: ['mac-arm64', 'mac-x64'],
  linux: ['linux-deb', 'linux-rpm'],
};

function parseRelease(data, keys) {
  if (
    !data ||
    data.draft ||
    data.prerelease ||
    typeof data.tag_name !== 'string' ||
    !/^v?\d+\.\d+\.\d+(?:[.-][\w.-]+)?$/.test(data.tag_name) ||
    !Array.isArray(data.assets)
  ) {
    return null;
  }

  const assets = {};
  for (const key of keys) {
    const match = ASSET_MATCHERS[key];
    const found = data.assets.find(
      (a) => typeof a?.name === 'string' && match(a.name) && validReleaseAssetUrl(a.browser_download_url)
    );
    if (found) {
      assets[key] = {
        url: validReleaseAssetUrl(found.browser_download_url),
        size: Number.isFinite(found.size) ? found.size : null,
      };
    }
  }

  if (keys.some(key => !assets[key])) return null;

  const checksum = data.assets.find(
    (a) => a.name === 'SHA256SUMS.txt' && validReleaseAssetUrl(a.browser_download_url)
  );

  return {
    version: data.tag_name,
    assets,
    checksumUrl: checksum ? validReleaseAssetUrl(checksum.browser_download_url) : null,
  };
}

function parseChannels(data) {
  const channels = {};
  const assets = {};
  for (const [platform, keys] of Object.entries(platformKeys)) {
    const release = parseRelease(data?.[platform], keys);
    if (!release?.checksumUrl) return null;
    channels[platform] = release;
    Object.assign(assets, release.assets);
  }
  return { channels, assets, fetchedAt: Date.now() };
}

function updatePrimaryDownloadButtons(env, release) {
  const spec = getPrimarySpec(env);
  const iconMarkup = PLATFORM_ICONS[spec.os] || '';

  document.querySelectorAll('[data-dl-primary]').forEach((el) => {
    const iconEl = el.querySelector('[data-dl-primary-icon]');
    const labelEl = el.querySelector('[data-dl-primary-label]');
    const sizeEl = el.querySelector('[data-dl-primary-size]');

    if (iconEl) iconEl.innerHTML = iconMarkup;
    if (labelEl) labelEl.textContent = spec.label;
    else el.textContent = spec.label;

    if (spec.assetKey) {
      const url = release?.assets?.[spec.assetKey]?.url || FALLBACK_ASSETS[spec.assetKey];
      const size = release?.assets?.[spec.assetKey]?.size;
      if (url) el.href = url;
      if (sizeEl) sizeEl.textContent = size ? `(${formatSize(size)})` : '';
    } else {
      el.href = el.dataset.downloadSection || '#download';
      if (sizeEl) sizeEl.textContent = '';
    }
  });

  document.querySelectorAll('[data-dl-secondary-label]').forEach((el) => {
    el.textContent = spec.secondaryLabel;
  });

  // Show cross-platform capability notice for non-Windows visitors
  document.querySelectorAll('[data-os-notice]').forEach((el) => {
    el.hidden = env.os === 'windows';
  });

  // Highlight the recommended card inside macOS / Linux panels when arch/distro is detected
  if (env.os === 'macos' && env.arch) {
    const panel = document.querySelector('[data-platform-panel="macos"]');
    panel?.querySelectorAll('.dl-card').forEach((card) => {
      const link = card.querySelector('[data-dl-asset]');
      const isPrimary = link?.dataset.dlAsset === (env.arch === 'x64' ? 'mac-x64' : 'mac-arm64');
      card.classList.toggle('is-primary', isPrimary);
      if (link) {
        link.classList.toggle('btn-primary', isPrimary);
        link.classList.toggle('btn-secondary', !isPrimary);
      }
    });
  }
  if (env.os === 'linux' && env.distro) {
    const panel = document.querySelector('[data-platform-panel="linux"]');
    panel?.querySelectorAll('.dl-card').forEach((card) => {
      const link = card.querySelector('[data-dl-asset]');
      const isPrimary = link?.dataset.dlAsset === (env.distro === 'rpm' ? 'linux-rpm' : 'linux-deb');
      card.classList.toggle('is-primary', isPrimary);
      if (link) {
        link.classList.toggle('btn-primary', isPrimary);
        link.classList.toggle('btn-secondary', !isPrimary);
      }
    });
  }
}

function applyRelease(info) {
  if (!info) return;
  latestRelease = info;

  applyPlatformMetadata();

  for (const [key, asset] of Object.entries(info.assets || {})) {
    if (asset?.url) {
      document.querySelectorAll(`[data-dl-asset="${key}"]`).forEach((el) => {
        el.href = asset.url;
      });
    }
    if (asset?.size) {
      const sizeText = `(${formatSize(asset.size)})`;
      document.querySelectorAll(`[data-size-asset="${key}"]`).forEach((el) => {
        el.textContent = sizeText;
      });
    }
  }

  if (currentEnv) {
    updatePrimaryDownloadButtons(currentEnv, info);
  }
}

function applyPlatformMetadata() {
  const release = latestRelease?.channels[selectedPlatform];
  if (!release) return;
  document.querySelectorAll('[data-release-version]').forEach(el => {
    el.textContent = release.version;
  });
  document.querySelectorAll('[data-dl-checksum]').forEach(el => {
    el.href = release.checksumUrl;
  });
}

function setupPlatformTabs(detectedOs) {
  const tablist = document.querySelector('[data-platform-tabs]');
  if (!tablist) return;

  const tabs = Array.from(tablist.querySelectorAll('[data-platform-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-platform-panel]'));
  if (!tabs.length || !panels.length) return;

  tabs.forEach((tab) => {
    const os = tab.dataset.platformTab;
    const isCurrent = os === detectedOs;
    tab.classList.toggle('is-detected', isCurrent);
    const badge = tab.querySelector('.tab-current-tag');
    if (badge) badge.hidden = !isCurrent;
  });

  function activate(platform, focusTab = false) {
    const valid = tabs.some((t) => t.dataset.platformTab === platform) ? platform : 'windows';
    selectedPlatform = valid;
    applyPlatformMetadata();
    tabs.forEach((tab) => {
      const selected = tab.dataset.platformTab === valid;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.classList.toggle('is-active', selected);
      if (selected && focusTab) tab.focus();
    });
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.platformPanel !== valid;
    });
  }

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activate(tab.dataset.platformTab));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const dir = event.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        activate(next.dataset.platformTab, true);
      }
    });
  });

  activate(detectedOs);
}

function setupHeroShotTabs() {
  const tabs = Array.from(document.querySelectorAll('[data-shot-tab]'));
  const heroImg = document.getElementById('hero-shot-img');
  const heroTrigger = document.getElementById('hero-shot-trigger');
  if (!tabs.length || !heroImg || !heroTrigger) return;

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      if (tab.dataset.shot) {
        heroImg.src = tab.dataset.shot;
        heroImg.alt = tab.dataset.alt || heroImg.alt;
      }
      if (tab.dataset.caption) {
        heroTrigger.dataset.caption = tab.dataset.caption;
      }
    });
  });
}

async function refreshReleaseSilently() {
  const hasReleaseTargets =
    document.querySelector('[data-dl-asset]') ||
    document.querySelector('[data-dl-primary]') ||
    document.querySelector('[data-release-version]');
  if (!hasReleaseTargets) return;

  try {
    const cachedRaw = sessionStorage.getItem(CACHE_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (cached && typeof cached.fetchedAt === 'number' && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        applyRelease(cached);
        return;
      }
    }
  } catch {
    // Ignore storage errors
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(RELEASE_API, {
      signal: controller.signal,
    });
    if (!res.ok) return;
    const parsed = parseChannels(await res.json());
    if (!parsed) return;
    applyRelease(parsed);
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify(parsed));
    } catch {
      // Ignore storage errors
    }
  } catch {
    // Keep static fallback links silently
  } finally {
    clearTimeout(timer);
  }
}

function setupMobileNav() {
  const toggle = document.getElementById('menu-toggle');
  const drawer = document.getElementById('mobile-drawer');
  if (!toggle || !drawer) return;

  function close() {
    drawer.classList.remove('is-open');
    toggle.setAttribute('aria-expanded', 'false');
  }

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = drawer.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  drawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', close);
  });

  document.addEventListener('click', (event) => {
    if (!drawer.contains(event.target) && event.target !== toggle) close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
}

function setupLightbox() {
  const dialog = document.getElementById('shot-lightbox');
  if (!dialog || typeof dialog.showModal !== 'function') return;

  const img = dialog.querySelector('img');
  const caption = dialog.querySelector('.lightbox-caption');
  const closeBtn = dialog.querySelector('.lightbox-close');

  document.querySelectorAll('.shot-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const source = btn.querySelector('img');
      if (!source) return;
      img.src = source.currentSrc || source.src;
      img.alt = source.alt;
      caption.textContent = btn.dataset.caption || source.alt;
      dialog.showModal();
    });
  });

  closeBtn?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

currentEnv = detectEnvironmentSync();
setupMobileNav();
setupHeroShotTabs();
setupLightbox();
setupPlatformTabs(currentEnv.os);
updatePrimaryDownloadButtons(currentEnv, latestRelease);
refineEnvironment(currentEnv).then((refined) => {
  if (refined.arch !== currentEnv.arch || refined.os !== currentEnv.os) {
    currentEnv = refined;
    updatePrimaryDownloadButtons(currentEnv, latestRelease);
  }
});
refreshReleaseSilently();
