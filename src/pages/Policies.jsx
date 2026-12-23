import { useEffect, useMemo, useRef, useState } from 'react';
import { useUnsavedUploads } from '../hooks/useUnsavedUploads';
import SummaryCard from '../components/SummaryCard';
import FileDropZone from '../components/FileDropZone';
import Modal from '../components/Modal';
import ConfirmButton from '../components/ConfirmButton';
import { CATEGORY_MAP, formatCurrency } from '../constants/categories';
import { daysBetween, formatShortMonth, todayISO } from '../utils/dates';
import {
  KIND_NAME, MESSAGE_GOALS, POLICY_KINDS, annualPremium, balancesToday, billCadence, currentPolicies, messageFacts, messageTemplate,
  policiesOf, policyChecks, policyFacts, policyName, policySeries, recurringCosts, termMonths,
} from '../utils/policies';
import { POLICY_ACCEPT, POLICY_MAX_BYTES, fileToBase64, policiesRequest, policyFileUrl } from '../utils/policiesClient';

const BLANK = {
  kind: 'auto', carrier: '', policyNumber: '', termStart: '', termEnd: '', premium: '', covers: '',
  liabilityLimit: '', dwellingLimit: '', deductible: '', coverages: [], discounts: '', notes: '',
};
const CHECK_LABEL = { gap: 'Gap', check: 'Check', save: 'Save' };
const shortMonth = (date) => formatShortMonth(date.slice(0, 7));
const dollars = (n) => formatCurrency(n).replace(/\.00$/, '');
const amountText = (n) => (Number(n) > 0 ? String(n) : '');
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Keys for policies being added (not saved yet), unique within the page's lifetime
let pendingSeq = 0;
const pendingKey = () => `pending_${++pendingSeq}`;

// Claude's reading as form values (the person checks them before saving)
function fieldsFrom(read) {
  return {
    ...BLANK,
    kind: KIND_NAME[read.kind] ? read.kind : 'other',
    carrier: read.carrier || '',
    termStart: ISO.test(read.termStart || '') ? read.termStart : '',
    termEnd: ISO.test(read.termEnd || '') ? read.termEnd : '',
    premium: amountText(read.premium),
    covers: read.covers || '',
    liabilityLimit: amountText(read.liabilityLimit),
    dwellingLimit: amountText(read.dwellingLimit),
    deductible: amountText(read.deductible),
    coverages: (read.coverages || []).map((c) => ({ name: c.name || '', limit: c.limit || '', deductible: c.deductible || '', premium: amountText(c.premium) })),
    discounts: (read.discounts || []).join(', '),
    notes: read.notes || '',
  };
}

const number = (v) => Math.round((Number(v) || 0) * 100) / 100;

// Form values as the stored policy fields
const policyFrom = (form) => ({
  kind: form.kind,
  carrier: form.carrier.trim(),
  policyNumber: form.policyNumber.trim() || undefined,
  termStart: form.termStart || '',
  termEnd: form.termEnd || '',
  premium: number(form.premium),
  covers: form.covers.trim(),
  liabilityLimit: number(form.liabilityLimit),
  dwellingLimit: form.kind === 'home' ? number(form.dwellingLimit) : 0,
  deductible: number(form.deductible),
  coverages: form.coverages.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), limit: c.limit.trim(), deductible: c.deductible.trim(), premium: number(c.premium) })),
  discounts: form.discounts.split(/[,\n]/).map((d) => d.trim()).filter(Boolean),
  notes: form.notes.trim(),
});

const formFrom = (p) => ({
  ...BLANK,
  ...p,
  policyNumber: p.policyNumber || '',
  premium: amountText(p.premium),
  liabilityLimit: amountText(p.liabilityLimit),
  dwellingLimit: amountText(p.dwellingLimit),
  deductible: amountText(p.deductible),
  coverages: (p.coverages || []).map((c) => ({ ...c, premium: amountText(c.premium) })),
  discounts: (p.discounts || []).join(', '),
});

// One policy's details: what the declarations page says, checked or entered by hand
function PolicyForm({ initial, preview, notice, saveLabel, cancelLabel, onSave, onCancel }) {
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setCoverage = (i, key) => (e) => setForm((f) => ({ ...f, coverages: f.coverages.map((c, j) => (j === i ? { ...c, [key]: e.target.value } : c)) }));
  const addCoverage = () => setForm((f) => ({ ...f, coverages: [...f.coverages, { name: '', limit: '', deductible: '', premium: '' }] }));
  const dropCoverage = (i) => setForm((f) => ({ ...f, coverages: f.coverages.filter((_, j) => j !== i) }));
  const valid = form.carrier.trim() && Number(form.premium) > 0;

  return (
    <div className="receipt-review">
      {preview && <div className="receipt-preview">{preview}</div>}
      <div>
        {notice && <p className="muted settings-help">{notice}</p>}
        <div className="receipt-form-grid">
          <div className="form-group">
            <label>Kind</label>
            <select value={form.kind} onChange={set('kind')}>
              {POLICY_KINDS.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
            </select>
          </div>
          <div className="form-group"><label>Insurer</label><input value={form.carrier} onChange={set('carrier')} placeholder="e.g. Example Mutual" /></div>
          <div className="form-group"><label>Term starts</label><input type="date" value={form.termStart} onChange={set('termStart')} /></div>
          <div className="form-group"><label>Term ends</label><input type="date" value={form.termEnd} onChange={set('termEnd')} /></div>
          <div className="form-group"><label>Premium for the term</label><input type="number" step="0.01" min="0" value={form.premium} onChange={set('premium')} placeholder="e.g. 750" /></div>
          <div className="form-group"><label>Main deductible</label><input type="number" step="1" min="0" value={form.deductible} onChange={set('deductible')} placeholder="e.g. 1000" /></div>
          <div className="form-group"><label>Liability limit</label><input type="number" step="1" min="0" value={form.liabilityLimit} onChange={set('liabilityLimit')} placeholder="per occurrence or accident" /></div>
          {form.kind === 'home'
            ? <div className="form-group"><label>Dwelling coverage</label><input type="number" step="1" min="0" value={form.dwellingLimit} onChange={set('dwellingLimit')} /></div>
            : <div className="form-group"><label>Policy number (optional)</label><input value={form.policyNumber} onChange={set('policyNumber')} /></div>}
          <div className="form-group receipt-form-wide"><label>Covers</label><input value={form.covers} onChange={set('covers')} placeholder="e.g. 2019 Example Sedan, or a single-family home" /></div>
          {form.kind === 'home' && <div className="form-group receipt-form-wide"><label>Policy number (optional)</label><input value={form.policyNumber} onChange={set('policyNumber')} /></div>}
        </div>
        <div className="form-group">
          <label>Coverages</label>
          {form.coverages.map((c, i) => (
            <div key={i} className="coverage-edit">
              <input value={c.name} onChange={setCoverage(i, 'name')} placeholder="Coverage" aria-label="Coverage" />
              <input value={c.limit} onChange={setCoverage(i, 'limit')} placeholder="Limit" aria-label="Limit" />
              <input value={c.deductible} onChange={setCoverage(i, 'deductible')} placeholder="Deductible" aria-label="Deductible" />
              <button className="btn-icon danger" onClick={() => dropCoverage(i)} aria-label="Remove coverage">✕</button>
            </div>
          ))}
          <button className="btn-icon" onClick={addCoverage}>+ Add Coverage</button>
        </div>
        <div className="receipt-form-grid">
          <div className="form-group receipt-form-wide"><label>Discounts</label><input value={form.discounts} onChange={set('discounts')} placeholder="comma-separated" /></div>
          <div className="form-group receipt-form-wide"><label>Notes</label><input value={form.notes} onChange={set('notes')} /></div>
        </div>
        <div className="data-actions">
          <button className="btn-primary" onClick={() => onSave(policyFrom(form))} disabled={!valid}>{saveLabel}</button>
          <button className="btn-secondary" onClick={onCancel}>{cancelLabel}</button>
        </div>
      </div>
    </div>
  );
}

// A message to a company about a bill or a policy: plain, or written by Claude; the person copies it
function MessageForm({ target, today, writing }) {
  const [goal, setGoal] = useState(target.policy ? 'quote' : 'lower');
  const [notes, setNotes] = useState('');
  const [result, setResult] = useState(null);
  const [state, setState] = useState({ state: 'idle' });
  const [copied, setCopied] = useState('');
  const messageRef = useRef(null);
  const scriptRef = useRef(null);
  const goals = MESSAGE_GOALS.filter((g) => g.id !== 'quote' || target.policy);
  const facts = () => messageFacts({ ...target, goal, notes, today });

  const plain = () => setResult({ ...messageTemplate(facts()), by: null });
  const withClaude = async () => {
    setState({ state: 'writing' });
    try {
      const { subject, message, phoneScript, model } = await policiesRequest('message', { facts: facts() });
      setResult({ subject, message, phoneScript, by: model });
      setState({ state: 'idle' });
    } catch (err) {
      setState({ state: 'error', message: err.message });
    }
  };
  const copy = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setCopied('');
    }
  };

  return (
    <div>
      <div className="receipt-form-grid">
        <div className="form-group">
          <label>Goal</label>
          <select value={goal} onChange={(e) => setGoal(e.target.value)}>
            {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label>Notes (optional)</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={goal === 'cancel' ? 'e.g. at the end of this billing cycle' : 'e.g. a competitor offered $50 a month'} />
        </div>
      </div>
      <div className="data-actions">
        <button className="btn-secondary" onClick={plain}>Write Plain Message</button>
        {writing && (
          <button className="btn-primary" onClick={withClaude} disabled={state.state === 'writing'}>
            {state.state === 'writing' ? 'Claude is writing…' : 'Write with Claude'}
          </button>
        )}
      </div>
      {state.state === 'error' && <p className="error-text mt-12">{state.message}</p>}
      {writing && <p className="muted settings-help mt-12">Write with Claude sends the figures shown for this {target.policy ? 'policy' : 'bill'} and your notes to Anthropic.</p>}
      {result && (
        <div className="mt-12">
          <div className="form-group"><label>Subject</label><input key={`s:${result.subject}`} defaultValue={result.subject} /></div>
          <div className="form-group">
            <label>Message{result.by ? ' (written by Claude: check every figure)' : ''}</label>
            <textarea ref={messageRef} key={`m:${result.message}`} className="letter-text short message-text" defaultValue={result.message} />
            <button className="btn-icon" onClick={() => copy('message', messageRef.current?.value || '')}>{copied === 'message' ? 'Copied' : 'Copy'}</button>
          </div>
          {result.phoneScript && (
            <div className="form-group">
              <label>If you call instead</label>
              <textarea ref={scriptRef} key={`p:${result.phoneScript}`} className="letter-text short" defaultValue={result.phoneScript} />
              <button className="btn-icon" onClick={() => copy('script', scriptRef.current?.value || '')}>{copied === 'script' ? 'Copied' : 'Copy'}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// How a bill's price moved over the year, for the list
function changeOf(b) {
  if (b.manual) return { label: b.subscription ? 'From Subscriptions' : 'Set up by you', tone: 'off' };
  if (!b.fixed) return { label: `Varies ${formatCurrency(b.low)}–${formatCurrency(b.high)}`, tone: 'off' };
  const last = b.changes.at(-1);
  if (b.change >= 0.5) return { label: `Up ${formatCurrency(b.change)} since ${shortMonth(last.date)}`, tone: 'up' };
  if (b.change <= -0.5) return { label: `Down ${formatCurrency(-b.change)} since ${shortMonth(last.date)}`, tone: 'down' };
  return { label: `Same price since ${shortMonth(b.first.date)}`, tone: 'off' };
}

export default function Policies({ data, addPolicy, updatePolicy, deletePolicy, updatePolicies }) {
  const today = todayISO();
  const policies = policiesOf(data);
  const [server, setServer] = useState({ state: 'checking' });
  const [pending, setPending] = useState([]);
  const [uploadError, setUploadError] = useState('');
  const uploads = useUnsavedUploads((fileId) => policiesRequest('delete', { fileId }));
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [messaging, setMessaging] = useState(null);
  const [reviewing, setReviewing] = useState({ state: 'idle' });
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    policiesRequest('status').then(
      (status) => setServer({ state: 'ready', ...status }),
      (err) => setServer({ state: err.code === 'NO_SERVER' ? 'unavailable' : 'error', message: err.message })
    );
  }, []);

  const costs = useMemo(() => recurringCosts(data, today), [data, today]);
  const balances = useMemo(() => balancesToday(data, today), [data, today]);
  const ownsHome = (data.mortgages?.properties || []).length > 0;
  const checks = useMemo(() => policyChecks(policies, { today, ...balances, ownsHome }), [policies, today, balances, ownsHome]);
  const current = currentPolicies(policies);
  const seriesOf = (id) => policySeries(policies).find((s) => s.some((p) => p.id === id)) || [];
  const live = current.filter(({ policy }) => !(ISO.test(policy.termEnd || '') && policy.termEnd < today));
  const premiums = live.reduce((s, { policy }) => s + annualPremium(policy), 0);
  const gaps = checks.filter((c) => c.kind === 'gap').length;
  const review = data.policies?.review;
  const writing = server.state === 'ready' && server.writing;

  const updatePending = (key, changes) => setPending((list) => list.map((p) => (p.key === key ? { ...p, ...changes } : p)));
  const dropPending = (item) => {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setPending((list) => list.filter((p) => p.key !== item.key));
  };

  const handleFiles = async (files) => {
    setUploadError('');
    for (const file of files) {
      if (!POLICY_ACCEPT.split(',').includes(file.type)) {
        setUploadError(`${file.name}: policy documents can be PDFs, or JPEG, PNG, WebP or GIF photos.`);
        continue;
      }
      if (file.size > POLICY_MAX_BYTES) {
        setUploadError(`${file.name} is over 15 MB.`);
        continue;
      }
      const key = pendingKey();
      setPending((list) => [...list, { key, fileName: file.name, mime: file.type, previewUrl: URL.createObjectURL(file), status: 'uploading', fields: BLANK }]);
      try {
        const { fileId } = await policiesRequest('upload', { name: file.name, mime: file.type, data: await fileToBase64(file) });
        uploads.uploaded(fileId);
        updatePending(key, { fileId, status: writing ? 'reading' : 'ready' });
        if (!writing) continue;
        try {
          const read = await policiesRequest('read', { fileId });
          updatePending(key, { status: 'ready', readBy: read.model, fields: fieldsFrom(read) });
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
    addPolicy({ ...fields, ...(item.fileId && { fileId: item.fileId, fileName: item.fileName, mime: item.mime }), ...(item.readBy && { readBy: item.readBy }) });
    dropPending(item);
  };

  const discardPending = (item) => {
    uploads.settled(item.fileId);
    if (item.fileId) policiesRequest('delete', { fileId: item.fileId }).catch(() => {});
    dropPending(item);
  };

  const removePolicy = async (policy) => {
    setActionError('');
    try {
      if (policy.fileId) await policiesRequest('delete', { fileId: policy.fileId });
      deletePolicy(policy.id);
    } catch (err) {
      setActionError(`Couldn't delete the policy document: ${err.message}`);
    }
  };

  const viewPolicy = async (policy) => {
    setActionError('');
    try {
      setViewing({ ...(await policyFileUrl(policy.fileId)), name: policy.fileName || policyName(policy) });
    } catch (err) {
      setActionError(`Couldn't open the document: ${err.message}`);
    }
  };

  const closeViewer = () => {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  };

  const runReview = async () => {
    setReviewing({ state: 'writing' });
    try {
      const facts = policyFacts(data, today, { checks, bills: costs.bills, notes: data.policies?.notes || '' });
      const { summary, findings, model } = await policiesRequest('review', { facts });
      updatePolicies({ review: { summary, findings, by: model, at: today } });
      setReviewing({ state: 'idle' });
    } catch (err) {
      setReviewing({ state: 'error', message: err.message });
    }
  };

  const previewOf = (item) => {
    if (!item.previewUrl) return null;
    return item.mime === 'application/pdf'
      ? <a href={item.previewUrl} target="_blank" rel="noreferrer" className="receipt-pdf">PDF: {item.fileName}</a>
      : <img src={item.previewUrl} alt={item.fileName} />;
  };

  const noticeOf = (item) => {
    if (item.error) return item.error;
    if (item.readBy) return 'Read by Claude: check each field before saving.';
    if (item.fileId && !writing) return 'Enter the policy details from the document.';
    return null;
  };

  const renewalText = (p) => {
    if (!ISO.test(p.termEnd || '')) return null;
    const days = daysBetween(today, p.termEnd);
    if (days < 0) return `ended ${p.termEnd}`;
    return days === 0 ? 'renews today' : `renews in ${days} day${days === 1 ? '' : 's'}`;
  };

  return (
    <div className="page policies-page">
      <h2>Bills &amp; Policies</h2>
      <p className="muted settings-help">
        What each recurring bill costs a year and how its price moved, your insurance policies and their coverage, and messages to ask for a
        lower price, cancel, or get quotes. Worth a look once a year, and a few weeks before a policy renews.
      </p>

      <div className="summary-grid">
        <SummaryCard label="Recurring bills" value={formatCurrency(costs.total)} accent note="a year, at today's prices" />
        <SummaryCard
          label="Price increases"
          value={costs.increases.length ? `+${formatCurrency(costs.increaseTotal)}` : 'None'}
          tone={costs.increases.length ? 'bad' : undefined}
          note={costs.increases.length ? `a year, from ${costs.increases.length} bill${costs.increases.length === 1 ? '' : 's'}` : 'no fixed price went up this year'}
        />
        <SummaryCard label="Insurance" value={live.length ? formatCurrency(premiums) : '-'} note={live.length ? `a year, ${live.length} polic${live.length === 1 ? 'y' : 'ies'}` : 'add a declarations page below'} />
        <SummaryCard label="Coverage gaps" value={String(gaps)} tone={gaps ? 'bad' : undefined} note={`${checks.length} thing${checks.length === 1 ? '' : 's'} to look at`} />
      </div>

      <div className="card">
        <h3>Recurring Bills</h3>
        {costs.bills.length === 0 ? (
          <p className="muted">No recurring bills found yet: they show up after three months of charges.</p>
        ) : (
          <div className="receipt-list">
            {costs.bills.map((b) => {
              const change = changeOf(b);
              const meta = [
                CATEGORY_MAP[b.category]?.name,
                b.since && `since ${shortMonth(b.since)}`,
                b.lastYear > 0 && `${formatCurrency(b.lastYear)} in the last 12 months`,
                b.yearAgo && `${formatCurrency(b.yearAgo.amount)} a year ago`,
              ];
              return (
                <div key={b.key} className="receipt-row">
                  <div className="receipt-main">
                    <div className="receipt-title">{b.name}</div>
                    <div className="receipt-meta">{meta.filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="receipt-side">
                    <span className="receipt-amount">{formatCurrency(b.amount)} <span className="muted bill-cadence">{billCadence(b)}</span></span>
                    <span className="receipt-meta">{formatCurrency(b.perYear)} a year</span>
                    <span className={`bill-change ${change.tone}`}>{change.label}</span>
                  </div>
                  <div className="receipt-actions">
                    {!b.manual && <button className="btn-icon" onClick={() => setMessaging({ bill: b, title: b.name })}>Draft Message</button>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="muted settings-help mt-12">
          Found from the last year of charges, like the Calendar&apos;s bills; mortgages are on the Mortgage page. A merchant whose bank description
          changed shows only under its newest name.
        </p>
      </div>

      <div className="card">
        <h3>Insurance Policies</h3>
        {server.state === 'unavailable' || server.state === 'error' ? (
          <p className="error-text">{server.message}</p>
        ) : (
          <>
            <p className="muted settings-help">
              {writing
                ? "Drop each policy's declarations page (from the insurer's website or the renewal notice). Claude reads it; you check the details before it's saved."
                : server.state === 'ready' ? server.problem : 'Drop each policy’s declarations page.'}
            </p>
            <FileDropZone onFiles={handleFiles} multiple accept={POLICY_ACCEPT} label="Drop declarations pages (PDFs or photos) here or" />
            {uploadError && <p className="error-text mt-12">{uploadError}</p>}
            <div className="data-actions mt-12">
              <button className="btn-secondary" onClick={() => setPending((list) => [...list, { key: pendingKey(), status: 'ready', fields: BLANK }])}>Add by Hand</button>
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
              <PolicyForm
                initial={item.fields}
                preview={previewOf(item)}
                notice={noticeOf(item)}
                saveLabel="Save Policy"
                cancelLabel="Discard"
                onSave={(fields) => savePending(item, fields)}
                onCancel={() => discardPending(item)}
              />
            )}
          </div>
        ))}

        {actionError && <p className="error-text mt-12">{actionError}</p>}
        {current.length > 0 && (
          <div className="receipt-list mt-12">
            {current.map(({ policy: p, since }) => {
              const earlier = seriesOf(p.id).slice(0, -1).reverse();
              const meta = [p.covers, p.termStart && p.termEnd && `${p.termStart} to ${p.termEnd}`, renewalText(p), since && earlier.length > 0 && `with them since ${shortMonth(since)}`];
              const limits = [
                p.liabilityLimit > 0 && `liability ${dollars(p.liabilityLimit)}`,
                p.dwellingLimit > 0 && `dwelling ${dollars(p.dwellingLimit)}`,
                p.deductible > 0 && `deductible ${dollars(p.deductible)}`,
              ];
              return (
                <div key={p.id} className="receipt-row">
                  <div className="receipt-main">
                    <div className="receipt-title">{policyName(p)}</div>
                    <div className="receipt-meta">{meta.filter(Boolean).join(' · ')}</div>
                    {limits.some(Boolean) && <div className="receipt-meta">{limits.filter(Boolean).join(' · ')}</div>}
                    {earlier.map((e) => (
                      <div key={e.id} className="receipt-meta">
                        Earlier: {e.termStart || '?'} to {e.termEnd || '?'}, {formatCurrency(annualPremium(e))} a year
                        <button className="btn-icon" onClick={() => setEditing(e)}>Edit</button>
                        <ConfirmButton label="Del" confirmLabel="Delete term?" className="btn-icon danger" onConfirm={() => removePolicy(e)} />
                      </div>
                    ))}
                  </div>
                  <div className="receipt-side">
                    <span className="receipt-amount">{formatCurrency(annualPremium(p))} <span className="muted bill-cadence">a year</span></span>
                    {termMonths(p) !== 12 && <span className="receipt-meta">{formatCurrency(p.premium)} for {termMonths(p)} months</span>}
                  </div>
                  <div className="receipt-actions">
                    {p.fileId && <button className="btn-icon" onClick={() => viewPolicy(p)}>View</button>}
                    <button className="btn-icon" onClick={() => setEditing(p)}>Edit</button>
                    <button className="btn-icon" onClick={() => setMessaging({ policy: p, series: seriesOf(p.id), title: policyName(p) })}>Draft Message</button>
                    <ConfirmButton label="Del" confirmLabel="Delete policy?" className="btn-icon danger" onConfirm={() => removePolicy(p)} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="muted settings-help mt-12">
          A renewal&apos;s declarations page goes in as its own entry: the earlier term stays, so price changes at renewal show. Documents are
          stored in MoneyLens&apos;s database on this computer (they aren&apos;t in JSON exports).
        </p>
      </div>

      <div className="card">
        <h3>Coverage Check</h3>
        {checks.length === 0 ? (
          <p className="muted">{current.length ? 'Nothing stands out from the figures here.' : 'Add a policy to check its coverage.'}</p>
        ) : (
          <div className="check-list">
            {checks.map((c, i) => (
              <div key={i} className="check-item">
                <span className={`check-kind ${c.kind}`}>{CHECK_LABEL[c.kind]}</span>
                <div><div className="receipt-title">{c.title}</div><div className="receipt-meta">{c.detail}</div></div>
              </div>
            ))}
          </div>
        )}

        <div className="form-group mt-12">
          <label>About your household (optional, for Claude&apos;s review)</label>
          <textarea
            key={`notes:${data.policies?.notes?.length || 0}`}
            className="letter-text short"
            defaultValue={data.policies?.notes || ''}
            placeholder="e.g. your state, who lives with you, how many cars and drivers, a pool or trampoline, a home business"
            onBlur={(e) => e.target.value !== (data.policies?.notes || '') && updatePolicies({ notes: e.target.value })}
          />
        </div>
        {writing && (
          <>
            <button className="btn-primary" onClick={runReview} disabled={!current.length || reviewing.state === 'writing'}>
              {reviewing.state === 'writing' ? 'Claude is reviewing…' : review ? 'Review Again with Claude' : 'Review with Claude'}
            </button>
            <p className="muted settings-help mt-12">
              Sends the policies&apos; details (not policy numbers or documents), your home&apos;s value, net worth and cash rounded, your insurance
              bills and the notes above to Anthropic.
            </p>
          </>
        )}
        {reviewing.state === 'error' && <p className="error-text mt-12">{reviewing.message}</p>}
        {review && (
          <div className="review-summary card mt-12">
            <p className="review-summary-text">{review.summary}</p>
            <div className="check-list mt-12">
              {review.findings.map((f, i) => (
                <div key={i} className="check-item">
                  <span className={`check-kind ${f.kind}`}>{CHECK_LABEL[f.kind] || 'Check'}</span>
                  <div>
                    <div className="receipt-title">{f.title}</div>
                    {f.policy && <div className="receipt-meta">{f.policy}</div>}
                    <div className="receipt-meta">{f.detail}</div>
                  </div>
                </div>
              ))}
            </div>
            <p className="muted review-written">Reviewed by Claude on {review.at}. It isn&apos;t advice from a licensed agent: confirm changes with your insurer.</p>
          </div>
        )}
      </div>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title="Edit Policy">
        {editing && (
          <PolicyForm
            key={editing.id}
            initial={formFrom(editing)}
            saveLabel="Save Changes"
            cancelLabel="Cancel"
            onSave={(fields) => { updatePolicy(editing.id, fields); setEditing(null); }}
            onCancel={() => setEditing(null)}
          />
        )}
      </Modal>

      <Modal isOpen={!!messaging} onClose={() => setMessaging(null)} title={messaging ? `Message: ${messaging.title}` : 'Message'}>
        {messaging && <MessageForm key={messaging.title} target={messaging} today={today} writing={writing} />}
      </Modal>

      <Modal isOpen={!!viewing} onClose={closeViewer} title={viewing?.name || 'Policy'}>
        {viewing && (viewing.mime === 'application/pdf'
          ? <iframe className="receipt-viewer" src={viewing.url} title={viewing.name} />
          : <img className="receipt-viewer" src={viewing.url} alt={viewing.name} />)}
      </Modal>
    </div>
  );
}
