import { describe, expect, it, vi } from 'vitest';
import { ok, type OperationsSessionState } from '@tux/application';
import {
  parseEntityId,
  instant,
  type Shop,
  type ShopId,
  type WorkerId,
  type BusinessDayId,
  type Worker,
} from '@tux/domain';
import type { SupabaseDeviceSessionResolution } from '@tux/sync';
import { DesktopPinActivation } from './desktopPinActivation';
const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const otherId = parseEntityId<ShopId>('22222222-2222-4222-8222-222222222222');
const shop: Shop = { id: shopId, name: 'Independent restaurant', active: true };
const worker: Worker = {
  id: parseEntityId<WorkerId>('33333333-3333-4333-8333-333333333333'),
  shopId,
  displayName: 'Worker',
  pinHash: 'hash',
  active: true,
};
const remote = {
  shopId,
  deviceId: '44444444-4444-4444-8444-444444444444',
  accessToken: 'token',
  refreshToken: 'refresh',
  expiresAt: 9999999999,
};
const active: OperationsSessionState = {
  status: 'ACTIVE',
  shopId,
  businessDayId: parseEntityId<BusinessDayId>('55555555-5555-4555-8555-555555555555'),
  businessDayStartedAt: instant('2026-12-26T14:00:00Z'),
  operator: { id: worker.id, displayName: worker.displayName },
};
function fixture(
  params: {
    state?: OperationsSessionState;
    resolution?: SupabaseDeviceSessionResolution;
    shops?: Shop[];
    configuration?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const input = {
    session: {
      getState: vi.fn(async () =>
        ok(params.state ?? ({ status: 'CONFIGURATION_REQUIRED', message: 'first use' } as const)),
      ),
      submitPin: vi.fn(async () => ok(active)),
      submitAuthenticatedWorker: vi.fn(async () => {
        calls.push('sign-in');
        return ok(active);
      }),
    },
    closeLocalSession: vi.fn(async () => ok({ status: 'NO_ACTIVE_DAY', shopId } as const)),
    authenticateActivated: vi.fn(async () => ok(active)),
    authenticator: {
      authenticate: vi.fn(async () => ({ status: 'AUTHENTICATED' as const, worker })),
    },
    resolveDevice: vi.fn(
      async () => params.resolution ?? ({ status: 'NOT_ENROLLED', message: 'missing' } as const),
    ),
    bootstrap: vi.fn(async () => {
      calls.push('bootstrap');
      return { session: remote, shop, worker };
    }),
    saveDevice: vi.fn(async () => {
      calls.push('save');
    }),
    listActiveShops: vi.fn(async () => params.shops ?? []),
    installShop: vi.fn(async () => {
      calls.push('install');
    }),
    verifyDayBeforeResume: vi.fn(async (_shopId: ShopId, _offline: boolean) => false),
    syncConfiguration: vi.fn(async () => {
      calls.push('config');
      return params.configuration ?? true;
    }),
  };
  return { service: new DesktopPinActivation(input), input, calls };
}
describe('plug-and-play first login', () => {
  it('does not create a local day when canonical verification fails during bootstrap', async () => {
    const f = fixture();
    f.input.verifyDayBeforeResume.mockRejectedValue(new Error('Canonical conflict'));
    expect(await f.service.submitPin('1234')).toMatchObject({
      ok: false,
      error: { message: 'Canonical conflict' },
    });
    expect(f.input.session.submitAuthenticatedWorker).not.toHaveBeenCalled();
  });
  it('does not resume cached ACTIVE if its canonical day is unsafe', async () => {
    const f = fixture({
      state: active,
      shops: [shop],
      resolution: { status: 'VALID', session: remote },
    });
    f.input.verifyDayBeforeResume.mockRejectedValue(new Error('Canonical conflict'));
    expect(await f.service.getState()).toMatchObject({
      ok: false,
      error: { message: 'Canonical conflict' },
    });
    expect(f.input.closeLocalSession).not.toHaveBeenCalled();
  });
  it('resumes cached active work offline but fences a missing or rejected verified device', async () => {
    const offline = fixture({
      state: active,
      shops: [shop],
      resolution: { status: 'TRANSPORT_UNAVAILABLE', message: 'offline' },
    });
    expect(await offline.service.getState()).toEqual(ok(active));
    expect(offline.input.closeLocalSession).not.toHaveBeenCalled();
    const rejected = fixture({
      state: active,
      shops: [shop],
      resolution: { status: 'AUTHORITATIVELY_INVALID', message: 'revoked' },
    });
    expect(await rejected.service.getState()).toEqual(ok({ status: 'NO_ACTIVE_DAY', shopId }));
    expect(rejected.input.closeLocalSession).toHaveBeenCalledOnce();
  });
  it('uses the verified arbitrary restaurant, installs before persisting session and opens only after configuration', async () => {
    const f = fixture();
    expect(await f.service.submitPin('1234')).toEqual(ok(active));
    expect(f.input.installShop).toHaveBeenCalledWith(shop);
    expect(f.calls).toEqual(['bootstrap', 'install', 'save', 'config', 'sign-in']);
  });
  it('never accesses remote or local cached PIN if freshly installed and offline', async () => {
    const f = fixture({ resolution: { status: 'TRANSPORT_UNAVAILABLE', message: 'offline' } });
    expect((await f.service.submitPin('1234')).ok).toBe(false);
    expect(f.input.session.submitPin).not.toHaveBeenCalled();
    expect(f.input.authenticateActivated).not.toHaveBeenCalled();
  });
  it('does not open a business day when configuration cannot be installed', async () => {
    const f = fixture({ configuration: false });
    expect((await f.service.submitPin('1234')).ok).toBe(false);
    expect(f.input.session.submitAuthenticatedWorker).not.toHaveBeenCalled();
  });
  it('rejects a conflicting existing restaurant without overwriting local data or saved credentials', async () => {
    const f = fixture({ shops: [{ ...shop, id: otherId }] });
    expect((await f.service.submitPin('1234')).ok).toBe(false);
    expect(f.input.installShop).not.toHaveBeenCalled();
    expect(f.input.saveDevice).not.toHaveBeenCalled();
  });
  it('resumes first activation with verified saved session and actual stored restaurant rather than inventing a name', async () => {
    const f = fixture({ shops: [shop], resolution: { status: 'VALID', session: remote } });
    expect(await f.service.submitPin('1234')).toEqual(ok(active));
    expect(f.input.bootstrap).not.toHaveBeenCalled();
    expect(f.input.installShop).not.toHaveBeenCalled();
    expect(f.input.authenticator.authenticate).toHaveBeenCalledWith('1234');
  });
  it('permits existing activated offline authentication but never an authoritative rejection', async () => {
    const offline = fixture({
      state: { status: 'NO_ACTIVE_DAY', shopId },
      shops: [shop],
      resolution: { status: 'TRANSPORT_UNAVAILABLE', message: 'offline' },
    });
    expect(await offline.service.submitPin('1234')).toEqual(ok(active));
    expect(offline.input.authenticateActivated).toHaveBeenCalledWith('1234');
    const invalid = fixture({
      state: { status: 'NO_ACTIVE_DAY', shopId },
      shops: [shop],
      resolution: { status: 'AUTHORITATIVELY_INVALID', message: 'revoked' },
    });
    expect((await invalid.service.submitPin('1234')).ok).toBe(false);
    expect(invalid.input.authenticateActivated).not.toHaveBeenCalled();
    expect(invalid.input.bootstrap).not.toHaveBeenCalled();
  });
});
