import { expect, test } from '@playwright/test';

for (const width of [320, 390, 1440]) {
  test(`password visibility is independent, keyboard accessible, and masked after switching views at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    let requests = 0;
    await page.route(/^https:\/\//, async (route) => {
      if (route.request().method() === 'POST') requests++;
      return route.abort();
    });
    await page.goto('/account');
    const account = page.getByRole('region', { name: 'Customer account' });
    const password = account.getByLabel('Password', { exact: true });
    const show = account.getByRole('button', { name: 'Show password', exact: true });
    await expect(password).toHaveAttribute('type', 'password');
    await password.fill('fixture-secret');
    await password.evaluate((input: HTMLInputElement) => {
      input.focus();
      input.setSelectionRange(3, 7);
    });
    await expect(show).toHaveAttribute('aria-pressed', 'false');
    await show.click();
    await expect(password).toHaveAttribute('type', 'text');
    await expect(password).toHaveValue('fixture-secret');
    await expect(password).toBeFocused();
    expect(
      await password.evaluate((input: HTMLInputElement) => [
        input.selectionStart,
        input.selectionEnd,
      ]),
    ).toEqual([3, 7]);
    const hide = account.getByRole('button', { name: 'Hide password', exact: true });
    await expect(hide).toHaveAttribute('aria-pressed', 'true');
    await hide.focus();
    await page.keyboard.press('Space');
    await expect(password).toHaveAttribute('type', 'password');
    await expect(show).toBeFocused();
    expect(requests).toBe(0);
    await show.click();
    await account.getByRole('button', { name: 'Create account' }).click();
    await expect(password).toHaveAttribute('type', 'password');
    await expect(password).toHaveValue('');
    const confirmation = account.getByLabel('Confirm password', { exact: true });
    await password.fill('fixture-secret');
    await confirmation.fill('different-secret');
    await show.click();
    await expect(confirmation).toHaveAttribute('type', 'password');
    await account.getByRole('button', { name: 'Show confirm password', exact: true }).click();
    await expect(confirmation).toHaveAttribute('type', 'text');
    await expect(confirmation).toHaveValue('different-secret');
    await account.getByLabel('Your name').fill('Fixture customer');
    await account.getByLabel('Contact number').fill('01012345678');
    await account.getByLabel('Email', { exact: true }).fill('fixture@example.invalid');
    await account.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(account.getByRole('alert')).toContainText('Passwords do not match');
    expect(requests).toBe(0);
    await account.getByRole('button', { name: 'Hide password', exact: true }).click();
    await expect(password).toHaveAttribute('type', 'password');
    await expect(confirmation).toHaveAttribute('type', 'text');
    await account.getByRole('button', { name: 'Hide confirm password', exact: true }).click();
    await expect(confirmation).toHaveAttribute('type', 'password');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`password-eye-${width}.png`), fullPage: true });
    await account.getByRole('button', { name: 'Already have an account? Sign in' }).click();
    await expect(password).toHaveValue('');
    await expect(password).toHaveAttribute('type', 'password');
    await expect(confirmation).toHaveCount(0);
  });
}
