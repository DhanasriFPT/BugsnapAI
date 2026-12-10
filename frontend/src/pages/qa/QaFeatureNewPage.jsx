// AI QA Agent → New feature: describe it by hand, or detect its changes from git first.
//
// The preview shows what the backend detected. When saving, the backend runs the detection
// again itself: detected facts are never taken from the browser.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createQaFeature, detectFeatureChanges, fetchQaRepository } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../../components/Icon.jsx';
import { Field } from '../../components/ReportEditor.jsx';
import FeatureFields, { EMPTY_FEATURE_FORM, bodyFromForm, fieldErrorsOf } from '../../components/qa/FeatureFields.jsx';
import ImpactDetails from '../../components/qa/ImpactDetails.jsx';

const SOURCES = [
  { value: 'manual', label: 'Enter by hand', hint: 'Requirements, user stories or a feature description, with no code changes.' },
  { value: 'git_commit', label: 'Git commit', hint: 'The files one commit changed.' },
  { value: 'git_branch', label: 'Branch comparison', hint: 'Everything a branch changed since it split from the base branch, like a pull request.' },
  { value: 'git_working_tree', label: 'Uncommitted changes', hint: 'Files changed in the repository but not committed yet.' },
  { value: 'changed_files', label: 'List of files', hint: 'Files you name, one per line.' },
];

function detectionFrom(source, inputs) {
  if (source === 'git_commit') return { source, commit: inputs.commit };
  if (source === 'git_branch') return { source, base: inputs.base, head: inputs.head };
  if (source === 'changed_files') return { source, files: inputs.files.split(/\r?\n/).map((f) => f.trim()).filter(Boolean) };
  return { source };
}

function QaFeatureNewPage() {
  const navigate = useNavigate();
  const repo = useApiLoad((signal) => fetchQaRepository(signal), []);
  const repository = repo.load.data;
  const gitAvailable = repo.load.status === 'ready' && repository?.available;

  const [source, setSource] = useState('manual');
  const [inputs, setInputs] = useState({ commit: '', base: 'main', head: '', files: '' });
  const [preview, setPreview] = useState({ status: 'idle', data: null, error: null, errors: {} });
  const [form, setForm] = useState(EMPTY_FEATURE_FORM);
  const [save, setSave] = useState({ busy: false, error: null, errors: {} });

  const isGit = source !== 'manual';
  const previewMatches = preview.status === 'ready' && preview.source === source && preview.key === JSON.stringify(inputs);

  function chooseSource(value) {
    setSource(value);
    setPreview({ status: 'idle', data: null, error: null, errors: {} });
  }

  async function detect() {
    setPreview({ status: 'loading', data: null, error: null, errors: {} });
    try {
      const data = await detectFeatureChanges(detectionFrom(source, inputs));
      setPreview({ status: 'ready', data, error: null, errors: {}, source, key: JSON.stringify(inputs) });
      if (!form.name && data.suggestedName) setForm((current) => ({ ...current, name: data.suggestedName }));
    } catch (error) {
      setPreview({ status: 'error', data: null, error, errors: fieldErrorsOf(error) });
    }
  }

  async function submit(event) {
    event.preventDefault();
    setSave({ busy: true, error: null, errors: {} });
    try {
      const feature = await createQaFeature({
        ...bodyFromForm(form),
        detection: isGit ? detectionFrom(source, inputs) : null,
      });
      navigate(`/qa-agent/features/${feature.id}`);
    } catch (error) {
      setSave({ busy: false, error, errors: fieldErrorsOf(error) });
    }
  }

  // First error for a detection field, including per-item ones (detection.files.0, detection.files.1, …).
  const detectionError = (field) => {
    const keys = [`detection.${field}`, field];
    for (const errors of [preview.errors, save.errors]) {
      const key = Object.keys(errors).find((k) => keys.some((wanted) => k === wanted || k.startsWith(`${wanted}.`)));
      if (key) return errors[key];
    }
    return undefined;
  };

  return (
    <div className="details qa-page">
      <Link to="/qa-agent/features" className="back-link">
        <Icon name="arrowLeft" size={16} />
        Back to New Features
      </Link>
      <header className="page-header">
        <h1>New Feature</h1>
        <p className="page-subtitle">
          Tell the QA Agent what to test. Detected code changes show what is affected; the requirements you write say
          how it should behave.
        </p>
      </header>

      <form onSubmit={submit} noValidate>
        <section className="details-card qa-card" aria-labelledby="qa-source-heading">
          <h2 id="qa-source-heading" className="qa-card-title">
            1. Where does the feature come from?
          </h2>
          <div className="qa-source-options" role="radiogroup" aria-labelledby="qa-source-heading">
            {SOURCES.map((option) => {
              const disabled = option.value !== 'manual' && !gitAvailable;
              return (
                <label key={option.value} className={`qa-source${source === option.value ? ' active' : ''}${disabled ? ' disabled' : ''}`}>
                  <input
                    type="radio"
                    name="source"
                    value={option.value}
                    checked={source === option.value}
                    disabled={disabled}
                    onChange={() => chooseSource(option.value)}
                  />
                  <span className="qa-source-label">{option.label}</span>
                  <span className="qa-source-hint">{option.hint}</span>
                </label>
              );
            })}
          </div>
          {repo.load.status === 'ready' && !repository.available && (
            <p className="notice notice-error">Git detection is unavailable: {repository.message}</p>
          )}
          {repo.load.status === 'error' && <p className="notice notice-error">Could not check the repository: {repo.load.error.message}</p>}

          {isGit && (
            <div className="qa-detect">
              {source === 'git_commit' && (
                <Field label="Commit" required error={detectionError('commit')} hint="A commit ID or branch name. Recent commits are suggested.">
                  {(props) => (
                    <>
                      <input
                        {...props}
                        className="input"
                        list="qa-commits"
                        value={inputs.commit}
                        onChange={(e) => setInputs({ ...inputs, commit: e.target.value })}
                        placeholder="e.g. f2a94e2"
                      />
                      <datalist id="qa-commits">
                        {repository?.recentCommits?.map((commit) => (
                          <option key={commit.sha} value={commit.shortSha}>
                            {commit.subject}
                          </option>
                        ))}
                      </datalist>
                    </>
                  )}
                </Field>
              )}

              {source === 'git_branch' && (
                <div className="field-row">
                  <Field label="Base branch" required error={detectionError('base')}>
                    {(props) => (
                      <input {...props} className="input" list="qa-branches" value={inputs.base} onChange={(e) => setInputs({ ...inputs, base: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Compare branch" required error={detectionError('head')} hint="The branch with the new feature.">
                    {(props) => (
                      <input {...props} className="input" list="qa-branches" value={inputs.head} onChange={(e) => setInputs({ ...inputs, head: e.target.value })} />
                    )}
                  </Field>
                  <datalist id="qa-branches">
                    {repository?.branches?.map((branch) => (
                      <option key={branch} value={branch} />
                    ))}
                  </datalist>
                </div>
              )}

              {source === 'git_working_tree' && (
                <p className="muted">
                  {repository?.uncommittedChanges ?? 0} uncommitted change{repository?.uncommittedChanges === 1 ? '' : 's'} on branch{' '}
                  <code>{repository?.currentBranch ?? '(detached)'}</code>.
                </p>
              )}

              {source === 'changed_files' && (
                <Field label="Changed files" required error={detectionError('files')} hint="Paths inside the repository, one per line. Example: backend/services/captureService.js">
                  {(props) => (
                    <textarea {...props} className="input" rows={4} value={inputs.files} onChange={(e) => setInputs({ ...inputs, files: e.target.value })} />
                  )}
                </Field>
              )}

              <button type="button" className="btn btn-secondary" onClick={detect} disabled={preview.status === 'loading'}>
                <Icon name="search" size={16} />
                {preview.status === 'loading' ? 'Detecting…' : 'Detect changes'}
              </button>
              {preview.status === 'error' && Object.keys(preview.errors).length === 0 && (
                <p className="notice notice-error" role="alert">
                  {preview.error.message}
                </p>
              )}
              {preview.status === 'error' && preview.errors.detection && (
                <p className="notice notice-error" role="alert">
                  {preview.errors.detection}
                </p>
              )}
            </div>
          )}
        </section>

        {isGit && preview.status === 'ready' && (
          <section className="details-card qa-card" aria-labelledby="qa-impact-heading">
            <h2 id="qa-impact-heading" className="qa-card-title">
              What the changes affect
            </h2>
            <p className="muted small">
              Detected from the source code: changed files, the code that uses them, and existing tests. This is not a
              description of the expected behaviour.
            </p>
            <ImpactDetails
              impact={{ ...preview.data, risk: { ...preview.data.risk, setBy: 'estimate' } }}
              truncatedTotal={preview.data.totalChangedFiles}
            />
          </section>
        )}

        <section className="details-card qa-card" aria-labelledby="qa-req-heading">
          <h2 id="qa-req-heading" className="qa-card-title">
            {isGit ? '2. ' : ''}Requirements
          </h2>
          <FeatureFields
            form={form}
            onChange={setForm}
            errors={save.errors}
            riskEstimate={previewMatches ? preview.data.risk.level : null}
            disabled={save.busy}
          />
        </section>

        {save.error && Object.keys(save.errors).length === 0 && (
          <p className="notice notice-error" role="alert">
            {save.error.message}
          </p>
        )}
        {save.error && Object.keys(save.errors).some((key) => key.startsWith('detection')) && (
          <p className="notice notice-error" role="alert">
            {Object.entries(save.errors).find(([key]) => key.startsWith('detection'))[1]}
          </p>
        )}

        <div className="qa-form-actions">
          <Link to="/qa-agent/features" className="btn btn-secondary">
            Cancel
          </Link>
          <button type="submit" className="btn btn-primary" disabled={save.busy || (isGit && !previewMatches)}>
            {save.busy ? 'Saving…' : 'Save feature'}
          </button>
        </div>
        {isGit && !previewMatches && <p className="muted small qa-right">Detect the changes first, so you can check them before saving.</p>}
      </form>
    </div>
  );
}

export default QaFeatureNewPage;
