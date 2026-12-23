import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import FileDropZone from '../components/FileDropZone';
import Modal from '../components/Modal';
import ConfirmButton from '../components/ConfirmButton';
import { todayISO } from '../utils/dates';
import { KIND_NAME, VAULT_KINDS, askDocuments, expiringDocuments, isIdKind, refFor, searchDocuments } from '../utils/vault';
import {
  MIN_PASSPHRASE, changePassphrase, createVault, decryptBytes, decryptJson, encryptBytes, encryptJson, toBase64, unlockVault,
} from '../utils/vaultCrypto';
import { VAULT_ACCEPT, VAULT_MAX_BYTES, downloadSealed, uploadSealed, vaultRequest } from '../utils/vaultClient';

// The unlocked vault key lives only in this tab's memory, here so it survives moving between pages; it's dropped after
// IDLE_LOCK_MS without using the vault, on Lock, and when the tab closes or reloads
const IDLE_LOCK_MS = 10 * 60 * 1000;
let session = null; // { key, lastUsed }

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const BLANK = { kind: '', title: '', person: '', issuer: '', date: '', expires: '', summary: '', facts: '', notes: '' };
const formFrom = (doc) => ({ ...BLANK, ...doc, facts: (doc.facts || []).join('\n') });
const metaFrom = (form) => ({
  kind: form.kind,
  title: form.title.trim(),
  person: form.person.trim(),
  issuer: form.issuer.trim(),
  date: ISO.test(form.date) ? form.date : '',
  expires: ISO.test(form.expires) ? form.expires : '',
  summary: form.summary.trim(),
  facts: form.facts.split('\n').map((f) => f.trim()).filter(Boolean),
  notes: form.notes.trim(),
});

let pendingSeq = 0;
const pendingKey = () => `pending_${++pendingSeq}`;

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(file);
});

// One document's description: the kind first (it decides whether Claude may read it), then what to find it by
function DocForm({ initial, preview, onDescribe, describing, notice, saveLabel, cancelLabel, onSave, onCancel, saving }) {
  const uid = useId();
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const idKind = isIdKind(form.kind);
  const valid = form.kind && form.title.trim();
  return (
    <div className="receipt-review">
      {preview && <div className="receipt-preview">{preview}</div>}
      <div>
        <div className="receipt-form-grid">
          <div className="form-group receipt-form-wide">
            <label htmlFor={`${uid}-1`}>Kind of document</label><select id={`${uid}-1`} value={form.kind} onChange={set('kind')}>
              <option value="">Choose…</option>
              <optgroup label="ID documents (never sent to Claude)">
                {VAULT_KINDS.filter((k) => k.id_document).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
              </optgroup>
              <optgroup label="Other papers">
                {VAULT_KINDS.filter((k) => !k.id_document).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
              </optgroup>
            </select>
          </div>
        </div>
        {form.kind && idKind && <p className="muted settings-help">ID documents stay private: Claude never sees them. Describe it below; leave the numbers on the document out.</p>}
        {form.kind && !idKind && onDescribe && (
          <div className="data-actions settings-help">
            <button className="btn-secondary" disabled={describing} onClick={() => onDescribe(form.kind, setForm)}>{describing ? 'Claude is reading…' : 'Fill In with Claude'}</button>
            <span className="muted tax-hint">Sends this one document to Anthropic; account numbers are left out of what's kept.</span>
          </div>
        )}
        {notice && <p className="muted settings-help">{notice}</p>}
        <div className="receipt-form-grid">
          <div className="form-group receipt-form-wide"><label htmlFor={`${uid}-2`}>Title</label><input id={`${uid}-2`} value={form.title} onChange={set('title')} placeholder="e.g. Birth certificate, or 529 statement Q3 2026" /></div>
          <div className="form-group"><label htmlFor={`${uid}-3`}>Whose</label><input id={`${uid}-3`} value={form.person} onChange={set('person')} /></div>
          <div className="form-group"><label htmlFor={`${uid}-4`}>Issued by</label><input id={`${uid}-4`} value={form.issuer} onChange={set('issuer')} /></div>
          <div className="form-group"><label htmlFor={`${uid}-5`}>Date</label><input id={`${uid}-5`} type="date" value={form.date} onChange={set('date')} /></div>
          <div className="form-group"><label htmlFor={`${uid}-6`}>Expires</label><input id={`${uid}-6`} type="date" value={form.expires} onChange={set('expires')} /></div>
          <div className="form-group receipt-form-wide"><label htmlFor={`${uid}-7`}>Summary</label><textarea id={`${uid}-7`} className="letter-text short" value={form.summary} onChange={set('summary')} /></div>
          <div className="form-group receipt-form-wide"><label htmlFor={`${uid}-8`}>Facts worth finding (one per line)</label><textarea id={`${uid}-8`} className="letter-text short" value={form.facts} onChange={set('facts')} placeholder="e.g. Balance $5,200 on Sep 30, 2026" /></div>
          <div className="form-group receipt-form-wide"><label htmlFor={`${uid}-9`}>Notes</label><input id={`${uid}-9`} value={form.notes} onChange={set('notes')} placeholder="e.g. original is in the fire safe" /></div>
        </div>
        <div className="data-actions">
          <button className="btn-primary" onClick={() => onSave(metaFrom(form))} disabled={!valid || saving}>{saving ? 'Encrypting…' : saveLabel}</button>
          <button className="btn-secondary" onClick={onCancel}>{cancelLabel}</button>
        </div>
      </div>
    </div>
  );
}

function PassphraseForm({ create, onSubmit, busy, error }) {
  const uid = useId();
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const mismatch = create && again && pass !== again;
  const ready = pass.length >= (create ? MIN_PASSPHRASE : 1) && (!create || pass === again);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) onSubmit(pass); }}>
      <div className="receipt-form-grid">
        <div className="form-group"><label htmlFor={`${uid}-10`}>{create ? 'New passphrase' : 'Passphrase'}</label><input id={`${uid}-10`} type="password" autoComplete={create ? 'new-password' : 'current-password'} value={pass} onChange={(e) => setPass(e.target.value)} autoFocus /></div>
        {create && <div className="form-group"><label htmlFor={`${uid}-11`}>Same again</label><input id={`${uid}-11`} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></div>}
      </div>
      {mismatch && <p className="error-text">The two don&apos;t match.</p>}
      {error && <p className="error-text">{error}</p>}
      <button className="btn-primary" type="submit" disabled={!ready || busy}>{busy ? 'Working…' : create ? 'Create the Vault' : 'Unlock'}</button>
    </form>
  );
}

export default function Vault({ data, createVaultData, setVaultHeader, addVaultDocument, updateVaultDocument, deleteVaultDocument, deleteVaultData }) {
  const today = todayISO();
  const vault = data.vault;
  const entries = useMemo(() => vault?.documents || [], [vault]);
  const [key, setKey] = useState(() => (session && Date.now() - session.lastUsed < IDLE_LOCK_MS ? session.key : null));
  const [docs, setDocs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [server, setServer] = useState({ state: 'checking' });
  const [pending, setPending] = useState([]);
  const [uploadError, setUploadError] = useState('');
  const [query, setQuery] = useState('');
  const [asking, setAsking] = useState({ state: 'idle' });
  const [question, setQuestion] = useState('');
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [changing, setChanging] = useState(null);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    vaultRequest('status').then(
      (status) => setServer({ state: 'ready', ...status }),
      (err) => setServer({ state: err.code === 'NO_SERVER' ? 'unavailable' : 'error', message: err.message })
    );
  }, []);

  const lock = useCallback(() => {
    session = null;
    setKey(null);
    setDocs([]);
    setAsking({ state: 'idle' });
    setQuestion('');
    setEditing(null);
    setViewing((v) => {
      if (v) URL.revokeObjectURL(v.url);
      return null;
    });
    setPending((list) => {
      list.forEach((p) => p.previewUrl && URL.revokeObjectURL(p.previewUrl));
      return [];
    });
  }, []);
  const touch = () => { if (session) session.lastUsed = Date.now(); };

  // Lock when idle
  useEffect(() => {
    if (!key) return undefined;
    const timer = setInterval(() => { if (!session || Date.now() - session.lastUsed >= IDLE_LOCK_MS) lock(); }, 30 * 1000);
    return () => clearInterval(timer);
  }, [key, lock]);

  // Decrypt the descriptions whenever the vault changes while it's unlocked
  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    Promise.all(entries.map(async (e) => {
      try {
        return { ...(await decryptJson(key, e.sealed)), id: e.id, fileId: e.fileId, addedAt: e.addedAt };
      } catch {
        return { id: e.id, fileId: e.fileId, addedAt: e.addedAt, title: "This description can't be decrypted", kind: 'other', broken: true };
      }
    })).then((list) => !cancelled && setDocs(list));
    return () => { cancelled = true; };
  }, [key, entries]);

  const writing = server.state === 'ready' && server.writing;
  const shown = useMemo(() => searchDocuments(docs, query), [docs, query]);
  const expiring = useMemo(() => expiringDocuments(docs, today), [docs, today]);
  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);

  const create = async (pass) => {
    setBusy(true);
    setError('');
    try {
      const { header, key: k } = await createVault(pass);
      createVaultData(header);
      session = { key: k, lastUsed: Date.now() };
      setKey(k);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const unlock = async (pass) => {
    setBusy(true);
    setError('');
    try {
      const k = await unlockVault(vault, pass);
      session = { key: k, lastUsed: Date.now() };
      setKey(k);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const forgetAll = async () => {
    setActionError('');
    try {
      for (const e of entries) await vaultRequest('delete', { fileId: e.fileId });
      deleteVaultData();
      lock();
    } catch (err) {
      setActionError(`Couldn't delete every file: ${err.message}`);
    }
  };

  const updatePending = (k, changes) => setPending((list) => list.map((p) => (p.key === k ? { ...p, ...changes } : p)));
  const dropPending = (item) => {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setPending((list) => list.filter((p) => p.key !== item.key));
  };
  const handleFiles = async (files) => {
    touch();
    setUploadError('');
    for (const file of files) {
      if (!VAULT_ACCEPT.split(',').includes(file.type)) {
        setUploadError(`${file.name}: documents can be PDFs, or JPEG, PNG, WebP or GIF photos.`);
        continue;
      }
      if (file.size > VAULT_MAX_BYTES) {
        setUploadError(`${file.name} is over 15 MB.`);
        continue;
      }
      const bytes = await readFile(file);
      setPending((list) => [...list, { key: pendingKey(), file, bytes, fileName: file.name, mime: file.type, previewUrl: URL.createObjectURL(file), fields: { ...BLANK, title: file.name.replace(/\.[a-z0-9]+$/i, '') } }]);
    }
  };
  const describe = async (item, kind, setForm) => {
    touch();
    updatePending(item.key, { describing: true, error: null });
    try {
      const out = await vaultRequest('describe', { kind, mime: item.mime, data: toBase64(item.bytes) });
      setForm((f) => ({
        ...f,
        kind: out.kind || f.kind,
        title: out.title || f.title,
        person: out.person || f.person,
        issuer: out.issuer || f.issuer,
        date: ISO.test(out.date || '') ? out.date : f.date,
        expires: ISO.test(out.expires || '') ? out.expires : f.expires,
        summary: out.summary || f.summary,
        facts: (out.facts || []).join('\n') || f.facts,
      }));
      updatePending(item.key, { describing: false, describedBy: out.model });
    } catch (err) {
      updatePending(item.key, { describing: false, error: err.message });
    }
  };
  const savePending = async (item, meta) => {
    touch();
    updatePending(item.key, { saving: true, error: null });
    try {
      const fileId = await uploadSealed(await encryptBytes(key, item.bytes));
      const sealed = await encryptJson(key, { ...meta, fileName: item.fileName, mime: item.mime, size: item.bytes.length, ...(item.describedBy && { describedBy: item.describedBy }) });
      addVaultDocument({ fileId, sealed });
      dropPending(item);
    } catch (err) {
      updatePending(item.key, { saving: false, error: `Couldn't save it: ${err.message}` });
    }
  };

  const saveEdit = async (doc, meta) => {
    touch();
    const kept = Object.fromEntries(Object.entries(doc).filter(([k]) => !['id', 'fileId', 'addedAt', 'broken'].includes(k)));
    updateVaultDocument(doc.id, await encryptJson(key, { ...kept, ...meta }));
    setEditing(null);
  };
  const remove = async (doc) => {
    setActionError('');
    try {
      await vaultRequest('delete', { fileId: doc.fileId });
      deleteVaultDocument(doc.id);
    } catch (err) {
      setActionError(`Couldn't delete the file: ${err.message}`);
    }
  };
  const view = async (doc) => {
    touch();
    setActionError('');
    try {
      const bytes = await decryptBytes(key, await downloadSealed(doc.fileId));
      setViewing({ url: URL.createObjectURL(new Blob([bytes], { type: doc.mime })), mime: doc.mime, name: doc.title });
    } catch (err) {
      setActionError(`Couldn't open it: ${err.message}`);
    }
  };
  const closeViewer = () => {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  };

  const ask = async () => {
    touch();
    setAsking({ state: 'asking' });
    try {
      const { answer, documentIds } = await vaultRequest('ask', { question, documents: askDocuments(docs) });
      if (!session) return; // locked while waiting: the answer is about documents no longer open
      const idOf = new Map(docs.map((d, i) => [refFor(i), d.id]));
      setAsking({ state: 'done', answer, documentIds: [...new Set(documentIds.map((ref) => idOf.get(ref)).filter(Boolean))] });
    } catch (err) {
      setAsking({ state: 'error', message: err.message });
    }
  };

  const submitChange = async (form) => {
    setChanging((c) => ({ ...c, busy: true, error: '' }));
    try {
      setVaultHeader(await changePassphrase(vault, form.current, form.next));
      setChanging({ done: true });
    } catch (err) {
      setChanging((c) => ({ ...c, busy: false, error: err.message }));
    }
  };

  const metaLine = (d) => [KIND_NAME[d.kind], d.person, d.issuer, d.date && `dated ${d.date}`, d.expires && `expires ${d.expires}`].filter(Boolean).join(' · ');
  const previewOf = (item) => (item.mime === 'application/pdf'
    ? <a href={item.previewUrl} target="_blank" rel="noreferrer" className="receipt-pdf">PDF: {item.fileName}</a>
    : <img src={item.previewUrl} alt={item.fileName} />);

  if (server.state === 'unavailable' || server.state === 'error') {
    return <div className="page"><h2>Family Documents</h2><div className="card"><p className="error-text">{server.message}</p></div></div>;
  }

  if (!vault) {
    return (
      <div className="page vault-page">
        <h2>Family Documents</h2>
        <div className="card">
          <h3>Create Your Vault</h3>
          <p className="muted settings-help">
            Birth certificates, Social Security cards, passports, statements, policies: each file and its description is encrypted in this browser
            with a key only your passphrase opens, before it reaches MoneyLens&apos;s database. Anyone else who can reach MoneyLens sees only scrambled data.
          </p>
          <p className="settings-help"><strong>There&apos;s no way to recover a forgotten passphrase.</strong> Write it down somewhere safe, and keep the paper originals.</p>
          <PassphraseForm create onSubmit={create} busy={busy} error={error} />
          <p className="muted tax-hint">At least {MIN_PASSPHRASE} characters; four or five random words are strong and easy to type.</p>
        </div>
      </div>
    );
  }

  if (!key) {
    return (
      <div className="page vault-page">
        <h2>Family Documents</h2>
        <div className="card">
          <h3>Unlock</h3>
          <p className="muted settings-help">{entries.length} document{entries.length === 1 ? '' : 's'}, encrypted. The vault locks again after 10 minutes without use.</p>
          <PassphraseForm onSubmit={unlock} busy={busy} error={error} />
        </div>
        <div className="card">
          <h3>Forgot the Passphrase?</h3>
          <p className="muted settings-help">The documents can&apos;t be opened without it. You can delete the vault and its files and start again.</p>
          {actionError && <p className="error-text">{actionError}</p>}
          <ConfirmButton label="Delete the Vault" confirmLabel={`Delete ${entries.length} documents for good?`} onConfirm={forgetAll} />
        </div>
      </div>
    );
  }

  return (
    <div className="page vault-page" onPointerDown={touch} onKeyDown={touch}>
      <div className="page-header">
        <h2>Family Documents</h2>
        <div className="page-header-actions">
          <button className="btn-secondary" onClick={() => setChanging({})}>Change Passphrase</button>
          <button className="btn-primary" onClick={lock}>Lock</button>
        </div>
      </div>

      {expiring.length > 0 && (
        <div className="card">
          <h3>Expiring Soon</h3>
          {expiring.map((d) => (
            <div key={d.id} className="check-item mt-12">
              <span className={`check-kind ${d.daysLeft < 0 ? 'gap' : 'check'}`}>{d.daysLeft < 0 ? 'Expired' : `${d.daysLeft} d`}</span>
              <div>
                <div className="receipt-title">{d.title}{d.person ? ` · ${d.person}` : ''}</div>
                <div className="receipt-meta">{d.daysLeft < 0 ? `Expired ${d.expires}.` : `Expires ${d.expires}.`}{d.kind === 'passport' ? ' Passport renewals can take weeks: start a few months ahead.' : ''}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h3>Find</h3>
        <div className="form-group"><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search titles, people, issuers, facts" aria-label="Search" /></div>
        {writing && (
          <>
            <div className="vault-ask">
              <input value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && question.trim() && ask()} placeholder="Or ask, e.g. When does my passport expire?" aria-label="Question" />
              <button className="btn-primary" onClick={ask} disabled={!question.trim() || asking.state === 'asking' || !docs.length}>{asking.state === 'asking' ? 'Asking…' : 'Ask Claude'}</button>
            </div>
            <p className="muted tax-hint">Claude answers from the descriptions (not the files), with numbers removed.</p>
          </>
        )}
        {asking.state === 'error' && <p className="error-text mt-12">{asking.message}</p>}
        {asking.state === 'done' && (
          <div className="review-summary card mt-12">
            <p className="review-summary-text">{asking.answer}</p>
            {asking.documentIds.length > 0 && (
              <div className="data-actions mt-12">
                {asking.documentIds.map((id) => byId.get(id)).filter(Boolean).map((d) => <button key={d.id} className="btn-secondary" onClick={() => view(d)}>{d.title}</button>)}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <h3>Add Documents</h3>
        <FileDropZone onFiles={handleFiles} multiple accept={VAULT_ACCEPT} label="Drop scans, photos or PDFs here or" />
        {uploadError && <p className="error-text mt-12">{uploadError}</p>}
        <p className="muted tax-hint">Nothing leaves this browser until you save (encrypted) or choose Fill In with Claude for a document that isn&apos;t an ID.</p>
        {pending.map((item) => (
          <div key={item.key} className="receipt-pending">
            <DocForm
              initial={item.fields}
              preview={previewOf(item)}
              onDescribe={writing ? (kind, setForm) => describe(item, kind, setForm) : null}
              describing={item.describing}
              notice={item.error || (item.describedBy ? 'Filled in by Claude: check it before saving.' : null)}
              saveLabel="Encrypt and Save"
              cancelLabel="Discard"
              saving={item.saving}
              onSave={(meta) => savePending(item, meta)}
              onCancel={() => dropPending(item)}
            />
          </div>
        ))}
      </div>

      <div className="card">
        <h3>Documents{query ? ` matching “${query}”` : ''}</h3>
        {actionError && <p className="error-text">{actionError}</p>}
        {shown.length === 0 ? (
          <p className="muted">{docs.length ? 'Nothing matches.' : 'No documents yet.'}</p>
        ) : (
          <div className="receipt-list">
            {shown.map((d) => (
              <div key={d.id} className="receipt-row">
                <div className="receipt-main">
                  <div className="receipt-title">{d.title}{isIdKind(d.kind) && <span className="vault-id-badge">ID</span>}</div>
                  <div className="receipt-meta">{metaLine(d)}</div>
                  {d.summary && <div className="receipt-meta">{d.summary}</div>}
                  {d.notes && <div className="receipt-meta">{d.notes}</div>}
                </div>
                <div className="receipt-side" />
                <div className="receipt-actions">
                  {!d.broken && <button className="btn-icon" onClick={() => view(d)}>View</button>}
                  {!d.broken && <button className="btn-icon" onClick={() => setEditing(d)}>Edit</button>}
                  <ConfirmButton label="Del" confirmLabel="Delete for good?" className="btn-icon danger" onConfirm={() => remove(d)} />
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="muted settings-help mt-12">
          Files are kept encrypted in MoneyLens&apos;s database on this computer. JSON exports include the encrypted descriptions but not the files.
        </p>
      </div>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title="Edit Document">
        {editing && <DocForm initial={formFrom(editing)} saveLabel="Save" cancelLabel="Cancel" onSave={(meta) => saveEdit(editing, meta)} onCancel={() => setEditing(null)} />}
      </Modal>
      <Modal isOpen={!!viewing} onClose={closeViewer} title={viewing?.name || 'Document'}>
        {viewing && (viewing.mime === 'application/pdf'
          ? <iframe className="receipt-viewer" src={viewing.url} title={viewing.name} />
          : <img className="receipt-viewer" src={viewing.url} alt={viewing.name} />)}
      </Modal>
      <Modal isOpen={!!changing} onClose={() => setChanging(null)} title="Change Passphrase">
        {changing?.done ? (
          <p>Changed. Use the new passphrase from now on.</p>
        ) : changing && (
          <ChangeForm busy={changing.busy} error={changing.error} onSubmit={submitChange} />
        )}
      </Modal>
    </div>
  );
}

function ChangeForm({ busy, error, onSubmit }) {
  const uid = useId();
  const [form, setForm] = useState({ current: '', next: '', again: '' });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const ready = form.current && form.next.length >= MIN_PASSPHRASE && form.next === form.again;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) onSubmit(form); }}>
      <div className="form-group"><label htmlFor={`${uid}-12`}>Current passphrase</label><input id={`${uid}-12`} type="password" autoComplete="current-password" value={form.current} onChange={set('current')} /></div>
      <div className="form-group"><label htmlFor={`${uid}-13`}>New passphrase</label><input id={`${uid}-13`} type="password" autoComplete="new-password" value={form.next} onChange={set('next')} /></div>
      <div className="form-group"><label htmlFor={`${uid}-14`}>Same again</label><input id={`${uid}-14`} type="password" autoComplete="new-password" value={form.again} onChange={set('again')} /></div>
      {form.again && form.next !== form.again && <p className="error-text">The two don&apos;t match.</p>}
      {error && <p className="error-text">{error}</p>}
      <button className="btn-primary" type="submit" disabled={!ready || busy}>{busy ? 'Working…' : 'Change'}</button>
    </form>
  );
}
