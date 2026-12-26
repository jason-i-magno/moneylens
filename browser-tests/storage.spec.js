import { test, expect, field } from './fixtures.js';
import { smallData } from './data.js';

async function addTransaction(page, name) {
  await page.getByRole('button', { name: '+ Add' }).click();
  const form = page.locator('.modal-content');
  await field(form, 'Description').fill(name);
  await field(form, 'Amount').fill('5');
  await form.getByRole('button', { name: 'Save' }).click();
}
const names = async (server) => (await server.stored()).transactions.map((t) => t.name).sort();

test("moving this browser's data to the server", async ({ page, server }) => {
  await page.goto('/spending');
  await addTransaction(page, 'Kept in the browser');
  expect(await server.stored()).toBeFalsy();
  await page.goto('/settings');
  await page.getByRole('button', { name: "Move This Browser's Data to the Server" }).click();
  await expect(page.getByRole('button', { name: 'Show Earlier Versions' })).toBeVisible();
  expect(await names(server)).toEqual(['Kept in the browser']);
  await page.goto('/spending');
  await expect(page.locator('.transaction-row', { hasText: 'Kept in the browser' })).toBeVisible();
});

test("a window with old data doesn't overwrite another window's change", async ({ page, server }) => {
  await server.seed(smallData());
  await page.goto('/spending');
  await expect(page.locator('.transaction-row')).toHaveCount(1);
  const other = await server.stored();
  other.transactions.push({ ...other.transactions[0], id: 'tx_2', name: 'From another window' });
  await server.seed(other);

  await addTransaction(page, 'On old data');
  await expect(page.locator('.save-notice')).toContainText('changed in another window');
  await expect(page.locator('.transaction-row', { hasText: 'From another window' })).toBeVisible();
  await expect(page.locator('.transaction-row', { hasText: 'On old data' })).toHaveCount(0);

  await addTransaction(page, 'On new data');
  await expect.poll(() => names(server)).toEqual(['EXAMPLE MARKET', 'From another window', 'On new data']);
});

test('a save that fails is sent again', async ({ page, server }) => {
  await server.seed(smallData());
  await page.goto('/spending');
  await page.route('**/api/data/save', (route) => route.abort());
  await addTransaction(page, 'Saved late');
  await expect(page.locator('.save-notice')).toContainText('Not saved yet');
  await page.unroute('**/api/data/save');
  await expect(page.locator('.save-notice')).toHaveCount(0, { timeout: 15_000 });
  expect(await names(server)).toEqual(['EXAMPLE MARKET', 'Saved late']);
});

test("without the server, a browser that uses it says so instead of showing old data", async ({ page, server }) => {
  await server.seed(smallData());
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.route('**/api/data/load', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { name: "Can't load your data" })).toBeVisible();
  await page.unroute('**/api/data/load');
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
});

test("a wrong backup file is refused, and an earlier version can be restored", async ({ page, server }) => {
  await server.seed(smallData());
  await server.seed({ ...smallData(), transactions: [] });
  await page.goto('/settings');
  await page.locator('input[accept=".json"]').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"loans":[]}') });
  await expect(page.locator('.error-text')).toContainText("isn't a MoneyLens JSON backup");
  expect(await names(server)).toEqual([]);

  await page.getByRole('button', { name: 'Show Earlier Versions' }).click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('button', { name: 'Replace current data?' }).click();
  await expect.poll(() => names(server)).toEqual(['EXAMPLE MARKET']);
});
