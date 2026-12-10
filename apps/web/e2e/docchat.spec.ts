import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * The six user quotes from the brief, exercised through the browser.
 * Runs against the offline model: answers are extractive, but retrieval, the relevance gate,
 * citation checks, versioning and deletion are the real code paths.
 */

const fixture = (name: string) => path.join(__dirname, 'fixtures', name);
const PASSWORD = 'e2e-password-not-secret';

async function signUp(page: Page, label: string) {
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/app$/);
  return email;
}

async function uploadAndWait(page: Page, file: string, title: string) {
  await page.getByRole('link', { name: /^Documents/ }).click();
  await page.locator('input[type=file][multiple]').setInputFiles(fixture(file));
  const row = page.getByRole('listitem').filter({ hasText: title });
  await expect(row.getByText('Ready')).toBeVisible({ timeout: 45_000 });
  return row;
}

async function ask(page: Page, question: string) {
  const box = page.getByLabel('Your question');
  await box.fill(question);
  await box.press('Enter');
  // Wait for the streamed answer to be replaced by the saved one.
  await expect(page.getByRole('button', { name: 'Stop answering' })).toBeHidden({
    timeout: 30_000,
  });
}

test('cited answers, refusals, versions and deletion', async ({ page }) => {
  await signUp(page, 'alice');

  // "Long PDFs full of tables": upload, live progress, ready.
  const row = await uploadAndWait(page, 'handbook.pdf', 'handbook');
  await row.getByRole('link', { name: 'Ask' }).click();

  // "I need to see where each answer came from."
  await ask(page, 'How many weeks of parental leave do employees get?');
  await expect(page.getByText(/16 weeks/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Show source 1' }).click();
  const sources = page.getByRole('complementary', { name: 'Sources' });
  await expect(sources.getByText('p. 2')).toBeVisible();
  await expect(sources.getByRole('cell', { name: '16 weeks' })).toBeVisible();
  await sources.getByRole('button', { name: 'Close sources' }).click();

  // "A wrong answer is worse than no answer."
  await ask(page, 'Who won the football world cup in 1998?');
  await expect(page.getByText('Not found in your documents')).toBeVisible();

  // "Newer versions replace old ones."
  await page.getByRole('link', { name: /^Documents/ }).click();
  await page
    .locator('input[type=file]:not([multiple])')
    .first()
    .setInputFiles(fixture('handbook-v2.pdf'));
  await expect(page.getByText(/2 versions · using v2/)).toBeVisible({ timeout: 45_000 });
  await page.getByRole('link', { name: /How many weeks of parental/ }).click();
  await expect(page.getByText(/older version that has since been replaced/)).toBeVisible();
  await ask(page, 'How many weeks of parental leave do employees get?');
  await expect(page.getByText(/26 weeks/).first()).toBeVisible();

  // "When I delete something, it must be gone."
  await page.getByRole('link', { name: /^Documents/ }).click();
  await page.getByRole('button', { name: /^Delete handbook/ }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText('No documents yet')).toBeVisible();
  await page.getByRole('link', { name: /How many weeks of parental/ }).click();
  await expect(page.getByText(/answer was removed because a document/).first()).toBeVisible();
  await expect(page.getByText(/16 weeks|26 weeks/)).toHaveCount(0);
});

test('documents are private to their owner', async ({ browser }) => {
  const alice = await browser.newPage();
  await signUp(alice, 'owner');
  await uploadAndWait(alice, 'handbook.pdf', 'handbook');
  await alice.getByRole('link', { name: 'handbook', exact: true }).click();
  await expect(alice.getByText('What’s in this document')).toBeVisible();
  const docUrl = alice.url();

  const bob = await browser.newPage(); // separate context: separate cookies
  await signUp(bob, 'other');
  await bob.goto(docUrl);
  await expect(bob.getByText('Document not found')).toBeVisible();
  const res = await bob.request.get(docUrl.replace('/app/documents/', '/api/documents/') + '/file');
  expect(res.status()).toBe(404);
  await bob.goto('/app/documents');
  await expect(bob.getByText('No documents yet')).toBeVisible();
});

test('account deletion signs you out and removes the account', async ({ page }) => {
  const email = await signUp(page, 'leaver');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByLabel('Type "DELETE" to confirm').fill('DELETE');
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await expect(page).toHaveURL(/\/\?deleted=1$/);

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
});
