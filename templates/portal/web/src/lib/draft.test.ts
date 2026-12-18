import { describe, expect, test } from 'bun:test';
import { editHint, loadDraft, loadUnsent, saveDraft, saveUnsent } from './draft';

describe('drafts per channel', () => {
  test('a draft is kept per channel; an empty one is dropped', () => {
    saveDraft('lager', 'Halb');
    saveDraft('shop', 'Anders');
    expect(loadDraft('lager')).toBe('Halb');
    expect(loadDraft('shop')).toBe('Anders');
    saveDraft('lager', '');
    expect(window.sessionStorage.getItem('loopfactory.draft.lager')).toBeNull();
    expect(loadDraft('lager')).toBe('');
  });

  test('messages not sent are kept per channel; what is not one is left out', () => {
    saveUnsent('lager', [{ key: 'k-1', text: 'Eins' }, { key: 'k-2', text: 'Zwei', replyTo: 'm-1' }]);
    expect(loadUnsent('lager')).toEqual([{ key: 'k-1', text: 'Eins' }, { key: 'k-2', text: 'Zwei', replyTo: 'm-1' }]);
    window.sessionStorage.setItem('loopfactory.outbox.shop', JSON.stringify([{ key: 1 }, { key: 'k', text: 'ok' }, 'x']));
    expect(loadUnsent('shop')).toEqual([{ key: 'k', text: 'ok' }]);
    window.sessionStorage.setItem('loopfactory.outbox.shop', '{nope');
    expect(loadUnsent('shop')).toEqual([]);
    saveUnsent('lager', []);
    expect(window.sessionStorage.getItem('loopfactory.outbox.lager')).toBeNull();
  });

  test('the edit hint is unchanged', () => {
    expect(editHint('a', 'a')).toBe('unverändert');
  });
});
