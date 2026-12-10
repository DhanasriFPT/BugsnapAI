// AI QA Agent, Feature Analyzer: git output parsing, impact analysis, risk and missing requirements.
// Uses a small in-memory repository, so results don't depend on this repository's history.
import { test, expect } from '@playwright/test';
import {
  analyzeImpact,
  estimateRisk,
  extractImports,
  moduleOf,
  parseExpressRoutes,
  parseUiRoutes,
} from '../../backend/qa-agent/featureAnalyzer/impactAnalyzer.js';
import { parseNameStatus, parseNumstat } from '../../backend/qa-agent/git/gitClient.js';
import { findMissingRequirements } from '../../backend/qa-agent/featureAnalyzer/requirements.js';

const REPO = {
  'backend/routes/index.js': `
    import { Router } from 'express';
    import orderRoutes from './orderRoutes.js';
    import healthRoutes from './healthRoutes.js';
    const router = Router();
    router.use('/orders', orderRoutes);
    router.use('/health', healthRoutes);
    export default router;`,
  'backend/routes/orderRoutes.js': `
    import { Router } from 'express';
    import { listOrders, createOrder, cancelOrder } from '../controllers/orderController.js';
    const router = Router();
    router.get('/', listOrders);
    router.post('/', createOrder);
    router.post('/:id/cancel', cancelOrder);
    export default router;`,
  'backend/routes/healthRoutes.js': `
    import { Router } from 'express';
    import { getHealth } from '../controllers/healthController.js';
    const router = Router();
    router.get('/', getHealth);
    export default router;`,
  'backend/controllers/orderController.js': `import * as orderService from '../services/orderService.js';`,
  'backend/controllers/healthController.js': `export function getHealth() {}`,
  'backend/services/orderService.js': `import { validateOrder } from '../validators/orderValidator.js';`,
  'backend/validators/orderValidator.js': `export function validateOrder() {}`,
  'frontend/src/App.jsx': `
    import OrdersPage from './pages/OrdersPage.jsx';
    import HomePage from './pages/HomePage.jsx';
    <Route path="/" element={<HomePage />} />
    <Route path="/orders" element={<OrdersPage />} />
    <Route path="*" element={<NotFound />} />`,
  'frontend/src/pages/OrdersPage.jsx': `import { cancel } from '../services/api.js';`,
  'frontend/src/pages/HomePage.jsx': `export default function HomePage() {}`,
  'frontend/src/services/api.js': `export function cancel() {}`,
  'tests/api/orders.spec.js': `test('x', async ({ request }) => { await request.post('/api/orders/1/cancel'); });`,
  'tests/api/health.spec.js': `test('x', async ({ request }) => { await request.get('/api/health'); });`,
  'tests/unit/orderValidator.spec.js': `import { validateOrder } from '../../backend/validators/orderValidator.js';`,
  'tests/e2e/orders.spec.js': `test('x', async ({ page }) => { await page.goto('/orders'); });`,
  'README.md': '# Shop',
};
const repo = { files: Object.keys(REPO), readFile: (file) => REPO[file] ?? null };
const changed = (path, additions = 5, deletions = 1) => ({ path, status: 'modified', additions, deletions });

test.describe('git output parsing', () => {
  test('QF-U01: name-status (-z) with added, modified, deleted and renamed files', () => {
    const output = 'M\0backend/app.js\0A\0new.js\0D\0old.js\0R087\0a/before.js\0a/after.js\0';
    expect(parseNameStatus(output)).toEqual([
      { path: 'backend/app.js', status: 'modified' },
      { path: 'new.js', status: 'added' },
      { path: 'old.js', status: 'deleted' },
      { path: 'a/after.js', previousPath: 'a/before.js', status: 'renamed' },
    ]);
  });

  test('QF-U02: numstat (-z) including renames and binary files', () => {
    const output = '3\t1\tbackend/app.js\0' + '2\t2\t\0a/before.js\0a/after.js\0' + '-\t-\timg.png\0';
    const stats = parseNumstat(output);
    expect(stats.get('backend/app.js')).toEqual({ additions: 3, deletions: 1 });
    expect(stats.get('a/after.js')).toEqual({ additions: 2, deletions: 2 });
    expect(stats.get('img.png')).toEqual({ additions: null, deletions: null });
  });
});

test.describe('impact analysis', () => {
  test('QF-U03: module names follow the repository layout', () => {
    expect(moduleOf('backend/services/captureService.js')).toBe('Backend · services/captureService');
    expect(moduleOf('backend/db/migrations/006_add_qa_features.sql')).toBe('Database · migrations');
    expect(moduleOf('frontend/src/pages/DashboardPage.jsx')).toBe('Frontend · pages/DashboardPage');
    expect(moduleOf('chrome-extension/popup/popup.js')).toBe('Chrome extension · popup');
    expect(moduleOf('tests/api/captures.spec.js')).toBe('Tests · api');
    expect(moduleOf('README.md')).toBe('Documentation');
  });

  test('QF-U04: only relative imports that exist are resolved', () => {
    const files = new Set(['a/b.js', 'a/c/index.js', 'a/d.jsx']);
    const source = `import x from './b'; import y from './c'; export { z } from './d.jsx'; import r from 'react'; import m from './missing.js';`;
    expect(extractImports('a/main.js', source, files).sort()).toEqual(['a/b.js', 'a/c/index.js', 'a/d.jsx']);
  });

  test('QF-U05: Express routes and React pages are read from the source', () => {
    expect(parseExpressRoutes(repo.files, repo.readFile)).toEqual([
      { method: 'GET', path: '/api/orders', handler: 'listOrders', routeFile: 'backend/routes/orderRoutes.js', controllerFile: 'backend/controllers/orderController.js' },
      { method: 'POST', path: '/api/orders', handler: 'createOrder', routeFile: 'backend/routes/orderRoutes.js', controllerFile: 'backend/controllers/orderController.js' },
      { method: 'POST', path: '/api/orders/:id/cancel', handler: 'cancelOrder', routeFile: 'backend/routes/orderRoutes.js', controllerFile: 'backend/controllers/orderController.js' },
      { method: 'GET', path: '/api/health', handler: 'getHealth', routeFile: 'backend/routes/healthRoutes.js', controllerFile: 'backend/controllers/healthController.js' },
    ]);
    expect(parseUiRoutes(repo.files, repo.readFile)).toEqual([
      { path: '/', component: 'HomePage', file: 'frontend/src/pages/HomePage.jsx' },
      { path: '/orders', component: 'OrdersPage', file: 'frontend/src/pages/OrdersPage.jsx' },
    ]);
  });

  test('QF-U06: a validator change reaches the APIs that use it, and their tests — not unrelated ones', () => {
    const impact = analyzeImpact([changed('backend/validators/orderValidator.js')], repo);
    expect(impact.modules).toEqual([
      { name: 'Backend · validators/orderValidator', kind: 'changed' },
      { name: 'Backend · controllers/orderController', kind: 'dependent' },
      { name: 'Backend · routes/index', kind: 'dependent' },
      { name: 'Backend · routes/orderRoutes', kind: 'dependent' },
      { name: 'Backend · services/orderService', kind: 'dependent' },
    ]);
    expect(impact.relatedApis).toEqual(['GET /api/orders', 'POST /api/orders', 'POST /api/orders/:id/cancel']);
    expect(impact.uiPages).toEqual([]);
    // The unit test imports the validator; the API test calls an affected endpoint. The health test does neither.
    expect(impact.relatedTests.sort()).toEqual(['tests/api/orders.spec.js', 'tests/unit/orderValidator.spec.js']);
  });

  test('QF-U07: a frontend change reaches the page that uses it and the e2e test that opens it', () => {
    const impact = analyzeImpact([changed('frontend/src/services/api.js')], repo);
    expect(impact.uiPages).toEqual([{ path: '/orders', component: 'OrdersPage' }]);
    expect(impact.relatedApis).toEqual([]);
    expect(impact.relatedTests).toEqual(['tests/e2e/orders.spec.js']);
    expect(impact.modules.map((m) => m.name)).toContain('Frontend page · /orders (OrdersPage)');
  });

  test('QF-U08: a changed test file is listed as a related test', () => {
    const impact = analyzeImpact([changed('tests/api/health.spec.js')], repo);
    expect(impact.relatedTests).toEqual(['tests/api/health.spec.js']);
    expect(impact.relatedApis).toEqual([]);
  });
});

test.describe('risk estimate', () => {
  test('QF-U09: documentation only is low risk', () => {
    const risk = estimateRisk([changed('README.md')], []);
    expect(risk.level).toBe('low');
    expect(risk.reasons).toContain('Only tests or documentation changed.');
  });

  test('QF-U10: a migration is high risk, with the reason', () => {
    const risk = estimateRisk([changed('backend/db/migrations/007_x.sql')], []);
    expect(risk).toEqual({ level: 'high', reasons: ['Changes the database schema (migration).'] });
  });

  test('QF-U11: API impact and size raise the risk; it is never estimated as critical', () => {
    expect(estimateRisk([changed('backend/services/orderService.js')], ['POST /api/orders']).level).toBe('medium');
    const many = Array.from({ length: 20 }, (_, i) => changed(`backend/x${i}.js`, 100, 0));
    const risk = estimateRisk(many, []);
    expect(risk.level).toBe('high');
    expect(risk.reasons.some((reason) => reason.startsWith('Large change: 20 files, 2000 lines'))).toBe(true);
    const all = [changed('backend/db/migrations/1.sql'), changed('backend/auth/login.js'), ...many];
    expect(estimateRisk(all, ['GET /a']).level).toBe('high');
  });
});

test.describe('missing requirements', () => {
  const base = { source: 'manual', description: '', requirements: '', testingScope: '', acceptanceCriteria: [], relatedApis: [] };

  test('QF-U12: an empty feature lists every missing requirement', () => {
    expect(findMissingRequirements(base)).toEqual([
      'Describe what the feature should do (the expected behaviour).',
      'Add the requirements or user stories for this feature.',
      'Add acceptance criteria: test cases cannot be traced to requirements without them.',
      'Say what is in and out of the testing scope.',
    ]);
  });

  test('QF-U13: code-only detection is flagged; so are affected APIs without described API behaviour', () => {
    const missing = findMissingRequirements({ ...base, source: 'git_commit', relatedApis: ['GET /api/a', 'PUT /api/a'] });
    expect(missing).toContain('Detected from code changes only: changed code does not say what the business behaviour should be. Confirm it.');
    expect(missing).toContain('2 API endpoints are affected, but no API behaviour (requests, responses, errors) is described.');
  });

  test('QF-U14: a complete feature needs no review', () => {
    expect(
      findMissingRequirements({
        ...base,
        source: 'git_branch',
        description: 'Users can cancel an order.',
        requirements: 'POST /api/orders/:id/cancel returns 200, or 409 if already shipped.',
        testingScope: 'Cancel API and Orders page.',
        acceptanceCriteria: [{ id: 'AC-1', text: 'A shipped order cannot be cancelled.' }],
        relatedApis: ['POST /api/orders/:id/cancel'],
      })
    ).toEqual([]);
  });
});
