// Collects basic, non-identifying browser information for the bug report.

// Chrome adds fake "GREASE" brands (e.g. "Not A(Brand") to stop sites relying on the list.
const isRealBrand = (brand) => !/not.?a.?brand/i.test(brand);

function pickBrowser(brands = []) {
  const real = brands.filter((entry) => isRealBrand(entry.brand));
  // Prefer the product name (Google Chrome, Microsoft Edge) over the engine name (Chromium).
  return real.find((entry) => entry.brand !== 'Chromium') || real[0] || null;
}

/**
 * Turns Chrome's raw platform version into the version people know.
 * On Windows, Chrome reports an internal number, not "10" or "11":
 * 13 or higher = Windows 11, 1–10 = Windows 10, 0 = Windows 7/8/8.1.
 * @returns {string} e.g. "11", "10", "14.5"
 */
export function formatOsVersion(platform, platformVersion) {
  if (!platformVersion) return '';
  if (platform === 'Windows') {
    const major = Number.parseInt(platformVersion, 10);
    if (Number.isNaN(major)) return '';
    if (major >= 13) return '11';
    if (major >= 1) return '10';
    return '7/8/8.1';
  }
  return platformVersion;
}

/**
 * @param {{ viewport?: { width: number, height: number } | null }} [options]
 */
export async function getEnvironmentInfo({ viewport = null } = {}) {
  const uaData = navigator.userAgentData;
  let browser = pickBrowser(uaData?.brands);
  let osVersion = '';

  // Full version numbers are only available through this async call.
  try {
    const details = await uaData?.getHighEntropyValues(['fullVersionList', 'platformVersion']);
    browser = pickBrowser(details?.fullVersionList) || browser;
    osVersion = details?.platformVersion || '';
  } catch {
    // Not supported: keep the short version.
  }

  const os = uaData?.platform || navigator.platform || 'Unknown';

  return {
    browserName: browser?.brand || 'Unknown browser',
    browserVersion: browser?.version || '',
    os,
    osVersion: formatOsVersion(os, osVersion),
    language: navigator.language || '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    viewport,
    screen: { width: window.screen.width, height: window.screen.height },
    devicePixelRatio: window.devicePixelRatio,
    userAgent: navigator.userAgent,
  };
}
