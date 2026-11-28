// Small display helpers shared by pages.

export function formatDateTime(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

// First block of a UUID, e.g. "9db3ef35". Enough to tell captures apart at a glance.
export function shortId(id) {
  return String(id).split('-')[0];
}

export function hostnameOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function describeLanguage(code) {
  if (!code) return '';
  try {
    const name = new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}
