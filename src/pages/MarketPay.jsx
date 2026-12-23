import { useEffect, useMemo, useState } from 'react';
import FileDropZone from '../components/FileDropZone';
import Modal from '../components/Modal';
import ConfirmButton from '../components/ConfirmButton';
import { formatCurrency } from '../constants/categories';
import { todayISO } from '../utils/dates';
import { makeId } from '../utils/ids';
import { WORKPLACES, isFresh, levelStats, payOf, payPosition, positionText, talkFacts, yearlyRange } from '../utils/pay';
import { POSTING_ACCEPT, POSTING_MAX_BYTES, fileToBase64, payRequest } from '../utils/payClient';

const dollars = (n) => formatCurrency(Math.round(n || 0)).replace(/\.00$/, '');
const short = (n) => (n >= 1000 ? `$${Math.round(n / 1000)}k` : dollars(n));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const WORKPLACE_NAME = Object.fromEntries(WORKPLACES.map((w) => [w.id, w.name]));
const BLANK = { company: '', title: '', statedLevel: '', levelId: '', payMin: '', payMax: '', period: 'year', location: '', workplace: 'unknown', posted: '', experience: '', clearance: '', url: '', notes: '' };
const text = (n) => (Number(n) ? String(n) : '');
const fieldsFrom = (read) => ({
  ...BLANK,
  ...Object.fromEntries(Object.keys(BLANK).filter((k) => typeof read[k] === 'string').map((k) => [k, read[k]])),
  levelId: read.levelId && read.levelId !== 'none' ? read.levelId : '',
  payMin: text(read.payMin),
  payMax: text(read.payMax),
  posted: ISO.test(read.posted || '') ? read.posted : '',
});
const postingFrom = (form) => ({
  ...Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
  payMin: Number(form.payMin) || 0,
  payMax: Number(form.payMax) || 0,
  posted: ISO.test(form.posted) ? form.posted : '',
});
const formFrom = (p) => ({ ...BLANK, ...p, payMin: text(p.payMin), payMax: text(p.payMax) });

function PostingForm({ initial, levels, hint, saveLabel, cancelLabel, onSave, onCancel }) {
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const valid = (form.company.trim() || form.title.trim()) && (Number(form.payMin) > 0 || Number(form.payMax) > 0);
  return (
    <div>
      {hint && <p className="muted settings-help">{hint}</p>}
      <div className="receipt-form-grid">
        <div className="form-group"><label>Company</label><input value={form.company} onChange={set('company')} /></div>
        <div className="form-group"><label>Title</label><input value={form.title} onChange={set('title')} /></div>
        <div className="form-group">
          <label>On your ladder</label>
          <select value={form.levelId} onChange={set('levelId')}>
            <option value="">Not placed</option>
            {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div className="form-group"><label>Level as posted</label><input value={form.statedLevel} onChange={set('statedLevel')} placeholder="e.g. Senior, Level 3" /></div>
        <div className="form-group"><label>Pay from</label><input type="number" min="0" value={form.payMin} onChange={set('payMin')} /></div>
        <div className="form-group"><label>Pay to</label><input type="number" min="0" value={form.payMax} onChange={set('payMax')} /></div>
        <div className="form-group">
          <label>Per</label>
          <select value={form.period} onChange={set('period')}><option value="year">Year</option><option value="hour">Hour</option></select>
        </div>
        <div className="form-group">
          <label>Workplace</label>
          <select value={form.workplace} onChange={set('workplace')}>{WORKPLACES.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
        </div>
        <div className="form-group"><label>Location</label><input value={form.location} onChange={set('location')} /></div>
        <div className="form-group"><label>Posted</label><input type="date" value={form.posted} onChange={set('posted')} /></div>
        <div className="form-group"><label>Experience asked</label><input value={form.experience} onChange={set('experience')} placeholder="e.g. 5+ years" /></div>
        <div className="form-group"><label>Clearance</label><input value={form.clearance} onChange={set('clearance')} /></div>
        <div className="form-group receipt-form-wide"><label>Link</label><input value={form.url} onChange={set('url')} placeholder="optional" /></div>
        <div className="form-group receipt-form-wide"><label>Notes</label><input value={form.notes} onChange={set('notes')} /></div>
      </div>
      <div className="data-actions">
        <button className="btn-primary" disabled={!valid} onClick={() => onSave(postingFrom(form))}>{saveLabel}</button>
        <button className="btn-secondary" onClick={onCancel}>{cancelLabel}</button>
      </div>
    </div>
  );
}

// One level's market: the full range faint, the typical range solid, the median as a tick, and the user's pay as a line
function LevelBar({ s, scale, base, mine }) {
  const at = (n) => `${Math.max(0, Math.min(100, ((n - scale.min) / (scale.max - scale.min)) * 100))}%`;
  const width = (a, b) => `${Math.max(0.5, ((b - a) / (scale.max - scale.min)) * 100)}%`;
  return (
    <div className={`level-row${mine ? ' mine' : ''}`}>
      <div className="level-name">
        <span>{s.name}</span>
        <span className="muted tax-note">{s.count ? `${s.count} posting${s.count === 1 ? '' : 's'}` : 'no postings yet'}{s.note ? ` · ${s.note}` : ''}</span>
      </div>
      <div className="level-track">
        {s.count > 0 && (
          <>
            <div className="level-full" style={{ left: at(s.low), width: width(s.low, s.high) }} />
            <div className="level-typical" style={{ left: at(s.typicalLow), width: width(s.typicalLow, s.typicalHigh) }} />
            <div className="level-median" style={{ left: at(s.median) }} title={`median ${dollars(s.median)}`} />
          </>
        )}
        {base > 0 && <div className="level-you" style={{ left: at(base) }} title={`your pay ${dollars(base)}`} />}
      </div>
      <div className="level-figures muted">{s.count ? `${short(s.typicalLow)}–${short(s.typicalHigh)} · median ${short(s.median)}` : ''}</div>
    </div>
  );
}

export default function MarketPay({ data, updatePay, updatePayCurrent, addPosting, updatePosting, deletePosting }) {
  const today = todayISO();
  const pay = payOf(data);
  const [server, setServer] = useState({ state: 'checking' });
  const [paste, setPaste] = useState('');
  const [reading, setReading] = useState({ state: 'idle' });
  const [draft, setDraft] = useState(null); // { key, fields, hint }
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState('');
  const [talking, setTalking] = useState({ state: 'idle' });

  useEffect(() => {
    payRequest('status').then(
      (status) => setServer({ state: 'ready', ...status }),
      (err) => setServer({ state: err.code === 'NO_SERVER' ? 'unavailable' : 'error', message: err.message })
    );
  }, []);

  const stats = useMemo(() => levelStats(pay, today), [pay, today]);
  const position = payPosition(pay, stats);
  const base = Number(pay.current.base) || 0;
  const writing = server.state === 'ready' && server.writing;
  const withData = stats.filter((s) => s.count);
  const scale = withData.length
    ? (() => {
      const lo = Math.min(...withData.map((s) => s.low), base || Infinity);
      const hi = Math.max(...withData.map((s) => s.high), base || 0);
      const pad = (hi - lo) * 0.05 || 5000;
      return { min: lo - pad, max: hi + pad };
    })()
    : null;
  const levelName = Object.fromEntries(pay.levels.map((l) => [l.id, l.name]));
  const postings = [...pay.postings]
    .filter((p) => !filter || (filter === 'none' ? !p.levelId : p.levelId === filter))
    .sort((a, b) => (b.posted || b.addedAt || '').localeCompare(a.posted || a.addedAt || ''));

  const read = async (body) => {
    setReading({ state: 'reading' });
    try {
      const out = await payRequest('read', { ...body, levels: pay.levels, today });
      setDraft({ key: Date.now(), fields: fieldsFrom(out), hint: `Read by Claude: check it before saving.${out.levelReason && out.levelId !== 'none' ? ` Placed on ${levelName[out.levelId]}: ${out.levelReason}` : ''}`, readBy: out.model });
      setPaste('');
      setReading({ state: 'idle' });
    } catch (err) {
      setReading({ state: 'error', message: err.message });
    }
  };
  const readFile = async ([file]) => {
    if (!file) return;
    if (!POSTING_ACCEPT.split(',').includes(file.type) || file.size > POSTING_MAX_BYTES) {
      setReading({ state: 'error', message: 'Postings can be screenshots (JPEG, PNG, WebP, GIF) or PDFs up to 15 MB.' });
      return;
    }
    await read({ mime: file.type, data: await fileToBase64(file) });
  };

  const setLevels = (levels) => updatePay({ levels });
  const moveLevel = (i, by) => {
    const next = [...pay.levels];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setLevels(next);
  };

  const talk = async () => {
    setTalking({ state: 'writing' });
    try {
      const { summary, points, caution, model } = await payRequest('talk', { facts: talkFacts(pay, today) });
      updatePay({ talkingPoints: { summary, points, caution, by: model, at: today } });
      setTalking({ state: 'idle' });
    } catch (err) {
      setTalking({ state: 'error', message: err.message });
    }
  };

  return (
    <div className="page market-pay">
      <h2>Market Pay</h2>
      <p className="muted settings-help">
        Job postings with pay ranges, placed on your own career ladder, show what your level and the next one pay. Add postings you find (paste them
        or screenshot them); nothing is fetched from job sites.
      </p>

      <div className="card">
        <h3>Your Role</h3>
        <div className="receipt-form-grid">
          <div className="form-group"><label>Title</label><input defaultValue={pay.current.title || ''} onBlur={(e) => e.target.value !== (pay.current.title || '') && updatePayCurrent({ title: e.target.value.trim() })} /></div>
          <div className="form-group"><label>Base pay (a year)</label><input type="number" min="0" defaultValue={pay.current.base || ''} onBlur={(e) => Number(e.target.value) !== Number(pay.current.base || 0) && updatePayCurrent({ base: Number(e.target.value) || undefined })} /></div>
          <div className="form-group">
            <label>Your level</label>
            <select value={pay.current.levelId || ''} onChange={(e) => updatePayCurrent({ levelId: e.target.value || undefined })}>
              <option value="">{pay.levels.length ? 'Choose…' : 'Add your ladder below first'}</option>
              {pay.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Aiming for</label>
            <select value={pay.current.targetLevelId || ''} onChange={(e) => updatePayCurrent({ targetLevelId: e.target.value || undefined })}>
              <option value="">Not set</option>
              {pay.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="card">
        <h3>Market by Level</h3>
        {!scale ? (
          <p className="muted">Add postings and place them on your ladder to see each level&apos;s range.</p>
        ) : (
          <>
            {stats.map((s) => <LevelBar key={s.id} s={s} scale={scale} base={base} mine={s.id === pay.current.levelId} />)}
            <div className="level-legend muted">
              <span><i className="lg-typical" /> typical range</span><span><i className="lg-full" /> lowest to highest</span><span><i className="lg-median" /> median</span>{base > 0 && <span><i className="lg-you" /> your pay</span>}
            </div>
          </>
        )}
        {position && position.level.count > 0 && (
          <p className="tax-w4">
            Your {dollars(position.base)} is{' '}
            {position.share !== null && `${positionText(position.share)} for ${position.level.name} (${dollars(position.level.typicalLow)}–${dollars(position.level.typicalHigh)}), `}
            {position.vsMedian >= 0 ? `${dollars(position.vsMedian)} above` : `${dollars(-position.vsMedian)} below`} {position.share !== null ? 'its' : `${position.level.name}'s`} median.
            {position.toNextMedian !== null && ` ${position.next.name}'s median is ${position.toNextMedian >= 0 ? `${dollars(position.toNextMedian)} more` : `${dollars(-position.toNextMedian)} less`}.`}
            {position.level.count < 5 && ` Only ${position.level.count} posting${position.level.count === 1 ? '' : 's'} at your level so far: add more for a steadier range.`}
          </p>
        )}
        <p className="muted tax-hint">Ranges count postings from the last 18 months; hourly ranges are counted as 2,080 hours a year. Postings show what new hires are offered, not what current employees are paid.</p>
      </div>

      <div className="card">
        <h3>Add a Posting</h3>
        {writing ? (
          <>
            <div className="form-group">
              <textarea className="letter-text short" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste a job posting (the whole page is fine)" aria-label="Posting text" />
            </div>
            <div className="data-actions">
              <button className="btn-primary" disabled={!paste.trim() || reading.state === 'reading'} onClick={() => read({ text: paste })}>{reading.state === 'reading' ? 'Claude is reading…' : 'Read with Claude'}</button>
              <button className="btn-secondary" onClick={() => setDraft({ key: Date.now(), fields: BLANK })}>Enter by Hand</button>
            </div>
            <div className="mt-12"><FileDropZone onFiles={readFile} accept={POSTING_ACCEPT} label="Or drop a screenshot or PDF of a posting here or" /></div>
            <p className="muted tax-hint">Claude reads the posting with your ladder (level names and notes) and suggests where it fits.</p>
          </>
        ) : (
          <>
            {server.state !== 'checking' && <p className="muted settings-help">{server.problem || server.message}</p>}
            <button className="btn-secondary" onClick={() => setDraft({ key: Date.now(), fields: BLANK })}>Enter by Hand</button>
          </>
        )}
        {reading.state === 'error' && <p className="error-text mt-12">{reading.message}</p>}
        {draft && (
          <div className="receipt-pending">
            <PostingForm key={draft.key} initial={draft.fields} levels={pay.levels} hint={draft.hint} saveLabel="Save Posting" cancelLabel="Discard"
              onSave={(p) => { addPosting({ ...p, ...(draft.readBy && { readBy: draft.readBy }) }); setDraft(null); }} onCancel={() => setDraft(null)} />
          </div>
        )}
      </div>

      <div className="card">
        <div className="page-header">
          <h3>Postings</h3>
          <select className="month-select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Level">
            <option value="">All levels</option>
            {pay.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            <option value="none">Not placed</option>
          </select>
        </div>
        {postings.length === 0 ? (
          <p className="muted">No postings{filter ? ' here' : ' yet'}.</p>
        ) : (
          <div className="receipt-list">
            {postings.map((p) => {
              const r = yearlyRange(p);
              const fresh = isFresh(p, today);
              const meta = [p.title, p.statedLevel && `posted as ${p.statedLevel}`, p.location, p.workplace && p.workplace !== 'unknown' && WORKPLACE_NAME[p.workplace], p.experience, p.clearance && `clearance: ${p.clearance}`, p.posted && `posted ${p.posted}`];
              return (
                <div key={p.id} className={`receipt-row${fresh ? '' : ' muted-row'}`}>
                  <div className="receipt-main">
                    <div className="receipt-title">{p.company || p.title}{p.levelId && <span className="vault-id-badge">{levelName[p.levelId] || 'level removed'}</span>}</div>
                    <div className="receipt-meta">{meta.filter(Boolean).join(' · ')}</div>
                    {p.notes && <div className="receipt-meta">{p.notes}</div>}
                    {!fresh && <div className="receipt-meta">Older than 18 months: not counted.</div>}
                  </div>
                  <div className="receipt-side">
                    {r && <span className="receipt-amount">{short(r.low)}–{short(r.high)}</span>}
                    {p.period === 'hour' && <span className="receipt-meta">${p.payMin}–${p.payMax} an hour</span>}
                  </div>
                  <div className="receipt-actions">
                    {p.url && /^https?:\/\//.test(p.url) && <a className="btn-icon" href={p.url} target="_blank" rel="noreferrer">Open</a>}
                    <button className="btn-icon" onClick={() => setEditing(p)}>Edit</button>
                    <ConfirmButton label="Del" confirmLabel="Delete posting?" className="btn-icon danger" onConfirm={() => deletePosting(p.id)} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card">
        <h3>Your Career Ladder</h3>
        <p className="muted settings-help">Your employer&apos;s levels, lowest first, with a note on what each means (years, scope) to help place postings from other companies.</p>
        {pay.levels.map((l, i) => (
          <div key={l.id} className="ladder-edit">
            <input defaultValue={l.name} aria-label="Level name" onBlur={(e) => e.target.value.trim() && e.target.value !== l.name && setLevels(pay.levels.map((x) => (x.id === l.id ? { ...x, name: e.target.value.trim() } : x)))} />
            <input defaultValue={l.note || ''} placeholder="e.g. 5-8 years, leads small projects" aria-label="Level note" onBlur={(e) => e.target.value !== (l.note || '') && setLevels(pay.levels.map((x) => (x.id === l.id ? { ...x, note: e.target.value.trim() } : x)))} />
            <button className="btn-icon" disabled={i === 0} onClick={() => moveLevel(i, -1)} aria-label="Move up">↑</button>
            <button className="btn-icon" disabled={i === pay.levels.length - 1} onClick={() => moveLevel(i, 1)} aria-label="Move down">↓</button>
            <ConfirmButton label="✕" confirmLabel="Remove?" className="btn-icon danger" onConfirm={() => setLevels(pay.levels.filter((x) => x.id !== l.id))} />
          </div>
        ))}
        <button className="btn-icon" onClick={() => setLevels([...pay.levels, { id: makeId('lvl'), name: `Level ${pay.levels.length + 1}` }])}>+ Add Level</button>
      </div>

      <div className="card">
        <h3>Talking Points</h3>
        {writing ? (
          <>
            <button className="btn-primary" onClick={talk} disabled={talking.state === 'writing' || !withData.length}>
              {talking.state === 'writing' ? 'Claude is writing…' : pay.talkingPoints ? 'Write Again with Claude' : 'Write with Claude'}
            </button>
            <p className="muted settings-help mt-12">Sends your title, level and base pay, each level&apos;s figures and the companies to Anthropic; not the postings&apos; text or links.</p>
          </>
        ) : (
          <p className="muted">{server.problem || server.message || ''}</p>
        )}
        {talking.state === 'error' && <p className="error-text mt-12">{talking.message}</p>}
        {pay.talkingPoints && (
          <div className="review-summary card mt-12">
            <p className="review-summary-text">{pay.talkingPoints.summary}</p>
            <ul className="review-look-list">{pay.talkingPoints.points.map((pt, i) => <li key={i}>{pt}</li>)}</ul>
            <p className="muted review-written">{pay.talkingPoints.caution} Written by Claude on {pay.talkingPoints.at}.</p>
          </div>
        )}
      </div>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title="Edit Posting">
        {editing && <PostingForm key={editing.id} initial={formFrom(editing)} levels={pay.levels} saveLabel="Save" cancelLabel="Cancel" onSave={(p) => { updatePosting(editing.id, p); setEditing(null); }} onCancel={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
