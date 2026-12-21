import { describe, expect, it } from 'vitest';
import { ALERT_EVENT, ARMED_ALERT_SOUND_KEY } from '@orbital/shared/alerts';
import {
  alertSoundName,
  parseAlertFrame,
  parseAlertSoundSetting,
  parseOpenSession,
  RUNG_MEMORY,
  RungAlerts,
  shouldRing,
  soundNamesOf,
} from '../src/lib/armedAlert';

const ring = (over: Record<string, unknown> = {}) => ({
  topic: 'sessions',
  event: ALERT_EVENT,
  sessionId: 's1',
  alert: { id: 'a1', sessionId: 's1', title: 'ui-kit', body: 'Finished step 2.', ...over },
});

describe('parseAlertFrame', () => {
  it('reads a ring off the sessions topic', () => {
    expect(parseAlertFrame(ring())).toEqual({ id: 'a1', sessionId: 's1', title: 'ui-kit', body: 'Finished step 2.' });
  });

  it('ignores every other frame', () => {
    expect(parseAlertFrame({ topic: 'sessions', event: 'status', sessionId: 's1', status: 'idle' })).toBeNull();
    expect(parseAlertFrame({ ...ring(), topic: 'errors' })).toBeNull();
    expect(parseAlertFrame(null)).toBeNull();
    expect(parseAlertFrame('alert')).toBeNull();
  });

  it('drops a ring nobody could place', () => {
    expect(parseAlertFrame(ring({ id: '' }))).toBeNull();
    expect(parseAlertFrame(ring({ title: 7 }))).toBeNull();
    expect(parseAlertFrame({ ...ring(), sessionId: undefined, alert: { id: 'a1', title: 't' } })).toBeNull();
    expect(parseAlertFrame({ ...ring(), alert: null })).toBeNull();
  });

  it('takes the frame’s session when the alert leaves it out, and an empty body when it has none', () => {
    expect(parseAlertFrame({ ...ring(), alert: { id: 'a1', title: 't' } })).toEqual({ id: 'a1', sessionId: 's1', title: 't', body: '' });
  });
});

describe('RungAlerts', () => {
  it('rings an id once', () => {
    const rung = new RungAlerts();
    expect(rung.first('a1')).toBe(true);
    expect(rung.first('a1')).toBe(false);
    expect(rung.first('a2')).toBe(true);
  });

  it('forgets the oldest past its memory', () => {
    const rung = new RungAlerts();
    for (let i = 0; i <= RUNG_MEMORY; i++) rung.first(`a${i}`);
    expect(rung.first('a0')).toBe(true);
    expect(rung.first(`a${RUNG_MEMORY}`)).toBe(false);
  });
});

describe('shouldRing', () => {
  it('rings with no Orbital window focused', () => {
    expect(shouldRing('s1', { kind: 'none' })).toBe(true);
  });

  it('stays quiet for the session open in the focused main window, and rings for any other', () => {
    expect(shouldRing('s1', { kind: 'main', openSessionId: 's1' })).toBe(false);
    expect(shouldRing('s1', { kind: 'main', openSessionId: 's2' })).toBe(true);
    expect(shouldRing('s1', { kind: 'main', openSessionId: null })).toBe(true);
  });

  it('stays quiet in the session’s own focused window, and rings over another session’s', () => {
    expect(shouldRing('s1', { kind: 'session-window', sessionId: 's1' })).toBe(false);
    expect(shouldRing('s1', { kind: 'session-window', sessionId: 's2' })).toBe(true);
  });
});

describe('parseOpenSession', () => {
  it('takes a non-empty string and reads anything else as none', () => {
    expect(parseOpenSession('s1')).toBe('s1');
    for (const bad of ['', null, undefined, 7, ['s1'], { id: 's1' }]) expect(parseOpenSession(bad)).toBeNull();
  });
});

describe('soundNamesOf', () => {
  it('lists the files with the extension by name, sorted, without hidden ones', () => {
    expect(soundNamesOf(['Ping.aiff', 'Glass.aiff', '.DS_Store', '._Glass.aiff', 'readme.txt', 'Basso.aiff'], '.aiff')).toEqual([
      'Basso',
      'Glass',
      'Ping',
    ]);
  });

  it('leaves out a bare extension', () => {
    expect(soundNamesOf(['.aiff', 'Tink.aiff'], '.aiff')).toEqual(['Tink']);
  });
});

describe('alertSoundName', () => {
  const available = ['Basso', 'Glass', 'Ping'];

  it('plays the sound asked for when the folder has it', () => {
    expect(alertSoundName('Ping', available, 'Glass')).toBe('Ping');
  });

  it('falls back to the default for a missing, empty or foreign name', () => {
    for (const asked of ['Sosumi', '', '../../../bin/sh', 'Ping.aiff', '/System/Library/Sounds/Ping', null, 3]) {
      expect(alertSoundName(asked, available, 'Glass')).toBe('Glass');
    }
  });

  it('falls back to the first sound when the default is gone too, and to nothing in an empty folder', () => {
    expect(alertSoundName('Sosumi', ['Basso', 'Ping'], 'Glass')).toBe('Basso');
    expect(alertSoundName('Glass', [], 'Glass')).toBeNull();
  });
});

describe('parseAlertSoundSetting', () => {
  it('reads the Mac’s sound out of the settings, empty when unset', () => {
    expect(parseAlertSoundSetting({ [ARMED_ALERT_SOUND_KEY]: 'Ping' })).toBe('Ping');
    expect(parseAlertSoundSetting({})).toBe('');
    expect(parseAlertSoundSetting({ [ARMED_ALERT_SOUND_KEY]: 4 })).toBe('');
    expect(parseAlertSoundSetting(null)).toBe('');
  });
});

