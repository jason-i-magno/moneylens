import { test, expect, field, summary, TODAY } from './fixtures.js';
import { smallData } from './data.js';

const CSV = {
  name: 'usbank.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from([
    'Date,Transaction,Name,Memo,Amount',
    '2026-03-02,CREDIT,EXAMPLE EMPLOYER PAYROLL,,1000.00',
    '2026-03-05,DEBIT,EXAMPLE GROCERY,,-60.25',
    '2026-03-06,DEBIT,AMEX EPAYMENT,,-300.00',
  ].join('\n')),
};

async function previewCsv(page) {
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(CSV);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: /^Preview/ })).toBeVisible();
}

test('importing a bank CSV, then the same file again', async ({ page, server }) => {
  await server.seed(smallData());
  await previewCsv(page);
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Import 3 Transactions' }).click();

  // The card payment is listed, but it's a transfer, so no total counts it
  await expect(page).toHaveURL(/\/spending$/);
  await expect(page.locator('.transaction-row')).toHaveCount(3);
  await expect(page.locator('.page-subtitle')).toContainText('$100.25 (excl. transfers)');
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(summary(page, 'Monthly Income')).toHaveText('$1,000.00');
  await expect(summary(page, 'Total Spending')).toHaveText('$100.25');
  await expect(summary(page, 'Remaining')).toHaveText('$899.75');
  await expect.poll(async () => (await server.stored()).transactions.length).toBe(4);

  await previewCsv(page);
  await expect(page.locator('.preview-summary')).toContainText('0 to import');
  await expect(page.locator('.preview-summary')).toContainText('3 suspected duplicates');
});

test('adding, editing and deleting a transaction', async ({ page, server }) => {
  await server.seed(smallData());
  await page.goto('/spending');
  await page.getByRole('button', { name: '+ Add' }).click();
  const form = page.locator('.modal-content');
  const save = form.getByRole('button', { name: 'Save' });
  // The local date, although it's already tomorrow in UTC
  await expect(field(form, 'Date')).toHaveValue(TODAY);
  await expect(save).toBeDisabled();
  await field(form, 'Description').fill('Example Diner');
  await field(form, 'Amount').fill('12.5');
  await field(form, 'Category').selectOption('dining');
  await save.click();
  await expect(page.locator('.page-subtitle')).toContainText('$52.50');

  const row = page.locator('.transaction-row', { hasText: 'Example Diner' });
  await row.getByRole('button', { name: 'Edit' }).click();
  await field(form, 'Amount').fill('20');
  await save.click();
  await expect(page.locator('.page-subtitle')).toContainText('$60.00');

  // Still there after a reload, so it was saved
  await expect.poll(async () => (await server.stored()).transactions.find((t) => t.name === 'Example Diner')?.amount).toBe(20);
  await page.reload();
  await row.getByRole('button', { name: 'Del' }).click();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => (await server.stored()).transactions.length).toBe(1);
});

test('setting a budget', async ({ page, server }) => {
  await server.seed(smallData());
  await page.goto('/budgets');
  await page.getByRole('button', { name: '+ Set Budget' }).click();
  const form = page.locator('.modal-content');
  await field(form, 'Category').selectOption('groceries');
  await field(form, 'Monthly Budget').fill('100');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(summary(page, 'Budgeted')).toHaveText('$100.00');
  await expect(summary(page, 'Spent')).toHaveText('$40.00');
  await expect(summary(page, 'Left')).toHaveText('$60.00');
  await expect.poll(async () => (await server.stored()).budgets).toEqual({ groceries: 100 });
});
