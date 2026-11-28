// FlowPilot integration: pure mapping and validation rules. No servers needed.
import { test, expect } from '@playwright/test';
import {
  buildWorkItemPayload,
  fitDescription,
  DESCRIPTION_MAX,
  REVIEW_PRIORITY_TO_FLOWPILOT,
  toPlainText,
  trackingLabelFor,
} from '../../backend/flowpilot/mapping.js';
import { validateFlowPilotSubmission } from '../../backend/validators/flowpilotValidator.js';

test.describe('FlowPilot mapping', () => {
  test('U-F01: reviewer priority → FlowPilot priority', () => {
    expect(REVIEW_PRIORITY_TO_FLOWPILOT).toEqual({ highest: 'CRITICAL', high: 'HIGH', medium: 'MEDIUM', low: 'LOW', lowest: 'LOW' });
  });

  test('U-F02: work-item payload is always a BUG in TODO, with the tracking label added once', () => {
    const payload = buildWorkItemPayload({
      projectId: 'p-1',
      title: 'Checkout broken',
      description: '',
      priority: 'CRITICAL',
      labels: [' bugsnap-ai ', 'checkout', 'bugsnap-abc'],
      trackingLabel: 'bugsnap-abc',
    });
    expect(payload).toEqual({
      project_id: 'p-1',
      title: 'Checkout broken',
      type: 'BUG',
      status: 'TODO',
      priority: 'CRITICAL',
      description: null,
      labels: ['bugsnap-ai', 'checkout', 'bugsnap-abc'],
    });
    expect(payload).not.toHaveProperty('story_points'); // FlowPilot rejects story points on Bugs
  });

  test('U-F03: headings become plain text; long descriptions are shortened with a pointer to BugSnap AI', () => {
    expect(toPlainText('## Steps\n1. Open\n\n## Environment\n- Browser: X')).toBe('Steps\n-----\n1. Open\n\nEnvironment\n-----------\n- Browser: X');
    const long = fitDescription('x'.repeat(DESCRIPTION_MAX + 500), 'capture-1');
    expect(long).toHaveLength(DESCRIPTION_MAX);
    expect(long).toContain('The full report is in BugSnap AI, capture capture-1.');
    expect(fitDescription('short', 'c')).toBe('short');
  });

  test('U-F04: tracking labels fit FlowPilot\'s 50-character label limit', () => {
    const label = trackingLabelFor('83efaa47-6fa6-4cbb-9d79-c15da32c629f');
    expect(label).toBe('bugsnap-83efaa476fa6');
    expect(label.length).toBeLessThanOrEqual(50);
  });
});

test.describe('FlowPilot request validation', () => {
  const valid = { confirm: true, revision: 3, title: ' Title ', description: 'd', priority: 'HIGH', labels: ['a', 'a', ' b '] };

  test('U-F05: valid requests are normalized', () => {
    expect(validateFlowPilotSubmission(valid)).toEqual({ revision: 3, title: 'Title', description: 'd', priority: 'HIGH', labels: ['a', 'b'], attachScreenshot: false });
  });

  test('U-F06: confirmation is required, and every field is checked', () => {
    expect(() => validateFlowPilotSubmission({ ...valid, confirm: 'yes' })).toThrow(/confirmed explicitly/);
    try {
      validateFlowPilotSubmission({ ...valid, revision: -1, title: '', priority: 'URGENT', labels: 'x', attachScreenshot: 'yes' });
      throw new Error('should fail');
    } catch (error) {
      expect(error.details.map((d) => d.field)).toEqual(['revision', 'title', 'priority', 'labels', 'attachScreenshot']);
    }
  });
});
