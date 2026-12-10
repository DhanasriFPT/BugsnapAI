// Test case exports: CSV and Excel (.xlsx).
//
// Security: a CSV cell that starts with = + - @ (or a tab / carriage return) is run as a formula by
// spreadsheet apps ("CSV injection"). Such cells are prefixed with ' so they stay plain text.
// In .xlsx files every value is written as a typed cell value (never as a formula), so no prefix is needed.
import ExcelJS from 'exceljs';

const COLUMNS = [
  { header: 'Test Case ID', key: 'caseKey', width: 18 },
  { header: 'Feature ID', key: 'featureKey', width: 11 },
  { header: 'Feature', key: 'featureName', width: 28 },
  { header: 'Module', key: 'module', width: 18 },
  { header: 'Scenario', key: 'scenario', width: 32 },
  { header: 'Scenario Type', key: 'scenarioType', width: 15 },
  { header: 'Title', key: 'title', width: 40 },
  { header: 'Description', key: 'description', width: 40 },
  { header: 'Preconditions', key: 'preconditions', width: 36 },
  { header: 'Test Data', key: 'testData', width: 32 },
  { header: 'Steps', key: 'steps', width: 50 },
  { header: 'Expected Result', key: 'expectedResult', width: 40 },
  { header: 'Priority', key: 'priority', width: 10 },
  { header: 'Severity', key: 'severity', width: 10 },
  { header: 'Test Type', key: 'testType', width: 11 },
  { header: 'Tags', key: 'tags', width: 14 },
  { header: 'Automation Feasibility', key: 'automationFeasibility', width: 20 },
  { header: 'Reason Not Automatable', key: 'manualReason', width: 30 },
  { header: 'Automation Status', key: 'automationStatus', width: 17 },
  { header: 'Requirement Reference', key: 'requirementRefs', width: 20 },
  { header: 'Requires Review', key: 'requiresReview', width: 15 },
  { header: 'Review Reasons', key: 'reviewReasons', width: 36 },
  { header: 'Destructive', key: 'destructive', width: 11 },
  { header: 'Status', key: 'status', width: 10 },
  { header: 'Version', key: 'version', width: 8 },
  { header: 'Approved At', key: 'approvedAt', width: 22 },
];

const numbered = (items) => items.map((item, i) => `${i + 1}. ${item}`).join('\n');
const yesNo = (value) => (value ? 'Yes' : 'No');

/** One flat row per test case. */
export function toRow(testCase) {
  return {
    caseKey: testCase.caseKey,
    featureKey: testCase.feature.featureKey,
    featureName: testCase.feature.name,
    module: testCase.module,
    scenario: testCase.scenario?.title ? `${testCase.scenario.ref}: ${testCase.scenario.title}` : testCase.scenario?.ref || '',
    scenarioType: testCase.scenarioType,
    title: testCase.title,
    description: testCase.description,
    preconditions: testCase.preconditions.join('\n'),
    testData: testCase.testData.map((d) => `${d.name}: ${d.value}`).join('\n'),
    steps: numbered(testCase.steps),
    expectedResult: testCase.expectedResult,
    priority: testCase.priority,
    severity: testCase.severity || 'n/a',
    testType: testCase.testType,
    tags: testCase.tags.join(', '),
    automationFeasibility: testCase.automationFeasibility === 'manual_required' ? 'MANUAL_REQUIRED' : 'Automatable',
    manualReason: testCase.manualReason,
    automationStatus: testCase.automationStatus,
    requirementRefs: testCase.requirementRefs.join(', '),
    requiresReview: yesNo(testCase.requiresReview),
    reviewReasons: testCase.reviewReasons.join('\n'),
    destructive: yesNo(testCase.destructive),
    status: testCase.status,
    version: testCase.version,
    approvedAt: testCase.approvedAt || '',
  };
}

/** Makes a value safe for a CSV cell (formula injection) and quotes it. */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** UTF-8 CSV with a byte order mark (so Excel reads accents correctly) and CRLF line ends. */
export function toCsv(testCases) {
  const lines = [COLUMNS.map((column) => csvCell(column.header)).join(',')];
  for (const testCase of testCases) {
    const row = toRow(testCase);
    lines.push(COLUMNS.map((column) => csvCell(row[column.key])).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Excel workbook: "Test Cases" sheet plus a "Summary" sheet. @returns {Promise<Buffer>} */
export async function toXlsx(testCases, { title = 'BugSnap AI test cases', filters = '' } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'BugSnap AI QA Agent';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Test Cases', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = COLUMNS;
  testCases.forEach((testCase) => sheet.addRow(toRow(testCase)));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF172554' } };
  sheet.eachRow((row, number) => {
    row.alignment = { vertical: 'top', wrapText: number > 1 };
  });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };

  const count = (predicate) => testCases.filter(predicate).length;
  const summary = workbook.addWorksheet('Summary');
  summary.columns = [{ header: 'Item', key: 'item', width: 28 }, { header: 'Value', key: 'value', width: 50 }];
  summary.getRow(1).font = { bold: true };
  [
    ['Export', title],
    ['Exported at', new Date().toISOString()],
    ['Filters', filters || 'None'],
    ['Test cases', testCases.length],
    ['Approved', count((c) => c.status === 'approved')],
    ['Draft', count((c) => c.status === 'draft')],
    ['Requires review', count((c) => c.requiresReview)],
    ['Automatable', count((c) => c.automationFeasibility === 'automatable')],
    ['Manual required', count((c) => c.automationFeasibility === 'manual_required')],
  ].forEach(([item, value]) => summary.addRow({ item, value }));

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
