// Feature Analyzer: works out what a set of changed files affects, from the source code alone.
//
//   modules       each changed file's module, plus modules that import changed code
//   relatedApis   Express routes whose route file or controller is affected
//   uiPages       React pages (and their URLs) that use affected code
//   relatedTests  existing tests that import affected code or call an affected API/page
//   risk          an estimate (low/medium/high) with the reasons behind it
//
// It is static analysis of import statements and route definitions: facts about the code,
// not about the intended behaviour. People confirm the requirements separately.
// File contents are only read here; nothing is executed and nothing is sent anywhere.
import path from 'node:path';

const SOURCE_FILE = /\.(m?js|jsx|ts|tsx)$/;
const IMPORT_PATTERNS = [
  /\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
];

const posix = (filePath) => filePath.split(path.sep).join('/');

/** Relative imports of one file, resolved to repository paths. */
export function extractImports(fromPath, source, knownFiles) {
  const found = new Set();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), specifier));
      const candidates = [base, `${base}.js`, `${base}.jsx`, `${base}.ts`, `${base}.tsx`, `${base}/index.js`];
      const resolved = candidates.find((candidate) => knownFiles.has(candidate));
      if (resolved) found.add(resolved);
    }
  }
  return [...found];
}

/** Module label for a repository path. */
export function moduleOf(filePath) {
  const parts = filePath.split('/');
  const name = path.posix.basename(filePath).replace(/\.[^.]+$/, '');
  if (filePath.startsWith('backend/db/migrations/')) return 'Database · migrations';
  if (parts[0] === 'backend') {
    if (parts.length === 2) return `Backend · ${name}`;
    return `Backend · ${parts[1]}/${name}`;
  }
  if (parts[0] === 'frontend' && parts[1] === 'src') {
    if (parts.length === 3) return `Frontend · ${name}`;
    return `Frontend · ${parts[2]}/${name}`;
  }
  if (parts[0] === 'frontend') return 'Frontend · build configuration';
  if (parts[0] === 'chrome-extension') return parts.length > 2 ? `Chrome extension · ${parts[1]}` : 'Chrome extension · manifest';
  if (parts[0] === 'tests') return parts.length > 2 ? `Tests · ${parts[1]}` : 'Tests · setup';
  if (/\.md$/i.test(filePath)) return 'Documentation';
  if (parts.length === 1) return 'Project configuration';
  return parts[0];
}

/** Reverse import graph: file → files that import it. */
function buildImporters(files, readFile) {
  const knownFiles = new Set(files);
  const importers = new Map();
  for (const file of files) {
    if (!SOURCE_FILE.test(file) || file.includes('node_modules/')) continue;
    const source = readFile(file);
    if (!source) continue;
    for (const imported of extractImports(file, source, knownFiles)) {
      if (!importers.has(imported)) importers.set(imported, new Set());
      importers.get(imported).add(file);
    }
  }
  return importers;
}

/** Every file that (directly or indirectly) imports one of `start`, within the same app folder. */
function dependentsOf(start, importers) {
  const app = (file) => file.split('/')[0];
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length) {
    const file = queue.shift();
    for (const importer of importers.get(file) || []) {
      if (seen.has(importer) || app(importer) !== app(file) || importer.startsWith('tests/')) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return seen;
}

/** Express routes of the backend: [{ method, path, handler, routeFile, controllerFile }]. */
export function parseExpressRoutes(files, readFile) {
  const indexFile = 'backend/routes/index.js';
  const index = readFile(indexFile);
  if (!index) return [];
  const knownFiles = new Set(files);
  const importNames = new Map();
  for (const match of index.matchAll(/import\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]/g)) {
    const resolved = extractImports(indexFile, `import x from '${match[2]}'`, knownFiles)[0];
    if (resolved) importNames.set(match[1], resolved);
  }

  const routes = [];
  for (const mount of index.matchAll(/router\.use\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)\s*\)/g)) {
    const routeFile = importNames.get(mount[2]);
    const source = routeFile && readFile(routeFile);
    if (!source) continue;
    // handler name → controller file it was imported from
    const handlerFiles = new Map();
    for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
      const resolved = extractImports(routeFile, `import x from '${match[2]}'`, knownFiles)[0];
      for (const name of match[1].split(',').map((part) => part.trim().split(/\s+as\s+/).pop()).filter(Boolean)) {
        handlerFiles.set(name, resolved);
      }
    }
    for (const route of source.matchAll(/router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]\s*,\s*(?:[\w.]+\s*,\s*)*(\w+)\s*\)/g)) {
      const subPath = route[2] === '/' ? '' : route[2];
      routes.push({
        method: route[1].toUpperCase(),
        path: `/api${mount[1]}${subPath}`,
        handler: route[3],
        routeFile,
        controllerFile: handlerFiles.get(route[3]) || null,
      });
    }
  }
  return routes;
}

/** React Router pages: [{ path, component, file }] from frontend/src/App.jsx. */
export function parseUiRoutes(files, readFile) {
  const appFile = 'frontend/src/App.jsx';
  const source = readFile(appFile);
  if (!source) return [];
  const knownFiles = new Set(files);
  const componentFiles = new Map();
  for (const match of source.matchAll(/import\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]/g)) {
    const resolved = extractImports(appFile, `import x from '${match[2]}'`, knownFiles)[0];
    if (resolved) componentFiles.set(match[1], resolved);
  }
  const routes = [];
  for (const match of source.matchAll(/<Route\s+path=["']([^"']+)["'][^>]*?element=\{\s*<(\w+)/g)) {
    if (match[1] === '*') continue;
    routes.push({ path: match[1], component: match[2], file: componentFiles.get(match[2]) || null });
  }
  return routes;
}

// Static start of a route ("/api/captures/:id/report" → "/api/captures"), for searching tests.
const staticPrefix = (routePath) => routePath.split('/:')[0].replace(/\/$/, '') || routePath;

const RISKY_PATHS = [
  [/^backend\/db\/migrations\//, 'high', 'Changes the database schema (migration).'],
  [/(^|\/)(auth|security|redact|crypto|tokenCrypto|oauth)[^/]*\.(js|jsx|ts)$/i, 'high', 'Touches security-sensitive code (authentication, tokens or redaction).'],
  [/^backend\/validators\//, 'medium', 'Changes input validation rules.'],
  [/^backend\/(services|repositories)\/|^backend\/db\/(?!migrations\/)/, 'medium', 'Changes backend business logic or data access.'],
  [/^chrome-extension\/manifest\.json$/, 'high', 'Changes the Chrome extension permissions or manifest.'],
  [/^backend\/(jira|flowpilot)\//, 'medium', 'Changes an external integration (Jira / FlowPilot).'],
  [/^backend\/ai\//, 'medium', 'Changes what is sent to, or accepted from, the AI.'],
];
const LEVELS = ['low', 'medium', 'high', 'critical'];
const higher = (a, b) => (LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b);

/** Risk estimate from the changed files. Never "critical": only a person sets that. */
export function estimateRisk(changedFiles, relatedApis) {
  const reasons = [];
  let level = 'low';
  const raise = (to, reason) => {
    level = higher(level, to);
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  for (const file of changedFiles) {
    for (const [pattern, to, reason] of RISKY_PATHS) {
      if (pattern.test(file.path)) raise(to, reason);
    }
  }
  const lines = changedFiles.reduce((sum, file) => sum + (file.additions || 0) + (file.deletions || 0), 0);
  const sourceFiles = changedFiles.filter((file) => !file.path.startsWith('tests/') && !/\.md$/i.test(file.path));
  if (sourceFiles.length > 15 || lines > 800) raise('high', `Large change: ${changedFiles.length} files, ${lines} lines.`);
  else if (sourceFiles.length > 5 || lines > 200) raise('medium', `Medium-sized change: ${changedFiles.length} files, ${lines} lines.`);
  if (relatedApis.length > 0) raise('medium', `Affects ${relatedApis.length} API endpoint${relatedApis.length === 1 ? '' : 's'}.`);
  if (sourceFiles.length === 0 && changedFiles.length > 0) {
    reasons.push('Only tests or documentation changed.');
  }
  if (reasons.length === 0) reasons.push('Small change with no sensitive areas detected.');
  return { level, reasons };
}

/**
 * Analyses the impact of changed files.
 * @param {Array<{ path: string, status: string, additions?: number|null, deletions?: number|null }>} changedFiles
 * @param {{ files: string[], readFile: (path: string) => string|null }} repo
 */
export function analyzeImpact(changedFiles, { files, readFile }) {
  const repoFiles = files.map(posix);
  const changedPaths = changedFiles.map((file) => posix(file.path));
  const importers = buildImporters(repoFiles, readFile);
  const affected = dependentsOf(changedPaths.filter((file) => !file.startsWith('tests/')), importers);

  // Modules: changed ones first, then the ones that depend on changed code.
  const modules = [];
  const seenModules = new Set();
  const addModule = (name, kind) => {
    if (seenModules.has(name)) return;
    seenModules.add(name);
    modules.push({ name, kind });
  };
  changedPaths.forEach((file) => addModule(moduleOf(file), 'changed'));
  [...affected].filter((file) => !changedPaths.includes(file)).sort().forEach((file) => addModule(moduleOf(file), 'dependent'));

  // APIs whose route file or controller is affected.
  const routes = parseExpressRoutes(repoFiles, readFile);
  const relatedApis = routes
    .filter((route) => affected.has(route.routeFile) || (route.controllerFile && affected.has(route.controllerFile)))
    .map((route) => `${route.method} ${route.path}`);

  // UI pages that use affected code.
  const uiRoutes = parseUiRoutes(repoFiles, readFile);
  const uiPages = uiRoutes
    .filter((route) => route.file && affected.has(route.file))
    .map((route) => ({ path: route.path, component: route.component }));
  uiPages.forEach((page) => addModule(`Frontend page · ${page.path} (${page.component})`, 'dependent'));

  // Existing tests: they import affected code, call an affected API, open an affected page,
  // or were changed themselves.
  const apiPrefixes = [...new Set(routes
    .filter((route) => relatedApis.includes(`${route.method} ${route.path}`))
    .map((route) => staticPrefix(route.path)))];
  const pagePaths = [...new Set(uiPages.map((page) => staticPrefix(page.path)).filter((p) => p !== '/'))];
  const testFiles = repoFiles.filter((file) => file.startsWith('tests/') && /\.spec\.(m?js|ts)$/.test(file));
  const knownFiles = new Set(repoFiles);
  const relatedTests = testFiles.filter((file) => {
    if (changedPaths.includes(file)) return true;
    const source = readFile(file);
    if (!source) return false;
    if (extractImports(file, source, knownFiles).some((imported) => affected.has(imported))) return true;
    if (apiPrefixes.some((prefix) => source.includes(`'${prefix}`) || source.includes(`\`${prefix}`) || source.includes(`"${prefix}`))) return true;
    return pagePaths.some((pagePath) => new RegExp(`goto\\(\\s*['"\`]${pagePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(source));
  });

  const risk = estimateRisk(changedFiles, relatedApis);
  return { modules, relatedApis, uiPages, relatedTests, risk };
}
