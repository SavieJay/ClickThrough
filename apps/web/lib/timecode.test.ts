import { describe, expect, it } from 'vitest';
import { formatTimecode, parseTimecode } from './timecode';

describe('timecodes', () => {
  it('formats seconds as m:ss.t', () => {
    expect(formatTimecode(0)).toBe('0:00.0');
    expect(formatTimecode(1.5)).toBe('0:01.5');
    expect(formatTimecode(75.54)).toBe('1:15.5');
    expect(formatTimecode(59.96)).toBe('1:00.0');
    expect(formatTimecode(3725)).toBe('62:05.0');
    expect(formatTimecode(-3)).toBe('0:00.0');
  });

  it('reads m:ss.t, plain seconds and h:mm:ss', () => {
    expect(parseTimecode('1:15.5')).toBe(75.5);
    expect(parseTimecode(' 0:07 ')).toBe(7);
    expect(parseTimecode('75.5')).toBe(75.5);
    expect(parseTimecode('1:02:03')).toBe(3723);
    expect(parseTimecode('0:01.25')).toBe(1.3);
    expect(parseTimecode(formatTimecode(42.3))).toBe(42.3);
  });

  it('rejects anything else', () => {
    for (const bad of ['', 'soon', '1:75', '1:2:3:4', '-1', '1.2.3', ':30', '1:'])
      expect(parseTimecode(bad), bad).toBeNull();
  });
});
