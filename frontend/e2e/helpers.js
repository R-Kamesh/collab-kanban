import { expect } from '@playwright/test';

export const DEMO = {
  alice: { email: 'alice@demo.test', name: 'Alice Admin' },
  bob: { email: 'bob@demo.test', name: 'Bob Builder' },
  carol: { email: 'carol@demo.test', name: 'Carol Chen' },
};
export const PASSWORD = 'Password123';

export async function signIn(page, user) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Open a board from the sidebar and wait until its columns and live connection are up. */
export async function openBoard(page, name) {
  await page.getByRole('link', { name: new RegExp(name) }).first().click();
  await expect(page).toHaveURL(/\/boards\//);
  await expect(column(page, 'Backlog')).toBeVisible();
  await expect(page.getByRole('status', { name: 'People on this board' })).toBeVisible();
}

export function column(page, title) {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

export function card(page, title) {
  return page.locator(`[aria-label$=": ${title}"]`);
}

/** Drag with real pointer events in small steps (dnd-kit needs movement past its 6 px threshold). */
export async function dragCardToColumn(page, title, columnTitle) {
  const source = card(page, title);
  const target = column(page, columnTitle);
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 25 });
  await page.mouse.move(to.x + to.width / 2, to.y + 90, { steps: 5 });
  await page.mouse.up();
}
