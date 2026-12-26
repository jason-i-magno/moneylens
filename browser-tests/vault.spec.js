import { test, expect } from './fixtures.js';

const PASSPHRASE = 'made up words for tests';
// A 1×1 image
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('the vault encrypts, locks and opens again', async ({ page, server }) => {
  await server.seed({ version: 3, transactions: [] });
  await page.goto('/vault');
  await page.getByLabel('New passphrase').fill(PASSPHRASE);
  await page.getByLabel('Same again').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Create the Vault' }).click();

  await page.locator('input[type=file]').setInputFiles({ name: 'scan.png', mimeType: 'image/png', buffer: PNG });
  await page.getByLabel('Kind of document').selectOption({ label: 'Passport' });
  await page.getByLabel('Title').fill('Example passport');
  // An ID document is never offered to Claude
  await expect(page.getByText('Claude never sees them')).toBeVisible();
  await page.getByRole('button', { name: 'Encrypt and Save' }).click();
  const row = page.locator('.receipt-row', { hasText: 'Example passport' });
  await expect(row).toBeVisible();

  // The server has only the encrypted description and file
  await expect.poll(async () => (await server.stored()).vault?.documents.length).toBe(1);
  const { vault } = await server.stored();
  expect(JSON.stringify(vault)).not.toMatch(/passport|scan\.png/i);
  const file = await server.api('vault/file', { fileId: vault.documents[0].fileId });
  expect(JSON.stringify(file)).not.toContain(PNG.toString('base64').slice(0, 20));

  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(row).toHaveCount(0);
  await page.getByLabel('Passphrase').fill('not the passphrase');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.error-text')).toBeVisible();
  await page.getByLabel('Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await row.getByRole('button', { name: 'View' }).click();
  await expect.poll(() => page.locator('.modal-content img').evaluate((img) => img.naturalWidth)).toBe(1);
});
