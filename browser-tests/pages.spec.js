import { test, expect } from './fixtures.js';
import { fullData } from './data.js';

const PAGES = {
  '/dashboard': 'Dashboard',
  '/review': 'Monthly Review',
  '/subscriptions': 'Subscriptions',
  '/calendar': 'Bills Calendar',
  '/spending': 'Spending',
  '/income': 'Income',
  '/trends': 'Trends',
  '/budgets': 'Budgets',
  '/mortgage': 'Mortgage',
  '/property-tax': 'Property Tax',
  '/net-worth': 'Net Worth',
  '/hsa': 'HSA Receipts',
  '/policies': 'Bills & Policies',
  '/taxes': 'Taxes',
  '/vault': 'Family Documents',
  '/pay': 'Market Pay',
  '/import': 'Import Transactions',
  '/bank-sync': 'Bank Sync',
  '/settings': 'Settings',
};

// The fixtures fail a test when a page throws or logs an error
async function openEveryPage(page, check = async () => {}) {
  for (const [path, title] of Object.entries(PAGES)) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await check(path);
  }
}

test('every page opens without any data', async ({ page }) => {
  await openEveryPage(page);
});

test('every page opens with data', async ({ page, server }) => {
  await server.seed(fullData());
  await openEveryPage(page);
});

test('no page scrolls sideways on a phone', async ({ page, server }) => {
  await server.seed(fullData());
  await page.setViewportSize({ width: 390, height: 844 });
  await openEveryPage(page, async (path) => {
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect.soft(extra, `${path}: pixels past the edge`).toBeLessThanOrEqual(0);
  });
});

test('links, back and unknown addresses', async ({ page }) => {
  await page.goto('/nowhere');
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole('link', { name: 'Trends' }).click();
  await expect(page.getByRole('heading', { name: 'Trends' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
});
