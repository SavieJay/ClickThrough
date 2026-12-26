import { describe, expect, it } from 'vitest';
import { applyStrings, collectConfigStrings, collectSettingsStrings } from './content-strings';
import { parseTranscript, parseVtt, textToCues, toVtt } from './vtt';

describe('content strings', () => {
  const config = {
    prompt: 'Pick one',
    options: [
      { id: 'a', label: 'Left', correct: true },
      { id: 'b', label: 'Right', correct: false },
    ],
    action: { type: 'link', url: 'https://example.com' },
  };
  it('collects only viewer-facing text', () => {
    expect(collectConfigStrings(config)).toEqual({
      prompt: 'Pick one',
      'options.0.label': 'Left',
      'options.1.label': 'Right',
    });
    expect(
      collectSettingsStrings({
        endScreen: { heading: 'Bye' },
        chapters: [{ time: 0, title: 'Intro' }],
      }),
    ).toEqual({ 'endScreen.heading': 'Bye', 'chapters.0.title': 'Intro' });
  });
  it('collects button text but never an API request body', () => {
    expect(
      collectConfigStrings({
        label: 'Book a call',
        tooltip: 'Takes 2 minutes',
        action: {
          type: 'api',
          url: 'https://api.example.com',
          body: '{"key":"SECRET"}',
          save: [],
        },
      }),
    ).toEqual({ label: 'Book a call', tooltip: 'Takes 2 minutes' });
    expect(
      collectConfigStrings({ action: { type: 'card', title: 'Offer', linkLabel: 'Get it' } }),
    ).toEqual({ 'action.title': 'Offer', 'action.linkLabel': 'Get it' });
  });
  it('applies translations without adding keys or changing types', () => {
    const out = applyStrings(config, {
      prompt: 'Elige uno',
      'options.0.label': 'Izquierda',
      'options.0.correct': 'yes',
      'nope.deep': 'x',
      '__proto__.polluted': 'x',
    });
    expect(out.prompt).toBe('Elige uno');
    expect(out.options[0]!.label).toBe('Izquierda');
    expect(out.options[0]!.correct).toBe(true);
    expect(config.prompt).toBe('Pick one');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('vtt', () => {
  it('round-trips text literally (markup is escaped, not interpreted)', () => {
    const vtt = toVtt([{ start: 1.5, end: 62.25, text: 'Hello <b>there</b> & you' }]);
    expect(vtt).toContain('00:00:01.500 --> 00:01:02.250');
    expect(vtt).toContain('&lt;b&gt;');
    expect(parseVtt(vtt)).toEqual([{ start: 1.5, end: 62.25, text: 'Hello <b>there</b> & you' }]);
  });
  it('spreads untimed text over the duration', () => {
    const cues = textToCues('One two. Three four five six!', 10);
    expect(cues).toHaveLength(2);
    expect(cues[1]!.end).toBeCloseTo(10);
    expect(parseTranscript('WEBVTT\n\n00:00.000 --> 00:02.000\nHi', 5)).toHaveLength(1);
  });
});
