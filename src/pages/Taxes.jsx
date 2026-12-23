import { useEffect, useMemo, useState } from 'react';
import { useUnsavedUploads } from '../hooks/useUnsavedUploads';
import { useSearchParams } from 'react-router-dom';
import SummaryCard from '../components/SummaryCard';
import FileDropZone from '../components/FileDropZone';
import Modal from '../components/Modal';
import ConfirmButton from '../components/ConfirmButton';
import { formatCurrency } from '../constants/categories';
import { FILING_STATUSES } from '../constants/taxRules';
import { todayISO } from '../utils/dates';
import { makeId } from '../utils/ids';
import {
  FORM_NAME, PAY_FREQUENCIES, TAX_FORMS, dependentCareSavings, documentsFor, expectedForms, taxEstimate, taxFacts, taxProfile,
  taxTimeline, yearInputs,
} from '../utils/taxes';
import { TAX_ACCEPT, TAX_MAX_BYTES, fileToBase64, taxFileUrl, taxesRequest } from '../utils/taxesClient';

const dollars = (n) => formatCurrency(Math.round(n || 0)).replace(/\.00$/, '');
const pct = (r) => `${Math.round(r * 1000) / 10}%`;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// The boxes each form fills in, with their labels
const FIELDS = {
  'W-2': [['wages', 'Wages (box 1)'], ['federalWithheld', 'Federal tax withheld (box 2)'], ['stateWages', 'State wages (box 16)'], ['stateWithheld', 'State tax withheld (box 17)']],
  paystub: [
    ['wages', 'Year-to-date federal taxable wages'], ['federalWithheld', 'Year-to-date federal tax'], ['stateWithheld', 'Year-to-date state tax'],
    ['periodWages', 'This paycheck: taxable wages'], ['periodFederalWithheld', 'This paycheck: federal tax'], ['periodStateWithheld', 'This paycheck: state tax'],
  ],
  '1099-INT': [['interest', 'Interest (box 1)'], ['treasuryInterest', 'Treasury interest (box 3)'], ['federalWithheld', 'Federal tax withheld (box 4)']],
  '1099-DIV': [['ordinaryDividends', 'Ordinary dividends (1a)'], ['qualifiedDividends', 'Qualified dividends (1b)'], ['capitalGainDistributions', 'Capital gain distributions (2a)'], ['federalWithheld', 'Federal tax withheld (box 4)']],
  '1099-B': [['shortTermGain', 'Short-term gain or loss'], ['longTermGain', 'Long-term gain or loss'], ['federalWithheld', 'Federal tax withheld']],
  1098: [['mortgageInterest', 'Mortgage interest (box 1)'], ['points', 'Points (box 6)'], ['propertyTax', 'Property tax (box 10)']],
};
const OTHER_FIELDS = [['otherIncome', 'Taxable income on the form'], ['federalWithheld', 'Federal tax withheld']];
const fieldsOf = (form) => FIELDS[form] || (['1099-SA', '5498-SA', '1095', '1098-E', '1098-T'].includes(form) ? [] : OTHER_FIELDS);
const ALL_MONEY = [...new Set([...Object.values(FIELDS).flat().map(([k]) => k), 'otherIncome'])];

const blankDoc = (year) => ({ form: 'W-2', year: String(year), payer: '', payDate: '', payFrequency: 'unknown', notes: '', ...Object.fromEntries(ALL_MONEY.map((k) => [k, ''])) });
const text = (n) => (Number(n) ? String(n) : '');

function fieldsFrom(read, year) {
  return {
    ...blankDoc(read.taxYear || year),
    form: TAX_FORMS.some((f) => f.id === read.form) ? read.form : 'other',
    payer: read.payer || '',
    payDate: ISO.test(read.payDate || '') ? read.payDate : '',
    payFrequency: read.payFrequency || 'unknown',
    notes: read.notes || '',
    box12: read.box12 || [],
    ...Object.fromEntries(ALL_MONEY.map((k) => [k, text(read[k])])),
  };
}
const docFrom = (form) => ({
  form: form.form,
  year: Number(form.year),
  payer: form.payer.trim(),
  ...(form.form === 'paystub' && { payDate: form.payDate, payFrequency: form.payFrequency }),
  // The boxes this form doesn't have are cleared: after changing a form's type, the old amounts would still count
  ...Object.fromEntries(ALL_MONEY.map((k) => [k, undefined])),
  ...Object.fromEntries(fieldsOf(form.form).map(([k]) => [k, Math.round((Number(form[k]) || 0) * 100) / 100])),
  box12: form.form === 'W-2' && form.box12?.length ? form.box12 : undefined,
  notes: form.notes.trim(),
});
const formFrom = (doc) => ({ ...blankDoc(doc.year), ...doc, year: String(doc.year), ...Object.fromEntries(ALL_MONEY.map((k) => [k, text(doc[k])])) });

let pendingSeq = 0;
const pendingKey = () => `pending_${++pendingSeq}`;

// One form's boxes: what Claude read, checked, or entered by hand
function TaxDocForm({ initial, preview, notice, saveLabel, cancelLabel, onSave, onCancel }) {
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const valid = form.payer.trim() && Number(form.year) > 2000 && (form.form !== 'paystub' || ISO.test(form.payDate));
  return (
    <div className="receipt-review">
      {preview && <div className="receipt-preview">{preview}</div>}
      <div>
        {notice && <p className="muted settings-help">{notice}</p>}
        <div className="receipt-form-grid">
          <div className="form-group">
            <label>Form</label>
            <select value={form.form} onChange={set('form')}>
              {TAX_FORMS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div className="form-group"><label>Tax year</label><input type="number" value={form.year} onChange={set('year')} /></div>
          <div className="form-group receipt-form-wide"><label>From</label><input value={form.payer} onChange={set('payer')} placeholder="employer, bank or servicer" /></div>
          {form.form === 'paystub' && (
            <>
              <div className="form-group"><label>Pay date</label><input type="date" value={form.payDate} onChange={set('payDate')} /></div>
              <div className="form-group">
                <label>Paid</label>
                <select value={form.payFrequency} onChange={set('payFrequency')}>
                  {PAY_FREQUENCIES.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            </>
          )}
          {fieldsOf(form.form).map(([key, label]) => (
            <div key={key} className="form-group"><label>{label}</label><input type="number" step="0.01" value={form[key]} onChange={set(key)} /></div>
          ))}
          <div className="form-group receipt-form-wide"><label>Notes</label><input value={form.notes} onChange={set('notes')} /></div>
        </div>
        <div className="data-actions">
          <button className="btn-primary" onClick={() => onSave(docFrom(form))} disabled={!valid}>{saveLabel}</button>
          <button className="btn-secondary" onClick={onCancel}>{cancelLabel}</button>
        </div>
      </div>
    </div>
  );
}

// A line of the estimate: label, amount, and where the amount came from
function Line({ label, value, note, strong, tone }) {
  return (
    <div className={`tax-line${strong ? ' strong' : ''}`}>
      <span>{label}{note && <span className="muted tax-note"> · {note}</span>}</span>
      <span className={tone || ''}>{value}</span>
    </div>
  );
}

const balanceText = (b) => (b >= 0 ? `${dollars(b)} refund` : `${dollars(-b)} owed`);
const docSummary = (d) => {
  const pick = fieldsOf(d.form).filter(([k]) => Number(d[k])).slice(0, 3).map(([k, label]) => `${label.replace(/ \(.*\)$/, '')} ${dollars(d[k])}`);
  return [d.form === 'paystub' && d.payDate && `paid ${d.payDate}`, ...pick].filter(Boolean).join(' · ');
};

const YEAR_FIELDS = [
  ['otherIncome', 'Other income', 'not on a form here'],
  ['adjustments', 'Adjustments', 'e.g. HSA contributions outside payroll'],
  ['charity', 'Charitable gifts', 'from 2026, cash gifts count without itemizing too'],
  ['otherItemized', 'Other itemized deductions', ''],
  ['propertyTax', 'Property tax paid', 'leave empty to use the 1098 or the Property Tax page'],
  ['federalEstimated', 'Federal estimated payments', ''],
  ['stateEstimated', 'State estimated payments', ''],
  ['stateRate', 'State tax rate this year (%)', 'if it differs from the usual rate'],
];
const MANUAL_WAGES = [['wages', 'Wages', 'until a pay stub or W-2 is in'], ['federalWithheld', 'Federal tax withheld', ''], ['stateWithheld', 'State tax withheld', '']];

export default function Taxes({ data, updateTaxProfile, updateTaxYear, addTaxDocument, updateTaxDocument, deleteTaxDocument, setTaxExplanation }) {
  const today = todayISO();
  const thisYear = Number(today.slice(0, 4));
  const [params, setParams] = useSearchParams();
  // Until mid-April, last year's return is the one being filed
  const defaultYear = today.slice(5) < '04-16' ? thisYear - 1 : thisYear;
  const year = Number(params.get('year')) || defaultYear;
  const profile = taxProfile(data);
  const docs = documentsFor(data, year);
  const inputs = yearInputs(data, year);
  const [server, setServer] = useState({ state: 'checking' });
  const [pending, setPending] = useState([]);
  const [uploadError, setUploadError] = useState('');
  const uploads = useUnsavedUploads((fileId) => taxesRequest('delete', { fileId }));
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [explaining, setExplaining] = useState({ state: 'idle' });
  const [actionError, setActionError] = useState('');
  const [showInputs, setShowInputs] = useState(false);

  useEffect(() => {
    taxesRequest('status').then(
      (status) => setServer({ state: 'ready', ...status }),
      (err) => setServer({ state: err.code === 'NO_SERVER' ? 'unavailable' : 'error', message: err.message })
    );
  }, []);

  const est = useMemo(() => taxEstimate(data, year, today), [data, year, today]);
  const forms = useMemo(() => expectedForms(data, year), [data, year]);
  const savedProfile = data.taxes?.profile;
  const timeline = useMemo(() => taxTimeline(taxProfile({ taxes: { profile: savedProfile } }), year), [savedProfile, year]);
  const care = dependentCareSavings(est);
  const explanation = data.taxes?.explanations?.[year];
  const writing = server.state === 'ready' && server.writing;
  const years = [...new Set([thisYear, thisYear - 1, year, ...(data.taxes?.documents || []).map((d) => Number(d.year))])].filter(Boolean).sort((a, b) => b - a);
  const it = est.deduction.itemized;

  const updatePending = (key, changes) => setPending((list) => list.map((p) => (p.key === key ? { ...p, ...changes } : p)));
  const dropPending = (item) => {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setPending((list) => list.filter((p) => p.key !== item.key));
  };

  const handleFiles = async (files) => {
    setUploadError('');
    for (const file of files) {
      if (!TAX_ACCEPT.split(',').includes(file.type)) {
        setUploadError(`${file.name}: tax forms can be PDFs, or JPEG, PNG, WebP or GIF photos.`);
        continue;
      }
      if (file.size > TAX_MAX_BYTES) {
        setUploadError(`${file.name} is over 15 MB.`);
        continue;
      }
      const key = pendingKey();
      setPending((list) => [...list, { key, fileName: file.name, mime: file.type, previewUrl: URL.createObjectURL(file), status: 'uploading', fields: blankDoc(year) }]);
      try {
        const { fileId } = await taxesRequest('upload', { name: file.name, mime: file.type, data: await fileToBase64(file) });
        uploads.uploaded(fileId);
        updatePending(key, { fileId, status: writing ? 'reading' : 'ready' });
        if (!writing) continue;
        try {
          const read = await taxesRequest('read', { fileId });
          updatePending(key, { status: 'ready', readBy: read.model, fields: fieldsFrom(read, year) });
        } catch (err) {
          updatePending(key, { status: 'ready', error: err.message });
        }
      } catch (err) {
        updatePending(key, { status: 'failed', error: err.message });
      }
    }
  };

  const savePending = (item, fields) => {
    uploads.settled(item.fileId);
    addTaxDocument({ ...fields, ...(item.fileId && { fileId: item.fileId, fileName: item.fileName, mime: item.mime }), ...(item.readBy && { readBy: item.readBy }) });
    dropPending(item);
  };
  const discardPending = (item) => {
    uploads.settled(item.fileId);
    if (item.fileId) taxesRequest('delete', { fileId: item.fileId }).catch(() => {});
    dropPending(item);
  };
  const removeDoc = async (doc) => {
    setActionError('');
    try {
      if (doc.fileId) await taxesRequest('delete', { fileId: doc.fileId });
      deleteTaxDocument(doc.id);
    } catch (err) {
      setActionError(`Couldn't delete the form's file: ${err.message}`);
    }
  };
  const viewDoc = async (doc) => {
    setActionError('');
    try {
      setViewing({ ...(await taxFileUrl(doc.fileId)), name: doc.fileName || FORM_NAME[doc.form] });
    } catch (err) {
      setActionError(`Couldn't open the form: ${err.message}`);
    }
  };
  const closeViewer = () => {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  };

  const explain = async () => {
    setExplaining({ state: 'writing' });
    try {
      const { summary, suggestions, model } = await taxesRequest('explain', { facts: taxFacts(est, { forms, timeline, dependentCare: care }) });
      setTaxExplanation(year, { summary, suggestions, by: model, at: today });
      setExplaining({ state: 'idle' });
    } catch (err) {
      setExplaining({ state: 'error', message: err.message });
    }
  };

  const stateTax = profile.stateTax || {};
  const setStateTax = (changes) => updateTaxProfile({ stateTax: { ...stateTax, ...changes } });
  const setDependent = (id, changes) => updateTaxProfile({ dependents: profile.dependents.map((d) => (d.id === id ? { ...d, ...changes } : d)) });
  const addDependent = () => updateTaxProfile({ dependents: [...profile.dependents, { id: makeId('dep'), label: '', birthYear: '' }] });
  const removeDependent = (id) => updateTaxProfile({ dependents: profile.dependents.filter((d) => d.id !== id) });
  const saveYearField = (key) => (e) => {
    const value = e.target.value.trim();
    if (value === String(inputs[key] ?? '')) return;
    updateTaxYear(year, { [key]: value === '' ? undefined : Number(value) });
  };

  const previewOf = (item) => {
    if (!item.previewUrl) return null;
    return item.mime === 'application/pdf'
      ? <a href={item.previewUrl} target="_blank" rel="noreferrer" className="receipt-pdf">PDF: {item.fileName}</a>
      : <img src={item.previewUrl} alt={item.fileName} />;
  };
  const noticeOf = (item) => {
    if (item.error) return item.error;
    if (item.readBy) return 'Read by Claude: check each box before saving.';
    if (item.fileId && !writing) return 'Enter the boxes from the form.';
    return null;
  };

  const wagesNote = {
    w2: `${est.wages.count} W-2${est.wages.count === 1 ? '' : 's'}`,
    paystub: est.wages.paychecksLeft === null ? `pay stub of ${est.wages.payDate}` : `pay stub of ${est.wages.payDate} + ${est.wages.paychecksLeft} more paycheck${est.wages.paychecksLeft === 1 ? '' : 's'}`,
    manual: 'entered',
  }[est.wages.from];
  const stateAvailable = Boolean(est.state);

  return (
    <div className="page taxes-page">
      <div className="page-header">
        <h2>Taxes</h2>
        <select className="month-select" value={year} onChange={(e) => setParams({ year: e.target.value })} aria-label="Tax year">
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      <p className="muted settings-help">
        A running estimate of {year}&apos;s federal{stateAvailable ? ` and ${est.state.name.toLowerCase() === 'state' ? 'state' : est.state.name}` : ''} income tax from your pay stubs, tax forms and the
        Mortgage page, and how it compares with what&apos;s withheld. An estimate, not a tax return.
      </p>

      <div className="summary-grid">
        <SummaryCard label="Federal" value={balanceText(est.federal.balance)} accent tone={est.federal.balance < 0 ? 'bad' : 'good'} note={`tax ${dollars(est.federal.total)}, withheld ${dollars(est.federal.paid)}`} />
        {stateAvailable && <SummaryCard label={est.state.name} value={balanceText(est.state.balance)} tone={est.state.balance < 0 ? 'bad' : 'good'} note={`tax ${dollars(est.state.tax)}, withheld ${dollars(est.state.paid)}`} />}
        <SummaryCard label="Taxable income" value={dollars(est.taxable)} note={`${est.deduction.itemizes ? 'itemized' : 'standard'} deduction ${dollars(est.deduction.amount)}`} />
        <SummaryCard label="Tax rate" value={pct(est.federal.marginalRate)} note={`top federal bracket; ${pct(est.federal.effectiveRate)} of income overall`} />
      </div>

      {est.missing.length > 0 && (
        <div className="card tax-missing">
          <h3>To Improve the Estimate</h3>
          <ul className="review-look-list">{est.missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}

      <div className="card">
        <h3>Estimate for {year}</h3>
        {est.rulesEstimated && <p className="muted settings-help">{year}&apos;s tax brackets aren&apos;t in the app yet, so {est.rulesYear}&apos;s are used.</p>}
        <div className="tax-section">Income</div>
        <Line label="Wages" value={dollars(est.income.wages)} note={wagesNote || 'add a pay stub or W-2'} />
        {est.income.interest > 0 && <Line label="Interest" value={dollars(est.income.interest)} note={est.income.interestFrom === 'forms' ? '1099-INTs' : est.income.interestFrom} />}
        {est.income.ordinaryDividends > 0 && <Line label="Dividends" value={dollars(est.income.ordinaryDividends)} note={est.income.qualifiedDividends ? `${dollars(est.income.qualifiedDividends)} qualified` : null} />}
        {est.income.gains !== 0 && <Line label="Capital gains" value={dollars(est.income.gains)} />}
        {est.income.other > 0 && <Line label="Other income" value={dollars(est.income.other)} />}
        {est.income.adjustments > 0 && <Line label="Adjustments" value={`−${dollars(est.income.adjustments)}`} />}
        <Line label="Adjusted gross income" value={dollars(est.agi)} strong />

        <div className="tax-section">Deduction</div>
        <Line label="Mortgage interest" value={dollars(it.mortgageInterest)} note={it.mortgageFrom === 'forms' ? '1098s' : it.mortgageFrom ? `Mortgage page ${it.mortgageFrom}` : null} />
        <Line label="State and local taxes" value={dollars(it.salt)} note={`${dollars(it.stateIncomeTax)} state income tax + ${dollars(it.propertyTax)} property tax${it.propertyTaxFrom ? ` (${it.propertyTaxFrom})` : ''}${it.saltTotal > it.saltCap ? `, capped at ${dollars(it.saltCap)}` : ''}`} />
        {it.charity > 0 && <Line label="Charitable gifts" value={dollars(it.charity)} />}
        {est.deduction.charityNonItemizer > 0 && <Line label="Cash gifts without itemizing" value={dollars(est.deduction.charityNonItemizer)} />}
        {it.other > 0 && <Line label="Other itemized" value={dollars(it.other)} />}
        <Line label="Itemized total" value={dollars(it.total)} note={est.deduction.itemizes ? 'used' : null} tone={est.deduction.itemizes ? 'good' : ''} />
        <Line label="Standard deduction" value={dollars(est.deduction.standard)} note={est.deduction.itemizes ? null : 'used'} tone={est.deduction.itemizes ? '' : 'good'} />
        {est.deduction.itemizes && <p className="muted tax-hint">Itemizing deducts {dollars(est.deduction.savedByItemizing)} more than the standard deduction, about {dollars(est.deduction.savedByItemizing * est.federal.marginalRate)} less federal tax.</p>}
        <Line label="Taxable income" value={dollars(est.taxable)} strong />

        <div className="tax-section">Federal</div>
        <Line label="Tax" value={dollars(est.federal.tax)} />
        {est.federal.credits > 0 && <Line label="Child and dependent credits" value={`−${dollars(est.federal.credits)}`} note={[est.federal.children && `${est.federal.children} child${est.federal.children === 1 ? '' : 'ren'}`, est.federal.otherDependents && `${est.federal.otherDependents} other`, est.federal.creditReduction && `reduced ${dollars(est.federal.creditReduction)} by income`].filter(Boolean).join(', ')} />}
        <Line label="Total federal tax" value={dollars(est.federal.total)} strong />
        <Line label="Withheld and paid" value={dollars(est.federal.paid)} />
        <Line label={est.federal.balance >= 0 ? 'Refund' : 'Owed'} value={dollars(Math.abs(est.federal.balance))} strong tone={est.federal.balance >= 0 ? 'good' : 'bad'} />

        {stateAvailable && (
          <>
            <div className="tax-section">{est.state.name}</div>
            <Line label="Taxable income" value={dollars(est.state.taxable)} note={[est.state.addback && `adds back ${dollars(est.state.addback)} of state tax deducted federally`, est.state.subtraction && `less ${dollars(est.state.subtraction)} Treasury interest`].filter(Boolean).join('; ') || null} />
            <Line label={`Tax at ${pct(est.state.rate)}`} value={dollars(est.state.tax)} note={est.state.rateSet ? 'rate set for this year' : null} />
            <Line label="Withheld and paid" value={dollars(est.state.paid)} />
            <Line label={est.state.balance >= 0 ? 'Refund' : 'Owed'} value={dollars(Math.abs(est.state.balance))} strong tone={est.state.balance >= 0 ? 'good' : 'bad'} />
          </>
        )}

        {est.w4 && (Math.abs(est.w4.federal) >= 5 || Math.abs(est.w4.state || 0) >= 5) && (
          <div className="tax-w4">
            <strong>To end the year even</strong>, over the {est.w4.paychecksLeft} paycheck{est.w4.paychecksLeft === 1 ? '' : 's'} left:{' '}
            {Math.abs(est.w4.federal) >= 5 && (est.w4.federal > 0 ? `have ${dollars(est.w4.federal)} more federal tax withheld per paycheck (W-4 Step 4(c))` : `you could have ${dollars(-est.w4.federal)} less federal tax withheld per paycheck`)}
            {Math.abs(est.w4.federal) >= 5 && est.w4.state !== null && Math.abs(est.w4.state) >= 5 && '; '}
            {est.w4.state !== null && Math.abs(est.w4.state) >= 5 && (est.w4.state > 0 ? `${dollars(est.w4.state)} more state tax (your state's withholding form)` : `${dollars(-est.w4.state)} less state tax`)}.
            {' '}Ask payroll how quickly a change takes effect.
          </div>
        )}

        <button className="btn-icon mt-12" onClick={() => setShowInputs((s) => !s)}>{showInputs ? 'Hide' : 'Adjust the Estimate'}</button>
        {showInputs && (
          <div className="receipt-form-grid mt-12" key={`inputs:${year}`}>
            {(est.wages.from === null || est.wages.from === 'manual' ? [...MANUAL_WAGES, ...YEAR_FIELDS] : YEAR_FIELDS).filter(([k]) => k !== 'stateRate' || stateAvailable || stateTax.rate).map(([key, label, hint]) => (
              <div key={key} className="form-group">
                <label>{label}</label>
                <input type="number" step="0.01" defaultValue={inputs[key] ?? ''} placeholder={hint} onBlur={saveYearField(key)} />
              </div>
            ))}
          </div>
        )}
        <p className="muted settings-help mt-12">
          Not included: self-employment tax, the alternative minimum tax, the 3.8% investment income tax, the additional Medicare tax, education and
          energy credits, the 2025–2028 deductions for tips, overtime, car loan interest and seniors, and state credits.
        </p>
      </div>

      <div className="card">
        <h3>Forms &amp; Pay Stubs</h3>
        {server.state === 'unavailable' || server.state === 'error' ? (
          <p className="error-text">{server.message}</p>
        ) : (
          <>
            <p className="muted settings-help">
              {writing ? 'Drop W-2s, 1099s, 1098s or a recent pay stub. Claude reads each; you check the boxes before saving.' : server.state === 'ready' ? server.problem : ''}
              {' '}A regular paycheck&apos;s stub projects best (not one with a bonus).
            </p>
            <FileDropZone onFiles={handleFiles} multiple accept={TAX_ACCEPT} label="Drop tax forms or pay stubs (PDFs or photos) here or" />
            {uploadError && <p className="error-text mt-12">{uploadError}</p>}
            <div className="data-actions mt-12">
              <button className="btn-secondary" onClick={() => setPending((list) => [...list, { key: pendingKey(), status: 'ready', fields: blankDoc(year) }])}>Add by Hand</button>
            </div>
          </>
        )}
        {pending.map((item) => (
          <div key={item.key} className="receipt-pending">
            {item.status === 'uploading' && <p className="muted">Uploading {item.fileName}…</p>}
            {item.status === 'reading' && <p className="muted">Reading {item.fileName}…</p>}
            {item.status === 'failed' && (
              <div className="data-actions">
                <span className="error-text">{item.fileName}: {item.error}</span>
                <button className="btn-secondary" onClick={() => dropPending(item)}>Dismiss</button>
              </div>
            )}
            {item.status === 'ready' && (
              <TaxDocForm initial={item.fields} preview={previewOf(item)} notice={noticeOf(item)} saveLabel="Save Form" cancelLabel="Discard" onSave={(fields) => savePending(item, fields)} onCancel={() => discardPending(item)} />
            )}
          </div>
        ))}
        {actionError && <p className="error-text mt-12">{actionError}</p>}
        {docs.length > 0 && (
          <div className="receipt-list mt-12">
            {[...docs].sort((a, b) => (a.form + (a.payDate || '')).localeCompare(b.form + (b.payDate || ''))).map((d) => (
              <div key={d.id} className="receipt-row">
                <div className="receipt-main">
                  <div className="receipt-title">{FORM_NAME[d.form] || d.form} · {d.payer}</div>
                  <div className="receipt-meta">{docSummary(d) || 'no amounts'}</div>
                  {d.notes && <div className="receipt-meta">{d.notes}</div>}
                </div>
                <div className="receipt-side" />
                <div className="receipt-actions">
                  {d.fileId && <button className="btn-icon" onClick={() => viewDoc(d)}>View</button>}
                  <button className="btn-icon" onClick={() => setEditing(d)}>Edit</button>
                  <ConfirmButton label="Del" confirmLabel="Delete form?" className="btn-icon danger" onConfirm={() => removeDoc(d)} />
                </div>
              </div>
            ))}
          </div>
        )}
        {forms.length > 0 && (
          <>
            <div className="tax-section mt-12">Forms to expect for {year}</div>
            {forms.map((f, i) => (
              <div key={i} className="tax-line">
                <span>{f.form} from {f.issuer}<span className="muted tax-note">{f.amount ? ` · ${dollars(f.amount)}` : ''}{f.detail ? ` · ${f.detail}` : ''}</span></span>
                <span className={f.received ? 'good' : 'muted'}>{f.received ? 'Added' : 'Not yet'}</span>
              </div>
            ))}
            <p className="muted tax-hint">From your deposits and the Mortgage page: employers send W-2s and banks and servicers send 1099s and 1098s by the end of January (some 1099s by mid-February).</p>
          </>
        )}
        <p className="muted settings-help mt-12">Files are stored in MoneyLens&apos;s database on this computer (they aren&apos;t in JSON exports).</p>
      </div>

      <div className="card">
        <h3>Your Tax Situation</h3>
        <div className="receipt-form-grid">
          <div className="form-group">
            <label>Filing status</label>
            <select value={profile.filingStatus} onChange={(e) => updateTaxProfile({ filingStatus: e.target.value })}>
              {FILING_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>State</label>
            <input defaultValue={stateTax.name || ''} placeholder="e.g. your state's name" onBlur={(e) => e.target.value !== (stateTax.name || '') && setStateTax({ name: e.target.value })} />
          </div>
          <div className="form-group">
            <label>State income tax rate (%)</label>
            <input type="number" step="0.01" min="0" defaultValue={stateTax.rate || ''} placeholder="flat rate; empty for none" onBlur={(e) => Number(e.target.value) !== Number(stateTax.rate || 0) && setStateTax({ rate: Number(e.target.value) || undefined })} />
          </div>
          <div className="form-group receipt-form-wide tax-checks">
            <label><input type="checkbox" checked={Boolean(stateTax.addsBackStateTax)} onChange={(e) => setStateTax({ addsBackStateTax: e.target.checked })} /> The state adds back state income tax deducted on the federal return</label>
            <label><input type="checkbox" checked={Boolean(stateTax.subtractsTreasuryInterest)} onChange={(e) => setStateTax({ subtractsTreasuryInterest: e.target.checked })} /> The state doesn&apos;t tax U.S. Treasury interest</label>
          </div>
        </div>
        <p className="muted tax-hint">
          For a state with a flat income tax: its rate, and those two rules from its instructions. A state with brackets or no income tax: leave the rate empty.
        </p>
        <label className="tax-label">Dependents</label>
        {profile.dependents.map((d) => (
          <div key={d.id} className="dependent-edit">
            <input defaultValue={d.label || ''} placeholder="Name (optional, stays here)" aria-label="Name" onBlur={(e) => e.target.value !== (d.label || '') && setDependent(d.id, { label: e.target.value })} />
            <input type="number" defaultValue={d.birthYear || ''} placeholder="Birth year" aria-label="Birth year" onBlur={(e) => Number(e.target.value) !== Number(d.birthYear) && setDependent(d.id, { birthYear: Number(e.target.value) || '' })} />
            <input type="number" defaultValue={d.studentThrough || ''} placeholder="Student through age" aria-label="Full-time student through age" onBlur={(e) => Number(e.target.value) !== Number(d.studentThrough || 0) && setDependent(d.id, { studentThrough: Number(e.target.value) || undefined })} />
            <button className="btn-icon danger" onClick={() => removeDependent(d.id)} aria-label="Remove dependent">✕</button>
          </div>
        ))}
        <button className="btn-icon" onClick={addDependent}>+ Add Dependent</button>
        <p className="muted tax-hint">
          Student through age: the last age (at year end) they&apos;ll be a full-time student, up to 23; it keeps them a qualifying child past 18.
        </p>
      </div>

      <div className="card">
        <h3>Coming Changes</h3>
        {timeline.length === 0 && !care ? (
          <p className="muted">Nothing scheduled from your dependents.</p>
        ) : (
          <>
            {timeline.map((e, i) => (
              <div key={i} className="check-item mt-12">
                <span className={`check-kind ${e.kind === 'status' ? 'gap' : 'check'}`}>{e.year}</span>
                <div className="receipt-meta tax-event">{e.text}</div>
              </div>
            ))}
            {care && (
              <div className="check-item mt-12">
                <span className="check-kind save">FSA</span>
                <div className="receipt-meta tax-event">
                  If you pay for childcare, a dependent care FSA through work takes up to {dollars(care.limit)} a year out of pay before tax: about{' '}
                  {dollars(care.savings)} saved at your rates ({pct(care.rate)}, with Social Security and Medicare). Sign up at open enrollment or after a
                  change like a new child.
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="card">
        <h3>Explained</h3>
        {writing ? (
          <>
            <button className="btn-primary" onClick={explain} disabled={explaining.state === 'writing'}>
              {explaining.state === 'writing' ? 'Claude is writing…' : explanation ? 'Explain Again with Claude' : 'Explain with Claude'}
            </button>
            <p className="muted settings-help mt-12">Sends the estimate&apos;s figures (whole dollars), your dependents&apos; ages and the form types to Anthropic: no names, employers or account details.</p>
          </>
        ) : (
          <p className="muted">{server.problem || server.message || ''}</p>
        )}
        {explaining.state === 'error' && <p className="error-text mt-12">{explaining.message}</p>}
        {explanation && (
          <div className="review-summary card mt-12">
            <p className="review-summary-text">{explanation.summary}</p>
            <div className="check-list mt-12">
              {explanation.suggestions.map((s, i) => (
                <div key={i}>
                  <div className="receipt-title">{s.title}</div>
                  <div className="receipt-meta">{s.detail}</div>
                </div>
              ))}
            </div>
            <p className="muted review-written">Written by Claude on {explanation.at} from the estimate as it was then. Not tax advice: check anything you act on.</p>
          </div>
        )}
      </div>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title="Edit Form">
        {editing && (
          <TaxDocForm key={editing.id} initial={formFrom(editing)} saveLabel="Save Changes" cancelLabel="Cancel" onSave={(fields) => { updateTaxDocument(editing.id, fields); setEditing(null); }} onCancel={() => setEditing(null)} />
        )}
      </Modal>
      <Modal isOpen={!!viewing} onClose={closeViewer} title={viewing?.name || 'Form'}>
        {viewing && (viewing.mime === 'application/pdf'
          ? <iframe className="receipt-viewer" src={viewing.url} title={viewing.name} />
          : <img className="receipt-viewer" src={viewing.url} alt={viewing.name} />)}
      </Modal>
    </div>
  );
}
