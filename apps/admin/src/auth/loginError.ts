import { AdminApiError } from '../lib/adminApi';

export function loginErrorMessage(error: unknown): string {
  if (error instanceof AdminApiError) {
    if (error.status === 401 && error.errorCode === 'invalid_pin')
      return 'Incorrect PIN. Check your PIN and try again.';
    if (error.status === 429)
      return 'Too many attempts. Please wait up to 15 minutes before trying again.';
    if (error.status >= 500) return 'Sign-in is temporarily unavailable. Please try again later.';
  }
  if (error instanceof TypeError) return 'Check your internet connection and try again.';
  return 'PIN could not be verified. Please try again.';
}
