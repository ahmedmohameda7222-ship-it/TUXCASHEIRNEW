import { describe, expect, it } from 'vitest';
import type { OwnerProfile } from '@tux/admin-contracts';
import { mayRemoveOwner } from './OwnerProfiles';
const owner = (employeeId: string, active = true, loginConfigured = true): OwnerProfile => ({
  employeeId,
  displayName: employeeId,
  active,
  loginConfigured,
  profileVersion: 1,
});
describe('owner access controls', () => {
  it('only lets another owner remove an active profile while a working login remains', () => {
    const actor = owner('actor'),
      target = owner('target');
    expect(mayRemoveOwner([actor, target], actor.employeeId, target)).toBe(true);
    expect(mayRemoveOwner([actor, target], actor.employeeId, actor)).toBe(false);
    expect(mayRemoveOwner([target, owner('actor', true, false)], 'actor', target)).toBe(false);
    expect(
      mayRemoveOwner([actor, owner('removed', false)], actor.employeeId, owner('removed', false)),
    ).toBe(false);
  });
});
