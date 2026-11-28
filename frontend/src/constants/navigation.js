// Sidebar navigation and the bug list pages behind it.
//
// Both list pages use the same table (components/CaptureList.jsx):
//   All Bugs          every bug, with status filters (New, AI draft, Reviewed, Approved)
//   Approved Reports  only bugs whose report QA approved
// Bug statuses are explained in constants/statuses.js. Each badge counts exactly what its page lists.

export const LIST_PAGES = {
  bugs: {
    path: '/bugs',
    title: 'All Bugs',
    subtitle: 'Every bug captured with the BugSnap AI extension, newest first. Select a bug to see its evidence and report.',
    heading: 'Bugs',
    statuses: null,
    filters: ['all', 'new', 'ai-draft', 'reviewed', 'approved'],
    empty: {
      title: 'No bugs captured yet',
      text: 'Open the page where the bug happens, click the BugSnap AI extension icon, then Capture and Save. The bug appears here.',
    },
  },
  approved: {
    path: '/approved',
    title: 'Approved Reports',
    subtitle: 'Bug reports approved by QA, ready to export as PDF or JSON, or to create as a FlowPilot Bug.',
    heading: 'Approved reports',
    statuses: ['approved'],
    filters: null,
    empty: {
      title: 'No approved reports yet',
      text: 'Open a bug, generate its AI report, review it, then approve it. Approved reports appear here.',
    },
  },
};

/** Status filters a URL may ask for (?status=…). */
export const STATUS_FILTERS = ['all', 'new', 'pending', 'ai-draft', 'reviewed', 'approved'];

/** Old list addresses, kept working for bookmarks: where each one goes now. */
export const LEGACY_LIST_REDIRECTS = {
  '/captures': '/bugs',
  '/reports': '/bugs?status=pending',
  '/analysis': '/bugs?status=new',
};

export const NAV_SECTIONS = [
  {
    heading: 'Workspace',
    items: [
      { label: 'Dashboard', path: '/', icon: 'dashboard' },
      { label: 'All Bugs', path: LIST_PAGES.bugs.path, icon: 'list', count: (c) => c.total, countLabel: 'bugs' },
      {
        label: 'Approved Reports',
        path: LIST_PAGES.approved.path,
        icon: 'checkCircle',
        count: (c) => c.approved,
        countLabel: 'approved reports',
      },
    ],
  },
  {
    heading: 'Preferences',
    items: [
      { label: 'Settings', path: '/settings', icon: 'settings' },
      { label: 'Help', path: '/help', icon: 'help' },
    ],
  },
];

const ALL_ITEMS = NAV_SECTIONS.flatMap((section) => section.items);
// Pages that list bugs (a bug's details page belongs to the one it was opened from).
const BUG_LIST_PATHS = ['/', ...Object.values(LIST_PAGES).map((page) => page.path)];

/**
 * Which sidebar item is active. A bug's details page (/captures/<id>) belongs to the list it
 * was opened from; opened directly (e.g. from a bookmark), it belongs to All Bugs.
 */
export function activeNavPath(pathname, from) {
  if (pathname.startsWith('/captures/')) {
    return BUG_LIST_PATHS.includes(from) ? from : LIST_PAGES.bugs.path;
  }
  return ALL_ITEMS.find((item) => item.path === pathname)?.path ?? null;
}
