import { test, expect } from '@playwright/test';
import { DEMO, signIn, openBoard, column, card, dragCardToColumn } from './helpers';

/**
 * Two real browsers (separate cookie jars = separate users) on the same board.
 * Everything Bob sees here arrives over WebSockets: his page never reloads.
 */
test.describe('two people on one board', () => {
  let alice;
  let bob;

  test.beforeEach(async ({ browser }) => {
    alice = await (await browser.newContext()).newPage();
    bob = await (await browser.newContext()).newPage();
    await signIn(alice, DEMO.alice);
    await signIn(bob, DEMO.bob);
    await openBoard(alice, 'Product Roadmap');
    await openBoard(bob, 'Product Roadmap');
  });

  test.afterEach(async () => {
    await alice.context().close();
    await bob.context().close();
  });

  test('each sees the other in the presence list, and it updates when one leaves', async () => {
    const alicePresence = alice.getByRole('status', { name: 'People on this board' });
    await expect(alicePresence).toContainText('1 other here');
    await expect(bob.getByRole('status', { name: 'People on this board' })).toContainText('1 other here');

    await bob.context().close();
    await expect(alicePresence).toContainText('Only you');
    bob = await (await alice.context().browser().newContext()).newPage(); // for afterEach
  });

  test('a drag-and-drop move shows up live for the teammate, with a "moved this" badge', async () => {
    const title = 'Keyboard shortcuts cheat sheet';
    await expect(column(bob, 'Backlog').locator(card(bob, title))).toBeVisible();

    await dragCardToColumn(alice, title, 'Done');
    await expect(column(alice, 'Done').locator(card(alice, title))).toBeVisible();

    await expect(column(bob, 'Done').locator(card(bob, title))).toBeVisible();
    await expect(card(bob, title)).toContainText('Alice moved this');

    // The move is persisted: a fresh load shows the card in Done.
    await bob.reload();
    await expect(column(bob, 'Done').locator(card(bob, title))).toBeVisible();
  });

  test('a task created by one appears for the other without a reload', async () => {
    const title = `Live task ${Date.now()}`;
    await alice.getByRole('button', { name: 'New task' }).click();
    await alice.getByPlaceholder('Task title').fill(title);
    await alice.getByRole('button', { name: 'Create task' }).click();

    await expect(column(bob, 'Backlog').locator(card(bob, title))).toBeVisible();
    await expect(card(bob, title)).toContainText('Alice created this');
  });

  test('comments appear live in the open task panel', async () => {
    const title = 'Usage-based billing research';
    await card(alice, title).click();
    await card(bob, title).click();
    const text = `Ship it? ${Date.now()}`;
    await alice.getByPlaceholder('Leave a comment…').fill(text);
    await alice.getByRole('button', { name: 'Send comment' }).click();
    await expect(bob.getByText(text)).toBeVisible();
  });

  test('a simultaneous edit is caught as a conflict instead of silently overwriting', async () => {
    const title = 'SAML SSO for enterprise plan';
    await card(alice, title).click();
    await card(bob, title).click();

    // Bob starts typing first...
    const bobTitle = bob.getByPlaceholder('Task title');
    await bobTitle.fill('SAML SSO (Bob draft)');

    // ...but Alice saves first.
    const aliceTitle = alice.getByPlaceholder('Task title');
    await aliceTitle.fill('SAML + SCIM for enterprise');
    await alice.getByRole('button', { name: /^Save/ }).click();
    await expect(alice.getByText('Saved')).toBeVisible();

    // Bob is warned while editing, and his save is refused with a choice.
    await expect(bob.getByText(/Saving may conflict/)).toBeVisible();
    await bob.getByRole('button', { name: /^Save/ }).click();
    await expect(bob.getByRole('button', { name: 'Overwrite with mine' })).toBeVisible();

    await bob.getByRole('button', { name: 'Discard mine' }).click();
    await expect(bobTitle).toHaveValue('SAML + SCIM for enterprise');
  });
});
