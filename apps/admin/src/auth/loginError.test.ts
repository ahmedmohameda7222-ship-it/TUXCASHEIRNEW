import { describe, expect, it } from 'vitest';
import { AdminApiError } from '../lib/adminApi';
import { loginErrorMessage } from './loginError';
describe('Admin login feedback', () => {
  it('distinguishes incorrect PIN, rate limit, and server unavailability', () => {
    expect(loginErrorMessage(new AdminApiError(401, 'invalid_pin'))).toMatch(/Incorrect PIN/i);
    expect(loginErrorMessage(new AdminApiError(429, 'too_many_pin_attempts'))).toMatch(
      /Too many attempts/i,
    );
    expect(loginErrorMessage(new AdminApiError(502, 'admin_backend_unavailable'))).toMatch(
      /temporarily unavailable/i,
    );
    expect(loginErrorMessage(new TypeError('Failed to fetch'))).toMatch(/connection/i);
  });
});
