import { describe, it, expect } from 'vitest';
import {
  DICTATION_DEFAULT_VOCABULARY, DICTATION_PAUSE_MS_DEFAULT, DICTATION_PAUSE_MS_MAX, DICTATION_PAUSE_MS_MIN, DICTATION_SETTING,
  parseDictationSettings,
} from '../src/dictation.js';
import { AnswerMessage } from '../src/remote/messages.js';
import { isPerDeviceSetting, isSharedSetting } from '../src/sharedSettings.js';

const pause = (value: string) => parseDictationSettings({ [DICTATION_SETTING.pauseMs]: value }).pauseMs;

describe('parseDictationSettings', () => {
  it('gives the defaults for nothing set', () => {
    expect(parseDictationSettings({})).toEqual({
      enabled: false, language: 'cs', vocabulary: DICTATION_DEFAULT_VOCABULARY, model: 'large-v3-turbo-q5_0',
      after: 'insert', endsWith: 'tap', pauseMs: DICTATION_PAUSE_MS_DEFAULT,
    });
  });

  it('reads what is set', () => {
    expect(parseDictationSettings({
      dictation_enabled: 'true', dictation_language: 'auto', dictation_vocabulary: 'Orbital', dictation_model: 'large-v3-turbo',
      dictation_after: 'send', dictation_ends_with: 'pause', dictation_pause_ms: '2500',
    })).toEqual({
      enabled: true, language: 'auto', vocabulary: 'Orbital', model: 'large-v3-turbo',
      after: 'send', endsWith: 'pause', pauseMs: 2500,
    });
  });

  it('keeps an emptied vocabulary empty', () => {
    expect(parseDictationSettings({ [DICTATION_SETTING.vocabulary]: '' }).vocabulary).toBe('');
  });

  it('puts the pause on its grid and inside its range', () => {
    expect(pause('1700')).toBe(1500);
    expect(pause('1800')).toBe(2000);
    expect(pause('9000')).toBe(DICTATION_PAUSE_MS_MAX);
    expect(pause('10')).toBe(DICTATION_PAUSE_MS_MIN);
    expect(pause('abc')).toBe(DICTATION_PAUSE_MS_DEFAULT);
    expect(pause('')).toBe(DICTATION_PAUSE_MS_DEFAULT);
  });

  it('falls back to the default on an unknown value', () => {
    const read = parseDictationSettings({
      dictation_model: 'tiny', dictation_language: 'de', dictation_after: 'shout', dictation_ends_with: 'never',
    });
    expect(read).toEqual(parseDictationSettings({}));
  });
});

describe('the dictation keys', () => {
  it('shares the habit and keeps the rest on the device', () => {
    const { enabled, language, vocabulary, model, after, endsWith, pauseMs } = DICTATION_SETTING;
    for (const key of [enabled, language, vocabulary]) expect([isSharedSetting(key), isPerDeviceSetting(key)]).toEqual([true, false]);
    for (const key of [model, after, endsWith, pauseMs]) expect([isSharedSetting(key), isPerDeviceSetting(key)]).toEqual([false, true]);
  });
});

describe('the text answer to an audio blob', () => {
  it('keeps the text', () => {
    const message = { t: 'blob_put_done', id: 1, text: 'rebasni to' };
    expect(AnswerMessage.parse(message)).toEqual(message);
  });
});
