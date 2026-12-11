// AI QA Agent, phase 2: checks on the AI's test design answers, traceability, duplicate
// detection, the context sent to the AI (redaction) and the CSV / Excel exports.
import { test, expect } from '@playwright/test';
import ExcelJS from '../../backend/node_modules/exceljs/excel.js';
import { GENERATE_SCHEMA, REGENERATE_SCHEMA, validateGeneration, validateRegeneration } from '../../backend/qa-agent/testGenerator/schema.js';
import {
  allowedRefsOf,
  assessFeatureForGeneration,
  buildFeatureContext,
  moduleCode,
  removeDuplicates,
} from '../../backend/qa-agent/testGenerator/context.js';
import { buildGeneratePrompt, FEATURE_START, FEATURE_END } from '../../backend/qa-agent/testGenerator/prompt.js';
import { csvCell, toCsv, toXlsx } from '../../backend/qa-agent/export/testCaseExport.js';
import { AiOutputError } from '../../backend/ai/reportSchema.js';

const FEATURE = {
  featureKey: 'FEAT-001',
  name: 'Login with OTP',
  description: 'Users sign in with a code.',
  requirements: '',
  acceptanceCriteria: [
    { id: 'AC-1', text: 'A valid OTP logs the user in' },
    { id: 'AC-2', text: 'An expired OTP shows an error' },
  ],
  testingScope: '',
  risk: { level: 'high', reasons: ['Changes authentication.'] },
  missingRequirements: [],
  changedFiles: [{ path: 'backend/services/authService.js', status: 'modified' }],
  impactedModules: [{ name: 'Backend · services/authService', kind: 'changed' }],
  relatedApis: ['POST /api/login'],
  uiPages: [],
  relatedTests: ['tests/api/login.spec.js'],
};
const ALLOWED = allowedRefsOf(FEATURE);

const testCase = (overrides = {}) => ({
  scenarioRef: 'S-1',
  module: 'Login',
  title: 'Valid OTP logs the user in',
  description: 'Main path.',
  preconditions: ['A user exists'],
  testData: [{ name: 'otp', value: '123456' }],
  steps: ['Open the login page', 'Enter the OTP', 'Press Sign in'],
  expectedResult: 'The dashboard opens.',
  priority: 'high',
  severity: 'critical',
  testType: 'ui',
  tags: ['smoke'],
  automationFeasibility: 'automatable',
  manualReason: '',
  requirementRefs: ['AC-1'],
  destructive: false,
  ...overrides,
});

const answer = (overrides = {}) =>
  JSON.stringify({
    analysis: {
      summary: 'OTP login.',
      businessRules: ['A valid OTP logs in'],
      validationRules: [],
      apiBehaviour: [],
      uiBehaviour: [],
      openQuestions: ['How long is an OTP valid?'],
      suggestedEdgeCases: [],
    },
    scenarios: [{ ref: 'S-1', type: 'functional', title: 'Valid login', traceTo: ['AC-1'], requiresReview: false, reviewReason: '' }],
    testCases: [testCase()],
    ...overrides,
  });

test.describe('QA Agent test generator', () => {
  test('QG-U01: allowed references are the criteria, risks, REQUIREMENTS and DESCRIPTION', () => {
    expect([...ALLOWED].sort()).toEqual(['AC-1', 'AC-2', 'DESCRIPTION', 'REQUIREMENTS', 'RISK-1']);
  });

  test('QG-U02: a valid answer is accepted and normalised', () => {
    const result = validateGeneration(answer(), { allowedRefs: ALLOWED });
    expect(result.analysis.openQuestions).toEqual(['How long is an OTP valid?']);
    expect(result.testCases).toHaveLength(1);
    expect(result.testCases[0]).toMatchObject({
      title: 'Valid OTP logs the user in',
      scenarioType: 'functional',
      scenario: { ref: 'S-1', type: 'functional', title: 'Valid login' },
      requirementRefs: ['AC-1'],
      reviewReasons: [],
      severity: 'critical',
    });
  });

  test('QG-U03: invented references are removed and the case is flagged for review', () => {
    const result = validateGeneration(answer({ testCases: [testCase({ requirementRefs: ['AC-9', 'ac-2'] })] }), { allowedRefs: ALLOWED });
    const [tc] = result.testCases;
    expect(tc.requirementRefs).toEqual(['AC-2']);
    expect(tc.reviewReasons).toEqual(['The AI referenced AC-9, which does not exist; removed.']);

    const none = validateGeneration(answer({ testCases: [testCase({ requirementRefs: ['NOPE'] })] }), { allowedRefs: ALLOWED });
    expect(none.testCases[0].requirementRefs).toEqual([]);
    expect(none.testCases[0].reviewReasons).toContain('Not traceable to a requirement, acceptance criterion or identified risk.');
  });

  test('QG-U04: manual cases need a reason; not_applicable severity becomes null', () => {
    const result = validateGeneration(
      answer({ testCases: [testCase({ automationFeasibility: 'manual_required', manualReason: '', severity: 'not_applicable' })] }),
      { allowedRefs: ALLOWED }
    );
    expect(result.testCases[0].severity).toBeNull();
    expect(result.testCases[0].manualReason).toMatch(/no reason/);
    expect(result.testCases[0].reviewReasons).toContain('Marked as manual without a reason.');
  });

  test('QG-U05: a scenario the AI flagged passes its review reason to its cases', () => {
    const result = validateGeneration(
      answer({ scenarios: [{ ref: 'S-1', type: 'negative', title: 'Bad OTP', traceTo: ['AC-2'], requiresReview: true, reviewReason: 'Error text not specified.' }] }),
      { allowedRefs: ALLOWED }
    );
    expect(result.testCases[0].scenarioType).toBe('negative');
    expect(result.testCases[0].reviewReasons).toEqual(['Its scenario needs review: Error text not specified.']);
  });

  test('QG-U06: wrong structure is rejected as a whole', () => {
    expect(() => validateGeneration('not json', { allowedRefs: ALLOWED })).toThrow(AiOutputError);
    expect(() => validateGeneration(answer({ testCases: [] }), { allowedRefs: ALLOWED })).toThrow(AiOutputError);
    expect(() => validateGeneration(answer({ testCases: [testCase({ priority: 'urgent' })] }), { allowedRefs: ALLOWED })).toThrow(/priority must be one of/);
    expect(() => validateGeneration(answer({ testCases: [testCase({ steps: [] })] }), { allowedRefs: ALLOWED })).toThrow(/steps is empty/);
    expect(() => validateGeneration(answer({ testCases: [testCase({ destructive: 'no' })] }), { allowedRefs: ALLOWED })).toThrow(/destructive/);
  });

  test('QG-U07: a regeneration must return exactly the requested cases', () => {
    const one = (caseKey) => ({ caseKey, ...testCase() });
    const ok = validateRegeneration(JSON.stringify({ testCases: [one('TC_LOGIN_001')] }), { allowedRefs: ALLOWED, caseKeys: ['TC_LOGIN_001'] });
    expect([...ok.keys()]).toEqual(['TC_LOGIN_001']);
    expect(() =>
      validateRegeneration(JSON.stringify({ testCases: [one('TC_LOGIN_002')] }), { allowedRefs: ALLOWED, caseKeys: ['TC_LOGIN_001'] })
    ).toThrow(/was not requested/);
    expect(() =>
      validateRegeneration(JSON.stringify({ testCases: [one('TC_LOGIN_001')] }), { allowedRefs: ALLOWED, caseKeys: ['TC_LOGIN_001', 'TC_LOGIN_002'] })
    ).toThrow(/no rewrite returned for TC_LOGIN_002/);
  });

  test('QG-U08: near-duplicates of existing or earlier new cases are dropped', () => {
    const existing = [{ caseKey: 'TC_LOGIN_001', ...testCase() }];
    const { kept, duplicates } = removeDuplicates(
      [
        testCase({ title: 'valid otp logs the user in ' }), // same title
        testCase({ title: 'Valid OTP signs the user in' }), // near-identical words
        testCase({ title: 'Expired OTP shows an error', steps: ['Wait 10 minutes', 'Enter the old OTP'], expectedResult: 'An error says the code expired.' }),
        testCase({ title: 'Expired OTP shows an error' }),
      ],
      existing
    );
    expect(kept.map((c) => c.title)).toEqual(['Expired OTP shows an error']);
    expect(duplicates.map((d) => d.duplicateOf)).toEqual(['TC_LOGIN_001', 'TC_LOGIN_001', '"Expired OTP shows an error"']);
  });

  test('QG-U09: module codes for test case IDs', () => {
    expect(moduleCode('Capture API', 'X')).toBe('CAPTURE');
    expect(moduleCode('otp-login', 'X')).toBe('OTP');
    expect(moduleCode('***', 'FEAT001')).toBe('FEAT001');
    expect(moduleCode('Averyveryverylongmodulename', 'X')).toBe('AVERYVERYVER');
  });

  test('QG-U10: features without written requirements are not sent to the AI', () => {
    expect(assessFeatureForGeneration(FEATURE).sufficient).toBe(true);
    expect(assessFeatureForGeneration({ ...FEATURE, description: '', acceptanceCriteria: [] }).sufficient).toBe(false);
  });

  test('QG-U11: the context is redacted, has no file contents, and sits between data markers', () => {
    const feature = { ...FEATURE, requirements: 'Send the code to jane.doe@company.com. Bearer abcdefghijklmnopqrstuvwxyz123456' };
    const { context, redactions } = buildFeatureContext(feature, [{ caseKey: 'TC_LOGIN_001', title: 'Old', scenarioType: 'functional' }], 'Focus on errors');
    const text = JSON.stringify(context);
    expect(text).not.toContain('jane.doe@company.com');
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(Object.values(redactions).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2);
    expect(context.codeImpact.changedFiles).toEqual(['modified: backend/services/authService.js']);
    expect(context.existingTestCases).toEqual([{ caseKey: 'TC_LOGIN_001', title: 'Old', scenarioType: 'functional' }]);
    expect(context.feature.risks).toEqual([{ id: 'RISK-1', text: 'Changes authentication.' }]);
    const prompt = buildGeneratePrompt(context);
    expect(prompt.indexOf(FEATURE_START)).toBeLessThan(prompt.indexOf('"featureKey"'));
    expect(prompt.indexOf(FEATURE_END)).toBeGreaterThan(prompt.indexOf('"instructions"'));
  });
});

const EXPORTED = {
  caseKey: 'TC_LOGIN_001',
  feature: { featureKey: 'FEAT-001', name: 'Login' },
  module: 'Login',
  scenario: { ref: 'S-1', title: 'Valid login' },
  scenarioType: 'functional',
  title: '=HYPERLINK("http://evil.test")',
  description: 'Line one\nLine "two"',
  preconditions: ['A user exists'],
  testData: [{ name: 'otp', value: '123456' }],
  steps: ['Open', 'Sign in'],
  expectedResult: 'Dashboard opens',
  priority: 'high',
  severity: null,
  testType: 'ui',
  tags: ['smoke'],
  automationFeasibility: 'automatable',
  manualReason: '',
  automationStatus: 'not_generated',
  requirementRefs: ['AC-1'],
  requiresReview: false,
  reviewReasons: [],
  destructive: false,
  status: 'approved',
  version: 2,
  approvedAt: '2026-12-10T10:00:00.000Z',
};

test.describe('QA Agent test case export', () => {
  test('QG-U12: CSV cells are quoted and formula-like values are neutralised', () => {
    expect(csvCell('plain')).toBe('"plain"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    for (const value of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) expect(csvCell(value)).toBe(`"'${value.replace(/"/g, '""')}"`);
  });

  test('QG-U13: the CSV has a BOM, a header row, CRLF rows and numbered steps', () => {
    const csv = toCsv([EXPORTED]);
    expect(csv.startsWith('﻿"Test Case ID"')).toBe(true);
    const [header] = csv.slice(1).split('\r\n');
    expect(header.split('","')).toHaveLength(26);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(csv).toContain('"1. Open\n2. Sign in"');
    expect(csv).toContain('"AC-1"');
  });

  test('QG-U14: the Excel file has the test cases and a summary sheet', async () => {
    const buffer = await toXlsx([EXPORTED], { filters: 'status=approved' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(['Test Cases', 'Summary']);
    const sheet = workbook.getWorksheet('Test Cases');
    expect(sheet.getRow(1).getCell(1).value).toBe('Test Case ID');
    expect(sheet.getRow(2).getCell(1).value).toBe('TC_LOGIN_001');
    // Text cells are never formulas.
    const title = sheet.getRow(2).values.find((v) => typeof v === 'string' && v.includes('HYPERLINK'));
    expect(typeof title).toBe('string');
    const summary = JSON.stringify(workbook.getWorksheet('Summary').getSheetValues());
    expect(summary).toContain('status=approved');
  });

  test('QG-U15: the schemas sent to Gemini carry no size limits (it rejects them as too complex); limits are in the descriptions', () => {
    for (const schema of [GENERATE_SCHEMA, REGENERATE_SCHEMA]) {
      const json = JSON.stringify(schema);
      expect(json).not.toMatch(/maxItems|maxLength/);
      expect(json).toContain('At most 40 items.');
    }
  });
});
