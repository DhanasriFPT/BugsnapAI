// CI/CD: what kind of change a push or pull request is.
//
// Rule-based and explainable: every category lists the files or the commit-message prefix that put it
// there. A commit is NOT assumed to be a new feature: "new feature" needs a "feat" commit message, and
// without any message signal the intent stays "unknown" and the confidence is lowered.
// Commit messages are untrusted text: they are only matched against fixed patterns.
// Pure: no git, no database, no AI.

export const CATEGORIES = [
  'new_feature', 'feature_modification', 'bug_fix', 'ui_change', 'api_change', 'database_change',
  'configuration_change', 'documentation_only', 'test_only', 'unknown',
];

export const CATEGORY_LABELS = {
  new_feature: 'New feature',
  feature_modification: 'Feature modification',
  bug_fix: 'Bug fix',
  ui_change: 'UI change',
  api_change: 'API change',
  database_change: 'Database change',
  configuration_change: 'Configuration change',
  documentation_only: 'Documentation-only change',
  test_only: 'Test-only change',
  unknown: 'Unknown change',
};

// Order matters: the first matching kind wins for a file.
const FILE_KINDS = [
  ['docs', [/\.(md|mdx|rst|txt|adoc)$/i, /^docs\//, /(^|\/)(LICENSE|CHANGELOG|README)[^/]*$/i]],
  ['test', [/^tests?\//, /(^|\/)__tests__\//, /\.(spec|test)\.[cm]?[jt]sx?$/, /^test-pages\//, /^qa-reports\//]],
  ['database', [/^backend\/db\//, /\.sql$/i]],
  ['config', [
    /(^|\/)package(-lock)?\.json$/, /(^|\/)(yarn\.lock|pnpm-lock\.yaml)$/, /^\.github\//, /(^|\/)[^/]*\.config\.[cm]?[jt]s$/,
    /(^|\/)\.env\.example$/, /^backend\/config\//, /(^|\/)\.(gitignore|gitattributes|editorconfig|nvmrc|npmrc)$/,
    /^qa\//, /^\.vscode\//, /(^|\/)manifest\.json$/, /(^|\/)Dockerfile$/, /\.ya?ml$/,
  ]],
  ['api', [/^backend\/(routes|controllers|validators|middleware)\//, /^backend\/(app|server)\.js$/]],
  ['ui', [/^frontend\//, /^chrome-extension\//, /\.(jsx|tsx|css|scss|html|svg)$/i]],
  ['logic', [/\.[cm]?[jt]s$/]],
];

/** The kind of one file: docs, test, database, config, api, ui, logic or other. */
export function fileKind(path) {
  for (const [kind, patterns] of FILE_KINDS) if (patterns.some((pattern) => pattern.test(path))) return kind;
  return 'other';
}

// Conventional-commit prefix of a message subject: "feat(scope)!: ...".
const INTENT = /^(feat|feature|fix|bugfix|hotfix|perf|refactor|revert|docs|test|tests|chore|build|ci|style)(\([^)]{0,60}\))?!?:/i;

/** feat | fix | change | docs | test | chore | null, from the subjects of the commits. */
export function intentOf(messages) {
  const found = new Set();
  for (const message of messages) {
    const subject = String(message || '').split('\n')[0].trim();
    const match = INTENT.exec(subject);
    if (!match) continue;
    const word = match[1].toLowerCase();
    if (word === 'feat' || word === 'feature') found.add('feat');
    else if (['fix', 'bugfix', 'hotfix'].includes(word)) found.add('fix');
    else if (['perf', 'refactor', 'revert', 'style'].includes(word)) found.add('change');
    else if (word === 'docs') found.add('docs');
    else if (word === 'test' || word === 'tests') found.add('test');
    else found.add('chore');
  }
  for (const intent of ['feat', 'fix', 'change', 'docs', 'test', 'chore']) if (found.has(intent)) return intent;
  return null;
}

const list = (files, max = 5) => files.slice(0, max).join(', ') + (files.length > max ? ` and ${files.length - max} more` : '');

/**
 * @param {Array<{ path: string, status: string, previousPath?: string }>} files - changed files
 * @param {string[]} messages - commit messages (subjects first); may be empty
 * @returns {{ primary: string, categories: Array<{ category: string, label: string, reason: string, files: string[] }>,
 *             intent: string|null, confidence: 'high'|'medium'|'low', counts: object, testable: boolean, notes: string[] }}
 */
export function classifyChange(files, messages = []) {
  const byKind = {};
  for (const file of files) (byKind[fileKind(file.path)] ||= []).push(file.path);
  const kinds = Object.keys(byKind);
  const intent = intentOf(messages);
  const counts = {
    added: files.filter((f) => f.status === 'added').length,
    modified: files.filter((f) => f.status === 'modified' || f.status === 'type-changed' || f.status === 'listed').length,
    deleted: files.filter((f) => f.status === 'deleted').length,
    renamed: files.filter((f) => f.status === 'renamed' || f.status === 'copied').length,
    total: files.length,
  };
  const categories = [];
  const add = (category, reason, paths = []) => categories.push({ category, label: CATEGORY_LABELS[category], reason, files: paths.slice(0, 50) });
  const notes = [];

  if (!files.length) {
    add('unknown', 'No changed files were found.');
    return { primary: 'unknown', categories, intent, confidence: 'low', counts, testable: false, notes: ['Nothing changed between the compared revisions.'] };
  }
  if (kinds.every((kind) => kind === 'docs')) {
    add('documentation_only', `Only documentation changed: ${list(byKind.docs)}.`, byKind.docs);
    return { primary: 'documentation_only', categories, intent, confidence: 'high', counts, testable: false, notes };
  }
  if (kinds.every((kind) => kind === 'test' || kind === 'docs')) {
    add('test_only', `Only tests${byKind.docs ? ' and documentation' : ''} changed: ${list(byKind.test)}.`, byKind.test);
    return { primary: 'test_only', categories, intent, confidence: 'high', counts, testable: false, notes };
  }

  const source = [...(byKind.api || []), ...(byKind.ui || []), ...(byKind.logic || []), ...(byKind.database || [])];
  const addedSource = files.filter((f) => f.status === 'added' && source.includes(f.path)).map((f) => f.path);
  // Intent from the commit messages, never from the size of the change.
  if (intent === 'feat') {
    if (addedSource.length) add('new_feature', `"feat" commit message and new source files: ${list(addedSource)}.`, addedSource);
    else add('new_feature', '"feat" commit message (no new source files: it may extend an existing feature).', source);
  } else if (intent === 'fix') add('bug_fix', '"fix" commit message.', source);
  else if (source.length && (intent === 'change' || !intent)) {
    add('feature_modification', intent ? 'Refactoring or performance commit message with source changes.' : `Source files changed: ${list(source)}.`, source);
  }
  if (byKind.ui) add('ui_change', `User interface files changed: ${list(byKind.ui)}.`, byKind.ui);
  if (byKind.api) add('api_change', `API routes, controllers or validators changed: ${list(byKind.api)}.`, byKind.api);
  if (byKind.database) add('database_change', `Database files changed: ${list(byKind.database)}.`, byKind.database);
  if (byKind.config) add('configuration_change', `Configuration changed: ${list(byKind.config)}.`, byKind.config);
  if (!categories.length) add('unknown', `No rule matched these files: ${list(byKind.other || files.map((f) => f.path))}.`, byKind.other || []);

  if (!intent) notes.push('The commit messages have no conventional prefix (feat:, fix:, …): the change intent is unknown, so it is not treated as a new feature.');
  if (counts.deleted) notes.push(`${counts.deleted} file(s) deleted: features that used them may be broken or obsolete.`);
  if (counts.renamed) notes.push(`${counts.renamed} file(s) renamed or moved.`);

  // The primary category: what the change is, before where it is.
  const order = ['new_feature', 'bug_fix', 'feature_modification', 'api_change', 'ui_change', 'database_change', 'configuration_change', 'unknown'];
  const primary = order.find((category) => categories.some((c) => c.category === category));
  let confidence = 'medium';
  if (intent && intent !== 'chore') confidence = 'high';
  if (primary === 'unknown' || (!intent && kinds.length > 3)) confidence = 'low';
  const testable = Boolean(source.length || byKind.config?.some((p) => !/^(\.github|qa)\//.test(p)) || byKind.other);
  return { primary, categories, intent, confidence, counts, testable, notes };
}
