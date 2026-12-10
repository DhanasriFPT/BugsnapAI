// Instant Replay settings: duration, recording profile and excluded domains.
// Stored in chrome.storage.local (this browser only; never sent to the backend).

export const SETTINGS_KEY = 'instantReplaySettings';
export const DURATIONS = [15, 30, 60];

// Recording profiles. Tab capture records rendered pixels; these limits keep CPU,
// memory and file size low. Audio is never recorded.
export const PROFILES = {
  standard: { label: 'Standard: up to 1280×720, 15 fps', maxWidth: 1280, maxHeight: 720, frameRate: 15, videoBitsPerSecond: 1_000_000 },
  low: { label: 'Low: up to 854×480, 10 fps', maxWidth: 854, maxHeight: 480, frameRate: 10, videoBitsPerSecond: 500_000 },
};

export const DEFAULT_SETTINGS = Object.freeze({ durationSeconds: 30, profile: 'standard', excludedDomains: [] });

const MAX_EXCLUDED_DOMAINS = 50;
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Settings read from storage, with anything unknown or invalid replaced by the default. */
export function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    durationSeconds: DURATIONS.includes(value.durationSeconds) ? value.durationSeconds : DEFAULT_SETTINGS.durationSeconds,
    profile: Object.hasOwn(PROFILES, value.profile) ? value.profile : DEFAULT_SETTINGS.profile,
    excludedDomains: Array.isArray(value.excludedDomains)
      ? value.excludedDomains.filter((d) => typeof d === 'string' && DOMAIN_PATTERN.test(d)).slice(0, MAX_EXCLUDED_DOMAINS)
      : [],
  };
}

/**
 * Parses the excluded-domain text box: one domain per line or comma-separated.
 * "https://mail.example.com/inbox" is accepted as "mail.example.com".
 * @returns {{ domains: string[], invalid: string[] }}
 */
export function parseExcludedDomains(text) {
  const domains = [];
  const invalid = [];
  for (const part of String(text || '').split(/[\s,]+/)) {
    const entry = part.trim().toLowerCase();
    if (!entry) continue;
    let host = entry;
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(entry)) {
      try {
        host = new URL(entry).hostname;
      } catch {
        invalid.push(part.trim());
        continue;
      }
    }
    host = host.replace(/^\*\./, '').replace(/\.$/, '');
    if (DOMAIN_PATTERN.test(host)) {
      if (!domains.includes(host)) domains.push(host);
    } else {
      invalid.push(part.trim());
    }
  }
  return { domains: domains.slice(0, MAX_EXCLUDED_DOMAINS), invalid };
}

/** True when the page's host is an excluded domain or one of its subdomains. */
export function isExcludedUrl(url, domains) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

// VP8 first: it needs much less CPU than VP9 for screen content at these sizes.
const MIME_TYPES = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];

/** The first WebM type this browser can record, or null when it can record none. */
export function chooseMimeType(isTypeSupported) {
  return MIME_TYPES.find((type) => {
    try {
      return isTypeSupported(type);
    } catch {
      return false;
    }
  }) ?? null;
}

/**
 * Which recording APIs this browser offers. Instant Replay needs all of them; Chrome 116+
 * has them. Other browsers (Firefox has no tabCapture or offscreen documents) do not.
 */
export function replaySupport(chromeApi) {
  const missing = [];
  if (typeof chromeApi?.tabCapture?.getMediaStreamId !== 'function') missing.push('tab capture');
  if (typeof chromeApi?.offscreen?.createDocument !== 'function') missing.push('offscreen documents');
  return { supported: missing.length === 0, missing };
}

const REPLAY_PERMISSIONS = ['tabCapture', 'offscreen'];

/**
 * Whether Instant Replay can be used, and if not, what the tester should do.
 * Chrome keeps running the OLD manifest and service worker of an unpacked extension until it is
 * reloaded in chrome://extensions, while popup files are read fresh from disk. So when the
 * running manifest lacks the recording permissions, the fix is a reload, not a newer browser.
 * @returns {{ available: true } | { available: false, reason: 'reload' | 'unsupported', label: string, message: string }}
 */
export function replayAvailability(chromeApi) {
  const permissions = chromeApi?.runtime?.getManifest?.().permissions ?? [];
  const missingPermissions = REPLAY_PERMISSIONS.filter((permission) => !permissions.includes(permission));
  if (missingPermissions.length) {
    return {
      available: false,
      reason: 'reload',
      label: 'Reload needed',
      message:
        'BugSnap AI was updated, but Chrome is still running the old version. Open chrome://extensions and click the Reload button on BugSnap AI (the ↻ on its card), then open this popup again. ' +
        'If this message stays, click Remove on BugSnap AI and add the chrome-extension folder again with Load unpacked.',
    };
  }
  const support = replaySupport(chromeApi);
  if (!support.supported) {
    return {
      available: false,
      reason: 'unsupported',
      label: 'Unavailable',
      message: `Instant Replay is not available in this browser (missing: ${support.missing.join(', ')}). It needs Chrome 116 or newer.`,
    };
  }
  return { available: true };
}
