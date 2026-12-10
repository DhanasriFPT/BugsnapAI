// Edit form for one test case. Lists are edited one item per line.
import { Field } from '../ReportEditor.jsx';
import {
  FEASIBILITY_LABELS,
  PRIORITY_LABELS,
  SCENARIO_TYPE_LABELS,
  SEVERITY_LABELS,
  TAG_LABELS,
  TEST_TYPE_LABELS,
  options,
} from './qaLabels.js';

const lines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);

export function formFromTestCase(testCase) {
  return {
    title: testCase.title,
    module: testCase.module,
    description: testCase.description,
    preconditions: testCase.preconditions.join('\n'),
    testData: testCase.testData.map((item) => `${item.name}: ${item.value}`).join('\n'),
    steps: testCase.steps.join('\n'),
    expectedResult: testCase.expectedResult,
    priority: testCase.priority,
    severity: testCase.severity ?? '',
    testType: testCase.testType,
    scenarioType: testCase.scenarioType,
    tags: testCase.tags,
    automationFeasibility: testCase.automationFeasibility,
    manualReason: testCase.manualReason,
    requirementRefs: testCase.requirementRefs.join(', '),
    destructive: testCase.destructive,
  };
}

function fullBody(form) {
  return {
    title: form.title,
    module: form.module,
    description: form.description,
    preconditions: lines(form.preconditions),
    testData: lines(form.testData).map((line) => {
      const at = line.indexOf(':');
      return at === -1 ? { name: line, value: '' } : { name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() };
    }),
    steps: lines(form.steps),
    expectedResult: form.expectedResult,
    priority: form.priority,
    severity: form.severity || null,
    testType: form.testType,
    scenarioType: form.scenarioType,
    tags: form.tags,
    automationFeasibility: form.automationFeasibility,
    manualReason: form.automationFeasibility === 'manual_required' ? form.manualReason : '',
    requirementRefs: form.requirementRefs.split(',').map((ref) => ref.trim()).filter(Boolean),
    destructive: form.destructive,
  };
}

/** Only the fields the person changed, plus the version they edited. null when nothing changed. */
export function bodyFromForm(form, testCase) {
  const before = fullBody(formFromTestCase(testCase));
  const after = fullBody(form);
  const changes = Object.fromEntries(Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])));
  return Object.keys(changes).length ? { version: testCase.version, ...changes } : null;
}

/** Backend errors "steps[2]" / "testData.1.name" → the form field they belong to. */
export function testCaseErrorsOf(error) {
  const errors = {};
  for (const detail of error?.details || []) {
    const key = detail.field.split(/[.[]/)[0];
    if (!errors[key]) errors[key] = detail.message;
  }
  return errors;
}

function Select({ value, onChange, choices, placeholder, ...props }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} {...props}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}

function TestCaseFields({ form, onChange, errors = {}, allowedRefs = [], disabled = false }) {
  const set = (key) => (value) => onChange({ ...form, [key]: value });
  const text = (key, { rows, required, label, hint } = {}) => (
    <Field label={label} required={required} error={errors[key]} hint={hint}>
      {(props) =>
        rows ? (
          <textarea {...props} className="input" rows={rows} value={form[key]} disabled={disabled} onChange={(e) => set(key)(e.target.value)} />
        ) : (
          <input {...props} className="input" value={form[key]} disabled={disabled} onChange={(e) => set(key)(e.target.value)} />
        )
      }
    </Field>
  );
  const select = (key, label, labels, placeholder) => (
    <Field label={label} error={errors[key]}>
      {(props) => <Select {...props} value={form[key]} onChange={set(key)} choices={options(labels)} placeholder={placeholder} disabled={disabled} />}
    </Field>
  );

  return (
    <div className="qa-case-form" data-testid="test-case-form">
      {text('title', { label: 'Title', required: true })}
      <div className="qa-form-grid">
        {text('module', { label: 'Module', required: true })}
        {select('scenarioType', 'Scenario type', SCENARIO_TYPE_LABELS)}
        {select('priority', 'Priority', PRIORITY_LABELS)}
        {select('severity', 'Severity if it fails', SEVERITY_LABELS, 'Not applicable')}
        {select('testType', 'Test type', TEST_TYPE_LABELS)}
        {select('automationFeasibility', 'Automation', FEASIBILITY_LABELS)}
      </div>
      {form.automationFeasibility === 'manual_required' && text('manualReason', { label: 'Why it cannot be automated', required: true })}
      {text('description', { label: 'Description', rows: 2 })}
      {text('preconditions', { label: 'Preconditions', rows: 3, hint: 'One per line.' })}
      {text('testData', { label: 'Test data', rows: 3, hint: 'One per line, as “name: value”. Use fake values only.' })}
      {text('steps', { label: 'Steps', rows: 5, required: true, hint: 'One step per line, in order.' })}
      {text('expectedResult', { label: 'Expected result', rows: 2, required: true })}
      {text('requirementRefs', {
        label: 'Requirement references',
        hint: `Comma separated. Allowed: ${allowedRefs.join(', ') || 'REQUIREMENTS, DESCRIPTION'}.`,
      })}
      <fieldset className="qa-fieldset qa-inline-checks">
        <legend className="field-label">Tags and safety</legend>
        {Object.entries(TAG_LABELS).map(([tag, label]) => (
          <label key={tag} className="checkbox">
            <input
              type="checkbox"
              checked={form.tags.includes(tag)}
              disabled={disabled}
              onChange={(e) => set('tags')(e.target.checked ? [...form.tags, tag] : form.tags.filter((t) => t !== tag))}
            />
            {label}
          </label>
        ))}
        <label className="checkbox">
          <input type="checkbox" checked={form.destructive} disabled={disabled} onChange={(e) => set('destructive')(e.target.checked)} />
          Destructive (deletes or changes shared data)
        </label>
      </fieldset>
    </div>
  );
}

export default TestCaseFields;
