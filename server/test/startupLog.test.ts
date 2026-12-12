import { describe, expect, it } from 'vitest';
import { startupLines } from '../src/startupLog.js';

const base = { port: 4747, headless: false, desktopParent: false, servesWeb: false, devWebPort: 4839, apiToken: 'TOKEN' };
const leaks = (lines: string[]) => lines.some((l) => l.includes('TOKEN'));

describe('startupLines', () => {
  it('a server started by hand prints the link with the token', () => {
    expect(leaks(startupLines(base))).toBe(true);
    expect(startupLines({ ...base, servesWeb: true }).at(-1)).toContain('http://127.0.0.1:4747/api/auth?token=TOKEN');
  });
  it('a desktop shell as the parent gets the listening line only', () => {
    expect(startupLines({ ...base, desktopParent: true, servesWeb: true })).toEqual(['orbital server on http://127.0.0.1:4747']);
  });
  it('a headless server never prints the token, with or without the web app', () => {
    expect(leaks(startupLines({ ...base, headless: true }))).toBe(false);
    expect(leaks(startupLines({ ...base, headless: true, servesWeb: true }))).toBe(false);
  });
});
