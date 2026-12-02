import { test, expect } from '@playwright/test';
import { PASSWORD, signIn, DEMO } from './helpers';

test('a new user can register, stays signed in across reloads, and can sign out', async ({ page }) => {
  const email = `e2e.${Date.now()}@test.dev`;
  await page.goto('/register');
  await page.getByLabel('Name').fill('Erin Endtoend');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /create account/i }).click();

  // Registration creates a personal workspace and lands on the overview.
  await expect(page.getByText("Erin's Workspace").first()).toBeVisible();

  // The access token lives only in memory; a reload restores the session from the HttpOnly cookie.
  await page.reload();
  await expect(page.getByText("Erin's Workspace").first()).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);

  await page.getByTitle('Sign out').click();
  await expect(page).toHaveURL(/\/login/);
  await page.reload();
  await expect(page).toHaveURL(/\/login/);
});

test('wrong credentials show an error and keep the user on the sign-in page', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(DEMO.alice.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid email or password')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test('protected pages redirect to sign-in, then back after signing in', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, DEMO.alice);
  await expect(page.getByText('Product Roadmap').first()).toBeVisible();
});
