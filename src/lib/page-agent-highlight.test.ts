import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPageAgent, type PageAgent, type ReplayStepRequest } from './page-agent';

const PAGE = `
  <section>
    <h2>Saved jobs</h2>
    <p>Fixing Errors and Expanding Features — shown in the list</p>
  </section>
  <aside>
    <h2>Job details</h2>
    <h3>Fixing   Errors and
      Expanding <b>Features</b> of a Web App</h3>
    <p>We’re looking for a developer to fix a set of known errors in our team’s web app.</p>
    <p style="display: none">Hidden words never selected</p>
  </aside>
`;

let agent: PageAgent;
const highlight = (request: Partial<ReplayStepRequest>) =>
  agent.replay({ kind: 'highlight', control: true, target: null, ...request });
const selected = () => window.getSelection()?.toString() ?? '';

beforeEach(() => {
  document.body.innerHTML = PAGE;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(10, 20, 200, 30),
  );
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  window.getSelection()?.removeAllRanges();
  agent = createPageAgent(() => undefined, { recordUntrusted: true });
});

describe('highlight: selecting text as a person would', () => {
  it('selects the exact characters, whatever the spaces and line breaks', () => {
    const result = highlight({ value: 'a set of known errors' });
    expect(result.state).toBe('done');
    expect(selected()).toBe('a set of known errors');
    expect(result.message).toContain('21 characters');
  });

  it('selects from the first words through the last, across elements and mid-word', () => {
    const result = highlight({
      target: { kind: 'other', text: 'Job details' },
      value: 'Fixing Errors … to fix a set of kno',
    });
    expect(result.state).toBe('done');
    const text = selected().replace(/\s+/g, ' ');
    expect(text.startsWith('Fixing Errors and Expanding Features of a Web App')).toBe(true);
    expect(text.endsWith('to fix a set of kno')).toBe(true);
  });

  it('starts looking at the element the step names', () => {
    highlight({ value: 'Fixing Errors' });
    const first = window.getSelection()?.getRangeAt(0).startContainer.parentElement;
    expect(first?.tagName).toBe('P');
    highlight({ target: { kind: 'other', text: 'Job details' }, value: 'Fixing Errors' });
    const second = window.getSelection()?.getRangeAt(0).startContainer.parentElement;
    expect(second?.tagName).toBe('H3');
  });

  it('takes curly and straight quotes alike, then letters in any case', () => {
    expect(highlight({ value: "We're looking" }).state).toBe('done');
    expect(selected()).toBe('We’re looking');
    expect(highlight({ value: 'web APP' }).state).toBe('done');
    expect(selected()).toBe('Web App');
  });

  it('waits, without touching the selection, when the text is not on the page', () => {
    const missing = highlight({ value: 'Hidden words' });
    expect(missing.state).toBe('waiting');
    expect(missing.message).toContain('Nothing on the page reads');
    expect(selected()).toBe('');
    const half = highlight({ value: 'Fixing Errors … nowhere at all' });
    expect(half.message).toContain('but not “nowhere at all”');
  });

  it('only looks when asked to probe, and needs page control', () => {
    expect(highlight({ value: 'known errors', probe: true }).state).toBe('done');
    expect(selected()).toBe('');
    expect(highlight({ value: 'known errors', control: false }).state).toBe('failed');
    expect(selected()).toBe('');
  });
});
