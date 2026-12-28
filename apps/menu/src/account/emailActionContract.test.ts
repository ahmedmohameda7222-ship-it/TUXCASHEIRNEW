import { describe, expect, it } from 'vitest';
import { captureEmailAction, parseEmailAction } from './emailActionContract';

const token = 'pkce_' + 'a'.repeat(56);
describe('customer email action link', () => {
  it('permits only purpose-specific signup and recovery; rejects generic email and duplicate/extra fields', () => {
    expect(parseEmailAction('#type=signup&token_hash=' + token)).toEqual({
      type: 'signup',
      tokenHash: token,
    });
    expect(parseEmailAction('#token_hash=' + token + '&type=recovery')).toEqual({
      type: 'recovery',
      tokenHash: token,
    });
    for (const fragment of [
      '#type=email&token_hash=' + token,
      '#type=invite&token_hash=' + token,
      '#type=signup&type=recovery&token_hash=' + token,
      '#type=signup&token_hash=' + token + '&next=https://example.invalid/',
      '#type=signup&token_hash=' + token + '&token_hash=' + token,
      '#type=recovery&token_hash=short',
      '#type=recovery&token_hash=' + token + '%0A',
      '#type=recovery&token_hash=' + token + '%3F',
    ])
      expect(parseEmailAction(fragment)).toBeNull();
  });
  it('removes fragment and any query from browser history before verification and never reads other routes', () => {
    const seen: string[] = [];
    const loc = {
      pathname: '/account/email-action',
      search: '',
      hash: '#type=recovery&token_hash=' + token,
    };
    expect(captureEmailAction(loc, (path) => seen.push(path))).toEqual({
      type: 'recovery',
      tokenHash: token,
    });
    expect(seen).toEqual(['/account/email-action']);
    expect(
      captureEmailAction({ ...loc, search: '?next=/account' }, (path) => seen.push(path)),
    ).toBeNull();
    expect(seen).toEqual(['/account/email-action', '/account/email-action']);
    expect(
      captureEmailAction({ ...loc, pathname: '/account/reset' }, () => {
        throw Error('wrong route touched');
      }),
    ).toBeNull();
  });
});
