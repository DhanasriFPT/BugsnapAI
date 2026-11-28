// Report review rules, mirrored from backend/validators/reportValidator.js for
// instant feedback. The backend checks everything again and is the authority.

export const REPORT_STATUSES = [
  { value: 'draft', label: 'Draft', description: 'AI-generated, not reviewed yet' },
  { value: 'reviewed', label: 'Reviewed', description: 'Edited and saved by QA' },
  { value: 'approved', label: 'Approved', description: 'Approved by QA, read-only' },
];

export const getReportStatusLabel = (value) => REPORT_STATUSES.find((s) => s.value === value)?.label ?? value;

export const SEVERITY_OPTIONS = [
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

// Jira's default priority names.
export const PRIORITY_OPTIONS = [
  { value: 'highest', label: 'Highest' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'lowest', label: 'Lowest' },
];

export const CONFIDENCE_OPTIONS = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

export const FACT_SOURCE_OPTIONS = [
  { value: 'description', label: 'Description' },
  { value: 'expected_result', label: 'Expected result' },
  { value: 'actual_result', label: 'Actual result' },
  { value: 'page', label: 'Page' },
  { value: 'environment', label: 'Environment' },
  { value: 'javascript_errors', label: 'JavaScript errors' },
  { value: 'screenshot', label: 'Screenshot' },
  { value: 'reviewer', label: 'Reviewer' },
];

export const LIMITS = {
  title: 150,
  description: 5000,
  step: 500,
  maxSteps: 30,
  result: 2000,
  fact: 500,
  maxFacts: 30,
  hypothesis: 500,
  basedOn: 300,
  maxCauses: 10,
};

const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

/** The editable starting point of a report never reviewed: the AI draft. */
export function reviewFromAiDraft(content, severity) {
  return {
    title: content.title || '',
    description: content.summary || '',
    reproductionSteps: [...(content.reproductionSteps || [])],
    expectedResult: content.expectedResult || '',
    actualResult: content.actualResult || '',
    severity: severity || content.severitySuggestion || '',
    priority: '',
    observedEvidence: (content.observedEvidence || []).map(({ fact, source }) => ({ fact, source })),
    possibleCauses: (content.possibleCauses || []).map(({ hypothesis, confidence, basedOn }) => ({ hypothesis, confidence, basedOn })),
  };
}

/** The form values of a saved report: the reviewer's version, or the AI draft. */
export const formFromReport = (report) => report.review ?? reviewFromAiDraft(report.report, report.severity);

/** Problems that stop SAVING (field → message). */
export function checkSaveProblems(form) {
  const problems = {};
  const tooLong = (field, value, max, label) => {
    if ((value || '').trim().length > max) problems[field] = `${label} must be ${max} characters or fewer.`;
  };
  if (isBlank(form.title)) problems.title = 'Bug title is required.';
  tooLong('title', form.title, LIMITS.title, 'Bug title');
  tooLong('description', form.description, LIMITS.description, 'Description');
  tooLong('expectedResult', form.expectedResult, LIMITS.result, 'Expected result');
  tooLong('actualResult', form.actualResult, LIMITS.result, 'Actual result');
  form.reproductionSteps.forEach((step, i) => tooLong(`reproductionSteps[${i}]`, step, LIMITS.step, `Step ${i + 1}`));
  form.observedEvidence.forEach((item, i) => tooLong(`observedEvidence[${i}].fact`, item.fact, LIMITS.fact, `Evidence item ${i + 1}`));
  form.possibleCauses.forEach((cause, i) => {
    if (isBlank(cause.hypothesis) && !isBlank(cause.basedOn)) {
      problems[`possibleCauses[${i}].hypothesis`] = `Possible cause ${i + 1} needs a hypothesis.`;
    }
    tooLong(`possibleCauses[${i}].hypothesis`, cause.hypothesis, LIMITS.hypothesis, `Possible cause ${i + 1}`);
    tooLong(`possibleCauses[${i}].basedOn`, cause.basedOn, LIMITS.basedOn, `"Based on" of cause ${i + 1}`);
  });
  return problems;
}

/** What must be filled in before approval, in display order. */
export function checkApprovalReadiness(form) {
  const filled = (list, key) => list.some((item) => !isBlank(key ? item[key] : item));
  return [
    { field: 'title', label: 'Bug title', ok: !isBlank(form.title) },
    { field: 'description', label: 'Description', ok: !isBlank(form.description) },
    { field: 'reproductionSteps', label: 'At least one reproduction step', ok: filled(form.reproductionSteps) },
    { field: 'expectedResult', label: 'Expected result', ok: !isBlank(form.expectedResult) },
    { field: 'actualResult', label: 'Actual result', ok: !isBlank(form.actualResult) },
    { field: 'severity', label: 'Severity', ok: SEVERITY_OPTIONS.some((o) => o.value === form.severity) },
    { field: 'priority', label: 'Priority', ok: PRIORITY_OPTIONS.some((o) => o.value === form.priority) },
    { field: 'observedEvidence', label: 'At least one observed evidence item', ok: filled(form.observedEvidence, 'fact') },
  ];
}
