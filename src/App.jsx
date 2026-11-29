import { lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import { useFinanceData } from './hooks/useFinanceData';
import { usePlaidSync } from './hooks/usePlaidSync';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Review = lazy(() => import('./pages/Review'));
const BillsCalendar = lazy(() => import('./pages/BillsCalendar'));
const Subscriptions = lazy(() => import('./pages/Subscriptions'));
const Spending = lazy(() => import('./pages/Spending'));
const Income = lazy(() => import('./pages/Income'));
const Trends = lazy(() => import('./pages/Trends'));
const Budgets = lazy(() => import('./pages/Budgets'));
const Mortgage = lazy(() => import('./pages/Mortgage'));
const NetWorth = lazy(() => import('./pages/NetWorth'));
const PropertyTax = lazy(() => import('./pages/PropertyTax'));
const HsaReceipts = lazy(() => import('./pages/HsaReceipts'));
const Policies = lazy(() => import('./pages/Policies'));
const Taxes = lazy(() => import('./pages/Taxes'));
const Vault = lazy(() => import('./pages/Vault'));
const MarketPay = lazy(() => import('./pages/MarketPay'));
const Import = lazy(() => import('./pages/Import'));
const BankSync = lazy(() => import('./pages/BankSync'));
const Settings = lazy(() => import('./pages/Settings'));

// store: where the data is kept (see src/utils/storage.js), opened before the app renders
export default function App({ store }) {
  const finance = useFinanceData(store);
  const { data } = finance;
  const plaidSync = usePlaidSync(finance);
  const bankSyncAlert = data.plaid.items.some((i) => i.lastError);

  return (
    <Routes>
      <Route
        element={
          <Layout
            bankSyncAlert={bankSyncAlert}
            saveState={finance.saveState}
            notice={finance.notice}
            onDismissNotice={finance.dismissNotice}
          />
        }
      >
        <Route path="/dashboard" element={<Dashboard data={data} />} />
        <Route path="/review" element={<Review data={data} />} />
        <Route
          path="/calendar"
          element={<BillsCalendar data={data} addBill={finance.addBill} updateBill={finance.updateBill} deleteBill={finance.deleteBill} />}
        />
        <Route
          path="/subscriptions"
          element={
            <Subscriptions
              data={data}
              addSubscription={finance.addSubscription}
              updateSubscription={finance.updateSubscription}
              deleteSubscription={finance.deleteSubscription}
            />
          }
        />
        <Route
          path="/spending"
          element={
            <Spending
              data={data}
              addTransaction={finance.addTransaction}
              updateTransaction={finance.updateTransaction}
              deleteTransaction={finance.deleteTransaction}
            />
          }
        />
        <Route
          path="/income"
          element={
            <Income
              data={data}
              updateTransaction={finance.updateTransaction}
              deleteTransaction={finance.deleteTransaction}
            />
          }
        />
        <Route path="/trends" element={<Trends data={data} />} />
        <Route
          path="/budgets"
          element={
            <Budgets
              data={data}
              setBudget={finance.setBudget}
              deleteBudget={finance.deleteBudget}
            />
          }
        />
        <Route path="/mortgage" element={<Mortgage data={data} finance={finance} />} />
        <Route path="/property-tax" element={<PropertyTax data={data} updatePropertyTax={finance.updatePropertyTax} />} />
        <Route path="/net-worth" element={<NetWorth data={data} finance={finance} />} />
        <Route path="/import" element={<Import data={data} finance={finance} />} />
        <Route
          path="/hsa"
          element={
            <HsaReceipts
              data={data}
              addReceipt={finance.addReceipt}
              updateReceipt={finance.updateReceipt}
              deleteReceipt={finance.deleteReceipt}
            />
          }
        />
        <Route
          path="/policies"
          element={
            <Policies
              data={data}
              addPolicy={finance.addPolicy}
              updatePolicy={finance.updatePolicy}
              deletePolicy={finance.deletePolicy}
              updatePolicies={finance.updatePolicies}
            />
          }
        />
        <Route
          path="/taxes"
          element={
            <Taxes
              data={data}
              updateTaxProfile={finance.updateTaxProfile}
              updateTaxYear={finance.updateTaxYear}
              addTaxDocument={finance.addTaxDocument}
              updateTaxDocument={finance.updateTaxDocument}
              deleteTaxDocument={finance.deleteTaxDocument}
              setTaxExplanation={finance.setTaxExplanation}
            />
          }
        />
        <Route
          path="/vault"
          element={
            <Vault
              data={data}
              createVaultData={finance.createVaultData}
              setVaultHeader={finance.setVaultHeader}
              addVaultDocument={finance.addVaultDocument}
              updateVaultDocument={finance.updateVaultDocument}
              deleteVaultDocument={finance.deleteVaultDocument}
              deleteVaultData={finance.deleteVaultData}
            />
          }
        />
        <Route
          path="/pay"
          element={
            <MarketPay
              data={data}
              updatePay={finance.updatePay}
              updatePayCurrent={finance.updatePayCurrent}
              addPosting={finance.addPosting}
              updatePosting={finance.updatePosting}
              deletePosting={finance.deletePosting}
            />
          }
        />
        <Route path="/bank-sync" element={<BankSync data={data} finance={finance} plaidSync={plaidSync} />} />
        <Route
          path="/settings"
          element={
            <Settings
              data={data}
              setKeywordOverrides={finance.setKeywordOverrides}
              updateTransactions={finance.updateTransactions}
              deleteBankProfile={finance.deleteBankProfile}
              exportData={finance.exportData}
              importData={finance.importData}
              resetData={finance.resetData}
              storage={finance.storage}
              restoreVersion={finance.restoreVersion}
              moveToServer={finance.moveToServer}
            />
          }
        />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  );
}
