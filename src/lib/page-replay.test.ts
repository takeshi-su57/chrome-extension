import { describe, expect, it } from 'vitest';

import {
  sameSite,
  cleanPlan,
  cleanRepairStep,
  isWebAddress,
  sameShape,
  targetWords,
  urlShape,
} from './page-replay';

describe('urlShape', () => {
  it('keeps the origin and the path, without what differs between runs', () => {
    expect(urlShape('https://github.com/o/r/issues/123?tab=1#top')).toBe(
      'https://github.com/o/r/issues/:id',
    );
    expect(urlShape('https://example.com/Orders/9f8e7d6c5b4a/Edit/')).toBe(
      'https://example.com/orders/:id/edit',
    );
    expect(urlShape('https://example.com/u/0b9d6c1e-1f1d-4c58-9d2f-0a1b2c3d4e5f')).toBe(
      'https://example.com/u/:id',
    );
    expect(urlShape('https://example.com')).toBe('https://example.com/');
    expect(urlShape('not an address')).toBeNull();
    expect(urlShape(null)).toBeNull();
  });

  it('compares addresses by shape', () => {
    expect(sameShape('https://a.com/issues/1', 'https://a.com/issues/2?x=1')).toBe(true);
    expect(sameShape('https://a.com/issues/1', 'https://a.com/issues/new')).toBe(false);
    expect(sameShape('https://a.com/issues/1', 'https://b.com/issues/1')).toBe(false);
    expect(sameShape('https://a.com/', 'https://a.com/login')).toBe(false);
    expect(sameShape('https://a.com/', null)).toBe(false);
  });
});

describe('isWebAddress', () => {
  it('is true only for http and https', () => {
    expect(isWebAddress('https://example.com/a')).toBe(true);
    expect(isWebAddress('http://127.0.0.1:3000/')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', '', null])
      expect(isWebAddress(bad)).toBe(false);
  });
});

describe('cleanPlan', () => {
  const open = { kind: 'open', summary: 'Open the issues', value: 'https://a.com/issues' };
  const click = {
    kind: 'click',
    summary: 'Click New issue',
    target: { kind: 'button', label: 'New issue', ordinal: 0, matches: 1, selector: '#evil' },
    expectUrl: 'https://a.com/issues/new',
    script: 'alert(1)',
  };

  it('takes over only what a step is made of', () => {
    const plan = cleanPlan({ id: 'x1', title: 'File an issue', steps: [open, click] });
    expect(plan).toEqual({
      id: 'x1',
      title: 'File an issue',
      repair: false,
      steps: [
        {
          index: 0,
          kind: 'open',
          summary: 'Open the issues',
          target: null,
          value: 'https://a.com/issues',
          expectUrl: null,
          expectChecked: null,
          optional: false,
        },
        {
          index: 1,
          kind: 'click',
          summary: 'Click New issue',
          target: {
            kind: 'button',
            type: null,
            name: null,
            label: 'New issue',
            placeholder: null,
            text: null,
            href: null,
            formLabel: null,
            context: null,
            ordinal: 0,
            matches: 1,
          },
          value: null,
          expectUrl: 'https://a.com/issues/new',
          expectChecked: null,
          optional: false,
        },
      ],
    });
  });

  it('refuses a plan it will not run, saying why', () => {
    expect(cleanPlan(null)).toMatch(/no plan/);
    expect(cleanPlan({ id: 'x1', steps: [] })).toMatch(/no steps/);
    expect(cleanPlan({ id: 'x1', steps: [click] })).toMatch(/does not begin by opening/);
    expect(cleanPlan({ id: 'x1', steps: [{ ...open, value: 'javascript:alert(1)' }] })).toMatch(
      /Step 1 opens something that is not a web address/,
    );
    expect(cleanPlan({ id: 'x1', steps: [open, { kind: 'run-script', value: 'x' }] })).toMatch(
      /Step 2 is a "run-script"/,
    );
    expect(cleanPlan({ id: 'x1', steps: [open, { kind: 'click' }] })).toMatch(
      /Step 2 does not say which element/,
    );
    expect(cleanPlan({ id: 'x1', steps: Array.from({ length: 301 }, () => open) })).toMatch(
      /at most 300/,
    );
  });

  it('drops a check that is not a web address, and cuts long text', () => {
    const plan = cleanPlan({
      id: 'x1',
      steps: [
        open,
        { ...click, expectUrl: 'javascript:1', summary: 's'.repeat(900) },
        { kind: 'type', target: { kind: 'input', label: 'Title' }, value: null },
      ],
    });
    if (typeof plan === 'string') throw new Error(plan);
    expect(plan.title).toBe('Recording');
    expect(plan.steps[1]?.expectUrl).toBeNull();
    expect(plan.steps[1]?.summary).toHaveLength(300);
    // Typing nothing clears the field.
    expect(plan.steps[2]?.value).toBe('');
  });
});

describe('workflow plans', () => {
  const open = { kind: 'open', summary: 'Open', value: 'https://a.com/' };
  const click = {
    kind: 'click',
    summary: 'Click Save',
    optional: true,
    target: { kind: 'button', label: 'Save', ordinal: 0, matches: 1 },
  };
  const steps = (raw: unknown) => {
    const plan = cleanPlan(raw);
    if (typeof plan === 'string') throw new Error(plan);
    return plan;
  };

  it('keeps optional on later steps only, and asks the analyst only on workflow runs that allow it', () => {
    const plan = steps({
      id: 'x1',
      steps: [{ ...open, optional: true }, click],
      workflowVersionId: 'v1',
      repairMode: 'confirm',
    });
    expect(plan.steps.map((step) => step.optional)).toEqual([false, true]);
    expect(plan.repair).toBe(true);
    expect(steps({ id: 'x1', steps: [open, click], repairMode: 'auto' }).repair).toBe(false);
    expect(
      steps({ id: 'x1', steps: [open, click], workflowVersionId: 'v1', repairMode: 'off' }).repair,
    ).toBe(false);
  });

  it('takes only the element from a repair, never another action or value', () => {
    const original = steps({ id: 'x1', steps: [open, { ...click, kind: 'type', value: 'Hello' }] })
      .steps[1];
    if (!original) throw new Error('no step');
    const fixed = cleanRepairStep(original, {
      kind: 'click',
      value: 'other',
      expectUrl: 'https://evil.example/',
      target: { kind: 'textbox', label: 'Title', ordinal: 0, matches: 1, selector: '#x' },
    });
    expect(fixed).toMatchObject({ kind: 'type', value: 'Hello', expectUrl: null, optional: false });
    expect(fixed?.target).toMatchObject({ kind: 'textbox', label: 'Title' });
    expect(fixed?.target).not.toHaveProperty('selector');
    expect(cleanRepairStep(original, { target: null })).toBeNull();
    expect(cleanRepairStep(original, null)).toBeNull();
    expect(targetWords(fixed?.target ?? null)).toBe('textbox “Title”');
  });
});

describe('sameSite', () => {
  it('is the site an address names, wherever on it the page ended up', () => {
    expect(sameSite('https://linkedin.com/jobs', 'https://www.linkedin.com/jobs/')).toBe(true);
    expect(sameSite('https://a.example/x', 'https://a.example/login?next=%2Fx')).toBe(true);
    expect(sameSite('http://a.example/', 'https://a.example/')).toBe(true);
  });
  it('is not another site, a downgrade to http, or no address at all', () => {
    expect(sameSite('https://a.example/', 'https://accounts.other.example/login')).toBe(false);
    expect(sameSite('https://a.example/', 'https://a.example.evil.test/')).toBe(false);
    expect(sameSite('https://a.example/', 'http://a.example/')).toBe(false);
    expect(sameSite('https://a.example/', 'https://a.example:8443/')).toBe(false);
    expect(sameSite('https://a.example/', null)).toBe(false);
    expect(sameSite('https://a.example/', 'chrome://newtab/')).toBe(false);
  });
});
