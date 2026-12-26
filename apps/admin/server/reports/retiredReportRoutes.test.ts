import { describe, expect, it, vi } from 'vitest';
import type * as AdminAuthService from '../adminAuthService.js';
import type { AdminRequest, AdminResponse } from '../http.js';
import { handleReportsRequest } from './reportApi.js';
const state = vi.hoisted(() => ({ csrf: vi.fn(), fetch: vi.fn() }));
vi.mock('../env.js', () => ({
  getAdminServerEnv: () => ({
    supabaseUrl: 'https://mock.supabase.test',
    serviceRoleKey: 'mock-key',
  }),
}));
vi.mock('../adminAuthService.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AdminAuthService>()),
  loadAdminSession: async () => ({
    principal: {
      employeeId: 'owner',
      businessId: 'business',
      role: 'OWNER',
      permissions: ['reports.view', 'settings.manage'],
      shopIds: [],
    },
  }),
  requireSessionCsrf: state.csrf,
}));
function request(body: Record<string, unknown>, origin = 'https://admin.test') {
  return {
    method: 'POST',
    url: '/api/admin/reports',
    body,
    headers: {
      cookie: `tux_admin_session=${'ab'.repeat(32)}`,
      origin,
      host: 'admin.test',
      'x-tux-admin-csrf': 'session-csrf',
    },
  } as unknown as AdminRequest;
}
function capture() {
  let status = 200;
  let body = '';
  const response = {
    get statusCode() {
      return status;
    },
    set statusCode(v: number) {
      status = v;
    },
    setHeader() {
      return response;
    },
    end(v: unknown) {
      body = String(v);
      return response;
    },
  } as unknown as AdminResponse;
  return { response, status: () => status, json: () => JSON.parse(body) };
}
describe('Retired Reports mutations and legacy export', () => {
  it.each([
    { type: 'report.view.save' },
    { type: 'report.view.delete' },
    { type: 'report.target.set' },
    { view: 'pdf-export', kind: 'all-authorized' },
    { view: 'pdf-export', kind: 'current' },
  ])('returns 410 without accessing the database for %j', async (body) => {
    vi.stubGlobal('fetch', state.fetch);
    state.fetch.mockClear();
    state.csrf.mockClear();
    const c = capture();
    await handleReportsRequest(request(body), c.response);
    expect(c.status()).toBe(410);
    expect(c.json()).toEqual({ error: 'report_feature_retired' });
    expect(state.csrf).toHaveBeenCalledWith(expect.anything(), 'session-csrf');
    expect(state.fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('still rejects cross-origin retired commands before processing the body', async () => {
    const c = capture();
    await handleReportsRequest(
      request({ type: 'report.target.set' }, 'https://cross.test'),
      c.response,
    );
    expect(c.status()).toBe(403);
    expect(c.json()).toEqual({ error: 'origin_not_allowed' });
  });
});
