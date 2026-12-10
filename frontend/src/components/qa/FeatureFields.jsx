// Fields people write for a feature: name, description, requirements, acceptance criteria,
// testing scope and risk level. Used by "New feature" and by editing a feature.
import { Field } from '../ReportEditor.jsx';
import Icon from '../Icon.jsx';
import { RISK_LABELS, RISK_LEVELS } from './qaLabels.js';

export const EMPTY_FEATURE_FORM = {
  name: '',
  description: '',
  requirements: '',
  acceptanceCriteria: [''],
  testingScope: '',
  riskLevel: '',
};

/** Feature from the API → form values. */
export function formFromFeature(feature) {
  return {
    name: feature.name,
    description: feature.description,
    requirements: feature.requirements,
    acceptanceCriteria: feature.acceptanceCriteria.length ? feature.acceptanceCriteria.map((item) => item.text) : [''],
    testingScope: feature.testingScope,
    riskLevel: feature.risk.setBy === 'person' ? feature.risk.level : '',
  };
}

/** Form values → request body (blank acceptance criteria dropped; '' risk = use the estimate). */
export function bodyFromForm(form) {
  return {
    name: form.name,
    description: form.description,
    requirements: form.requirements,
    acceptanceCriteria: form.acceptanceCriteria.map((text) => text.trim()).filter(Boolean),
    testingScope: form.testingScope,
    riskLevel: form.riskLevel || null,
  };
}

/** ApiError details → { field: message } (acceptanceCriteria[2] → acceptanceCriteria.2). */
export function fieldErrorsOf(error) {
  const errors = {};
  for (const detail of error?.details || []) {
    const key = detail.field.replace(/\[(\d+)\]/g, '.$1');
    if (!errors[key]) errors[key] = detail.message;
  }
  return errors;
}

/**
 * @param {object} props.form values (see EMPTY_FEATURE_FORM)
 * @param {(form: object) => void} props.onChange
 * @param {object} props.errors field → message
 * @param {string|null} props.riskEstimate the analyzer's estimate, if any
 */
function FeatureFields({ form, onChange, errors = {}, riskEstimate, disabled = false }) {
  const set = (key) => (event) => onChange({ ...form, [key]: event.target.value });
  const setCriterion = (index, value) =>
    onChange({ ...form, acceptanceCriteria: form.acceptanceCriteria.map((item, i) => (i === index ? value : item)) });
  const addCriterion = () => onChange({ ...form, acceptanceCriteria: [...form.acceptanceCriteria, ''] });
  const removeCriterion = (index) => {
    const next = form.acceptanceCriteria.filter((_, i) => i !== index);
    onChange({ ...form, acceptanceCriteria: next.length ? next : [''] });
  };

  return (
    <fieldset className="qa-fieldset" disabled={disabled}>
      <Field label="Feature name" required error={errors.name}>
        {(props) => <input {...props} className="input" value={form.name} onChange={set('name')} maxLength={150} />}
      </Field>

      <Field
        label="Description"
        error={errors.description}
        hint="What the feature should do for its users: the expected behaviour."
      >
        {(props) => <textarea {...props} className="input" rows={3} value={form.description} onChange={set('description')} />}
      </Field>

      <Field
        label="Requirements / user stories"
        error={errors.requirements}
        hint="Business rules, validation rules, API contracts. Example: As a user, I can log in with a one-time password."
      >
        {(props) => <textarea {...props} className="input" rows={5} value={form.requirements} onChange={set('requirements')} />}
      </Field>

      <div className="field">
        <p className="field-label" id="ac-label">
          Acceptance criteria
        </p>
        <ol className="qa-criteria" aria-labelledby="ac-label">
          {form.acceptanceCriteria.map((criterion, index) => (
            <li key={index} className="qa-criterion">
              <span className="qa-criterion-id" aria-hidden="true">
                AC-{index + 1}
              </span>
              <input
                className="input"
                value={criterion}
                onChange={(event) => setCriterion(index, event.target.value)}
                aria-label={`Acceptance criterion ${index + 1}`}
                aria-invalid={Boolean(errors[`acceptanceCriteria.${index}`]) || undefined}
                maxLength={1000}
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => removeCriterion(index)}
                aria-label={`Remove acceptance criterion ${index + 1}`}
              >
                <Icon name="close" size={14} />
              </button>
              {errors[`acceptanceCriteria.${index}`] && <p className="field-error">{errors[`acceptanceCriteria.${index}`]}</p>}
            </li>
          ))}
        </ol>
        {errors.acceptanceCriteria && <p className="field-error">{errors.acceptanceCriteria}</p>}
        <button type="button" className="btn btn-small btn-secondary qa-add-criterion" onClick={addCriterion}>
          <Icon name="plus" size={14} /> Add criterion
        </button>
      </div>

      <Field label="Testing scope" error={errors.testingScope} hint="What is in and out of scope for testing.">
        {(props) => <textarea {...props} className="input" rows={2} value={form.testingScope} onChange={set('testingScope')} />}
      </Field>

      <Field
        label="Risk level"
        error={errors.riskLevel}
        hint={riskEstimate ? `Estimated from the changes: ${RISK_LABELS[riskEstimate]}.` : 'Choose one, or keep the estimate.'}
      >
        {(props) => (
          <select {...props} className="input" value={form.riskLevel} onChange={set('riskLevel')}>
            <option value="">{riskEstimate ? `Use the estimate (${RISK_LABELS[riskEstimate]})` : 'Use the estimate'}</option>
            {RISK_LEVELS.map((level) => (
              <option key={level} value={level}>
                {RISK_LABELS[level]}
              </option>
            ))}
          </select>
        )}
      </Field>
    </fieldset>
  );
}

export default FeatureFields;
