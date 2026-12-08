/**
 * "Edit PDF" on the phone: the report laid out the way it prints — patient box,
 * a heading per test, each row Test / Value / Unit / Reference / Method — with
 * only the VALUE editable. Same behaviour as the web Edit PDF:
 *
 *  - ✓ Save sits beside every test heading (and ✓ Save all on top). It is always
 *    available on a test that has values: pressing it confirms the test as
 *    checked by hand, whether or not a figure changed, and it then shows under
 *    "Saved by hand".
 *  - 🧮 Calculate sits beside every test and on top (all tests). It only previews
 *    VLDL / ratios / eGFR… — calculated rows are worked out by the server when
 *    the report is read, so Save only needs the figures themselves.
 *  - N / H / L chips under each value: the flag the report prints, pickable by
 *    hand when the range cannot decide it. Untouched rows keep the server's.
 *  - "Show all parameters" adds the test's declared parameters that this result
 *    has no row for — blank boxes to type into. Nothing is stored until saved,
 *    and a box left empty is dropped rather than printed as a blank line.
 *  - A Comments box per test, printed under that test on the report.
 *  - A High value shows red, Low blue, live as it is typed.
 *  - A test with no values has no buttons; a Reported test is locked.
 *
 *   ids          result ids the report covers
 *   results      the Results list (stored parameters of each result)
 *   info         { name, barcode, accession } for the patient box
 *   onlyTestId   show just this billed test
 *   onlyTestIds  show only these billed tests (null = every test on the tube)
 *   skipTestIds  tests already Reported — shown locked
 *   savedTests   Set of "accession|test_id" already saved by hand, for the badge
 *   onSaved      [{ id, updated }] — what the server stored
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { API_BASE, authHeader } from '../utils/auth';

const errText = (d: any) => Array.isArray(d) ? d.map((x: any) => x?.msg ?? String(x)).join('; ') : (d ?? '');
const num = (v: any): number | null => { const s = String(v ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const rowKey = (p: any) => `${p.result_id}:${p.src_ix}`;
const kOf = (v: any) => String(v.param || v.name || '').trim().toUpperCase();

// High / Low from the number typed, against the row's own range. A value that is
// not a number, or a row with no numeric range, keeps the flag it came with.
function flagOf(p: any): string {
  const orig = p.flag || 'N';
  if (String(p.value ?? '') === String(p.orig ?? '')) return orig;
  const v = num(p.value), lo = num(p.ref_min), hi = num(p.ref_max);
  if (v === null || (lo === null && hi === null)) return orig;
  if (hi !== null && v > hi) return 'H';
  if (lo !== null && v < lo) return 'L';
  return 'N';
}
// What the row shows: a flag picked by hand wins over the one worked out above.
const shownFlag = (p: any): string => (p.flagPick != null ? p.flagPick : flagOf(p));
const FLAGS: [string, string][] = [['N', 'Normal'], ['H', 'High'], ['L', 'Low']];

const refText = (p: any) => {
  if (p.ref_text) return String(p.ref_text);
  const has = (x: any) => x !== undefined && x !== null && String(x) !== '';
  if (has(p.ref_min) && has(p.ref_max)) return `${p.ref_min} - ${p.ref_max}`;
  if (has(p.ref_max)) return `< ${p.ref_max}`;
  if (has(p.ref_min)) return `> ${p.ref_min}`;
  return '';
};

interface Props {
  ids: number[];
  results: any[];
  info?: { name?: string; barcode?: string; accession?: string };
  onlyTestId?: number | null;
  onlyTestIds?: number[] | null;
  skipTestIds?: number[];
  savedTests?: Set<string> | null;
  onSaved?: (list: { id: number; updated: any }[]) => void;
}

export default function ReportValueEditor({ ids, results, info = {}, onlyTestId = null, onlyTestIds = null, skipTestIds = [], savedTests = null, onSaved }: Props) {
  const [panels, setPanels]       = useState<any[] | null>(null);   // null = loading
  const [busy, setBusy]           = useState(false);
  const [msg, setMsg]             = useState<Record<string, string>>({});
  const [calcBusy, setCalcBusy]   = useState(false);
  const [calcDirty, setCalcDirty] = useState(false);
  const [moreFor, setMoreFor]     = useState<Record<string, boolean>>({});
  const [moreBusy, setMoreBusy]   = useState<string | null>(null);
  const latest    = useRef<Record<number, any[]>>({});   // result id -> its stored parameters, kept current after each save
  const panelsRef = useRef<any[] | null>(null);
  panelsRef.current = panels;
  const idsKey = ids.join(',');
  const onlyKey = onlyTestIds ? onlyTestIds.join(',') : '';

  const load = useCallback((keepTyped: boolean) => {
    let live = true;
    fetch(`${API_BASE}/api/results/report-view?ids=${idsKey}`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null).then(d => {
        if (!live) return;
        // what is typed but not saved yet survives a reload, so saving one test
        // never wipes what is half-typed in another
        const typed: Record<string, any> = {};
        const typedNotes: Record<string, string> = {};
        if (keepTyped) (panelsRef.current || []).forEach(pn => {
          pn.rows.forEach((r: any) => {
            if (r.src_ix != null && r.result_id != null
                && (String(r.value ?? '') !== String(r.orig ?? '') || r.flagPick != null)) {
              typed[rowKey(r)] = { value: r.value, flagPick: r.flagPick ?? null };
            }
          });
          if (String(pn.noteText ?? '') !== String(pn.noteOrig ?? '')) typedNotes[pn._pk] = pn.noteText;
        });
        let n = 0;
        setPanels(((d && d.panels) || [])
          .filter((pn: any) => onlyTestId == null || (pn.test_id ?? null) === onlyTestId)
          .filter((pn: any) => !onlyTestIds || onlyTestIds.includes(pn.test_id ?? null))
          .map((pn: any, pix: number) => {
            const _pk = `${pn.test_id ?? 'p'}|${pix}`;
            const srvNote = pn.note || '';
            return {
              _pk, title: pn.title, testId: pn.test_id ?? null, accession: pn.accession || '',
              // where this test's note is stored, so it is saved back to the
              // very result it was read from — a tube can hold several results
              noteId: pn.note_result_id != null ? pn.note_result_id : ((pn.result_ids || [])[0] ?? null),
              noteOrig: srvNote,
              noteText: (_pk in typedNotes) ? typedNotes[_pk] : srvNote,
              // a parameter nobody has a value for is not on the printed report either
              rows: (pn.parameters || []).filter((p: any) => p.src_ix != null || String(p.value ?? '').trim() !== '').map((p: any) => {
                const orig = p.value ?? '';
                const k = p.src_ix != null && p.result_id != null ? rowKey(p) : null;
                const kept = (k && k in typed) ? typed[k] : null;
                return { ...p, _k: `k${n++}`, orig,
                  value: kept ? kept.value : orig,
                  flagPick: kept ? kept.flagPick : null };
              }),
            };
          }));
      }).catch(() => { if (live) setPanels([]); });
    return () => { live = false; };
  }, [idsKey, onlyTestId, onlyKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPanels(null); setMsg({}); setCalcDirty(false); setMoreFor({}); latest.current = {}; return load(false); }, [load]);

  const storedParams = (id: number) => {
    if (!latest.current[id]) {
      const r = results.find(x => x.id === id);
      latest.current[id] = ((r?.parsed_data?.parameters) || []).map((p: any) => ({ ...p }));
    }
    return latest.current[id];
  };

  const setVal = (pi: number, ri: number, val: string) => {
    setCalcDirty(true);
    setPanels(prev => prev && prev.map((x, xi) => xi !== pi ? x : { ...x, rows: x.rows.map((r: any, i: number) => i !== ri ? r : { ...r, value: val }) }));
  };

  const setFlag = (pi: number, ri: number, val: string) => {
    setPanels(prev => prev && prev.map((x, xi) => xi !== pi ? x
      : { ...x, rows: x.rows.map((r: any, i: number) => i !== ri ? r : { ...r, flagPick: val }) }));
  };

  const setNote = (pi: number, val: string) =>
    setPanels(prev => prev && prev.map((x, xi) => xi !== pi ? x : { ...x, noteText: val }));

  // The parameters this test declares that the result has no row for. The
  // server works them out and stores nothing, so this only fills the form; a
  // row still has to be typed into and saved to become part of the result.
  const toggleMore = async (pi: number) => {
    const pn = panelsRef.current?.[pi];
    if (!pn) return;
    const key = pn._pk;
    if (moreFor[key]) {                     // hide: drop the untouched blanks
      setMoreFor(prev => { const n = { ...prev }; delete n[key]; return n; });
      setPanels(prev => prev && prev.map((x, xi) => xi !== pi ? x
        : { ...x, rows: x.rows.filter((r: any) => !(r.added && String(r.value ?? '').trim() === '')) }));
      return;
    }
    const rid = (pn.rows.find((r: any) => r.result_id != null) || {}).result_id ?? pn.noteId;
    if (rid == null) { setMsg({ [pi]: 'Nothing to add here' }); return; }
    setMoreBusy(key);
    try {
      const body = { parameters: pn.rows.filter((r: any) => !r.added)
        .map((r: any) => ({ param: r.param || r.name || '', name: r.name || r.param || '',
                            value: String(r.value ?? ''), unit: r.unit || '' })) };
      const q = pn.testId != null ? `?test_id=${pn.testId}` : '';
      const res = await fetch(`${API_BASE}/api/results/${rid}/missing-parameters${q}`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(errText(d.detail) || 'Could not load the rest');
      const have = new Set(pn.rows.map((r: any) => String(r.param || r.name || '').trim().toUpperCase()));
      let n = 0;
      const fresh = ((d && d.parameters) || [])
        .filter((p: any) => !have.has(String(p.param || p.name || '').trim().toUpperCase()))
        .map((p: any) => ({ ...p, _k: `x${key}-${n++}`, added: true, result_id: rid, src_ix: null,
                            orig: '', value: p.value ?? '', flagPick: null }));
      if (!fresh.length) setMsg({ [pi]: 'Every declared parameter is already here' });
      setMoreFor(prev => ({ ...prev, [key]: true }));
      setPanels(prev => prev && prev.map((x, xi) => xi !== pi ? x : { ...x, rows: [...x.rows, ...fresh] }));
    } catch (e: any) { setMsg({ [pi]: String(e?.message || 'Could not load the rest') }); }
    setMoreBusy(null);
  };

  // Recompute the dependent rows from the values as typed. Nothing is saved.
  // `only` limits it to one test.
  const calculate = async (only?: number) => {
    if (!panelsRef.current) return;
    setCalcBusy(true); setMsg({});
    try {
      for (let pi = 0; pi < panelsRef.current.length; pi++) {
        if (typeof only === 'number' && pi !== only) continue;
        const pn = panelsRef.current[pi];
        const primary = (pn.rows.find((r: any) => r.result_id != null) || {}).result_id;
        if (primary == null) continue;
        const rowsIn = pn.rows.filter((r: any) => !String(r.name || r.param || '').startsWith('_'))
          .map((r: any) => { const { _k, heading, result_id, src_ix, orig, added, flagPick, ...rest } = r; return rest; });
        const res = await fetch(`${API_BASE}/api/results/${primary}/calculate`, {
          method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ parameters: rowsIn }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(errText(data.detail) || 'Calculate failed');
        const out: any[] = data.parameters || [];
        setPanels(prev => prev && prev.map((x, xi) => {
          if (xi !== pi) return x;
          const rows = [...x.rows];
          out.forEach((op, oi) => {
            const ix = rows.findIndex(r => kOf(r) === kOf(op));
            if (ix >= 0) {
              if (rows[ix].calculated || rows[ix].src_ix == null)
                rows[ix] = { ...rows[ix], value: op.value, orig: op.value ?? '', flag: op.flag ?? rows[ix].flag };
            } else if (op.calculated && String(op.value ?? '').trim() !== '') {
              rows.push({ ...op, result_id: primary, _k: `c${Date.now()}_${pi}_${oi}`, orig: op.value ?? '', flagPick: null });
            }
          });
          return { ...x, rows };
        }));
      }
      if (typeof only !== 'number') setCalcDirty(false);
      setMsg(typeof only === 'number' ? { [only]: '✓ Calculated' } : { all: '✓ Calculated' });
    } catch (e: any) { setMsg({ all: String(e?.message || 'Calculate failed') }); }
    setCalcBusy(false);
  };

  // A row the analyser sent has a src_ix into the stored list. A blank declared
  // row asked for by "Show all parameters" has none yet — it becomes a stored
  // parameter the moment it is saved with something in it.
  const editable    = (p: any) => (p.src_ix != null || p.added) && p.result_id != null && !p.calculated;
  const lockedPanel = (pn: any) => pn.testId != null && skipTestIds.includes(pn.testId);
  const dirtyRows   = (pn: any) => lockedPanel(pn) ? [] : pn.rows.filter((r: any) => editable(r)
    && (String(r.value ?? '') !== String(r.orig ?? '')
        || (r.flagPick != null && r.flagPick !== (r.flag || 'N'))));
  const totalDirty  = (panels || []).reduce((a, pn) => a + dirtyRows(pn).length, 0);
  // Save is always available: it confirms the test as checked by a person.
  const savableRows = (pn: any) => lockedPanel(pn) ? [] : pn.rows.filter(editable);
  // A note on its own is worth saving too: a test whose every value came
  // straight from the analyser still gets a comment this way.
  const noteDirty   = (pn: any) => !lockedPanel(pn) && pn.noteId != null
    && String(pn.noteText ?? '') !== String(pn.noteOrig ?? '');
  const anySavable  = (panels || []).some(pn => savableRows(pn).length > 0 || noteDirty(pn));

  // one PUT per stored result, whatever number of tests the rows belong to
  const commit = async (indices: number[], label: string | number) => {
    if (!panels) return;
    const changed = indices.flatMap(pi => savableRows(panels[pi]));
    const noted = indices.map(pi => panels[pi]).filter(noteDirty);
    if (!changed.length && !noted.length) { setMsg({ [label]: 'Nothing to save here' }); return; }
    setBusy(true); setMsg({});
    try {
      const byId = new Map<number, { rows: any[]; testNotes: Record<string, string>; note?: string }>();
      const job = (id: number) => { if (!byId.has(id)) byId.set(id, { rows: [], testNotes: {}, note: undefined }); return byId.get(id)!; };
      changed.forEach((r: any) => job(r.result_id).rows.push(r));
      // A panel with a test of its own keeps its note under that test id; one
      // with no test (a tube whose rows cannot be split) has only the result's
      // own note to write to, which is the single comment it always had.
      noted.forEach((pn: any) => {
        const j = job(pn.noteId);
        if (pn.testId != null) j.testNotes[String(pn.testId)] = pn.noteText ?? '';
        else j.note = pn.noteText ?? '';
      });
      const saved: { id: number; updated: any }[] = [];
      for (const [id, jb] of byId) {
        const body: any = { mark_params: [],
          note: jb.note !== undefined ? jb.note : ((results.find(x => x.id === id) || {}).note || '') };
        if (jb.rows.length) {
          // Only a save that actually carries values rewrites them. Leaving
          // `parameters` out of a note-only save is what stops it handing the
          // server an empty list for a result this screen never loaded.
          const params = storedParams(id).map((p: any) => ({ ...p }));
          jb.rows.forEach((r: any) => {
            if (r.src_ix == null) {
              // A declared parameter typed into for the first time. An empty
              // one is left out: asking to see a box is not the same as
              // answering it, and a blank row would print as a blank line.
              if (String(r.value ?? '').trim() === '') return;
              params.push({ param: r.param || r.name || '', name: r.name || r.param || '',
                            value: r.value, unit: r.unit || '',
                            ref_min: r.ref_min ?? '', ref_max: r.ref_max ?? '',
                            flag: r.flagPick || 'N' });
              body.mark_params.push(r.param || r.name || '');
              return;
            }
            const sp = params[r.src_ix];
            if (!sp) return;
            sp.value = r.value;
            // Only a flag someone picked is written. Leaving the rest alone is
            // what stops an untouched row being recorded as set by hand.
            if (r.flagPick != null) sp.flag = r.flagPick;
            body.mark_params.push(sp.param || sp.name);
          });
          body.parameters = params;
        }
        if (Object.keys(jb.testNotes).length) body.test_notes = jb.testNotes;
        const res = await fetch(`${API_BASE}/api/results/${id}`, {
          method: 'PUT', headers: { ...authHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const updated = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(errText(updated.detail) || 'Save failed');
        latest.current[id] = ((updated.parsed_data?.parameters) || []).map((p: any) => ({ ...p }));
        saved.push({ id, updated });
      }
      // what was typed is now the stored value
      const done = new Set(changed.map((r: any) => r._k));
      const doneNotes = new Set(noted.map((pn: any) => pn._pk));
      setPanels(prev => prev && prev.map(x => ({ ...x,
        noteOrig: doneNotes.has(x._pk) ? (x.noteText ?? '') : x.noteOrig,
        rows: x.rows.map((r: any) => done.has(r._k)
          ? { ...r, orig: r.value ?? '', flag: r.flagPick != null ? r.flagPick : r.flag, flagPick: null }
          : r) })));
      setMsg({ [label]: '✓ Saved' });
      onSaved && onSaved(saved);
      setCalcDirty(false);
      load(true);     // calculated rows and flags are the server's, so read them back
    } catch (e: any) { setMsg({ [label]: String(e?.message || 'Save failed') }); }
    setBusy(false);
  };

  const note = (key: string | number) => msg[key]
    ? <Text style={[s.note, { color: msg[key].startsWith('✓') ? '#16A34A' : '#DC2626' }]}>{msg[key]}</Text>
    : null;

  if (panels === null) return <ActivityIndicator color="#17B9A1" style={{ marginVertical: 24 }} />;
  if (!panels.length) return <Text style={s.empty}>Nothing to edit here.</Text>;

  return (
    <View style={{ flex: 1 }}>
      {/* every save and calculate is up here */}
      <View style={s.bar}>
        <View style={{ flex: 1 }}>
          {note('all')}
          {calcDirty
            ? <Text style={s.hint}>Values changed — tap Calculate</Text>
            : <Text style={s.count}>{totalDirty ? `${totalDirty} unsaved change${totalDirty === 1 ? '' : 's'}` : 'No changes'}</Text>}
        </View>
        <TouchableOpacity style={[s.calcBtn, calcDirty && s.calcOn]} onPress={() => calculate()} disabled={calcBusy || busy}>
          {calcBusy ? <ActivityIndicator size="small" color={calcDirty ? '#fff' : '#C2410C'} />
            : <Text style={[s.calcText, calcDirty && { color: '#fff' }]}>🧮 Calculate</Text>}
        </TouchableOpacity>
        {anySavable && (
          <TouchableOpacity style={s.saveBtn} onPress={() => commit(panels.map((_, i) => i), 'all')} disabled={busy}>
            {busy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={s.saveText}>✓ Save all</Text>}
          </TouchableOpacity>
        )}
      </View>

      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {/* patient box, as on the printed report */}
        <View style={s.pBox}>
          <View style={[s.pCell, { flex: 1.4 }]}><Text style={s.pLbl}>PATIENT NAME</Text><Text style={s.pVal}>{info.name || '—'}</Text></View>
          <View style={s.pCell}><Text style={s.pLbl}>BARCODE NO</Text><Text style={s.pVal}>{info.barcode || '—'}</Text></View>
          <View style={[s.pCell, { borderRightWidth: 0 }]}><Text style={s.pLbl}>SAMPLE ID</Text><Text style={s.pVal}>{info.accession || '—'}</Text></View>
        </View>

        {panels.map((pn, pi) => {
          const locked = lockedPanel(pn);
          const isSaved = savedTests ? savedTests.has(`${pn.accession}|${pn.testId ?? ''}`) : null;
          return (
            <View key={pn._pk} style={{ marginBottom: 18 }}>
              <View style={s.titleRow}>
                <Text style={[s.title, { flex: 1 }]}>{pn.title}</Text>
                {isSaved !== null && (
                  <Text style={isSaved ? s.badgeSaved : s.badgeUnsaved}>{isSaved ? '✎ SAVED' : 'Not saved'}</Text>
                )}
              </View>
              <View style={s.btnRow}>
                {locked
                  ? <Text style={s.locked}>🔒 Reported</Text>
                  : <>
                      {savableRows(pn).length > 0 || noteDirty(pn) ? (
                        <TouchableOpacity style={s.testSave} onPress={() => commit([pi], pi)} disabled={busy}>
                          <Text style={s.testSaveText}>✓ Save</Text>
                        </TouchableOpacity>
                      ) : null}
                      {savableRows(pn).length > 0 ? (
                        <TouchableOpacity style={s.testCalc} onPress={() => calculate(pi)} disabled={calcBusy || busy}>
                          <Text style={s.testCalcText}>🧮 Calculate</Text>
                        </TouchableOpacity>
                      ) : null}
                      <TouchableOpacity style={s.moreBtn} onPress={() => toggleMore(pi)} disabled={moreBusy === pn._pk || busy}>
                        {moreBusy === pn._pk
                          ? <ActivityIndicator size="small" color="#4338CA" />
                          : <Text style={s.moreText}>{moreFor[pn._pk] ? 'Hide all parameters' : 'Show all parameters'}</Text>}
                      </TouchableOpacity>
                      {note(pi)}
                    </>}
              </View>

              <View style={s.thRow}>
                <Text style={[s.th, { flex: 1 }]}>TEST DESCRIPTION</Text>
                <Text style={[s.th, { width: 112, textAlign: 'center' }]}>VALUE(S)</Text>
              </View>

              {pn.rows.map((p: any, ri: number) => {
                const can = !locked && editable(p);
                const changed = can && (String(p.value ?? '') !== String(p.orig ?? '') || p.flagPick != null);
                const f = shownFlag(p);
                const hi = f === 'H', lo = f === 'L';
                const fg = hi ? '#DC2626' : lo ? '#2563EB' : '#0F172A';
                const bg = hi ? '#FEF2F2' : lo ? '#EFF6FF' : '#FFFFFF';
                const bd = hi ? '#FCA5A5' : lo ? '#93C5FD' : (changed ? '#16A34A' : '#CBD5E1');
                const ref = refText(p);
                return (
                  <View key={p._k}>
                    {p.heading ? <Text style={s.heading}>{p.heading}</Text> : null}
                    <View style={[s.row, (hi || lo) && { backgroundColor: bg }]}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={[s.name, (hi || lo) && { fontWeight: '800' }]}>{p.name || p.param}
                          {p.calculated ? <Text style={s.calcTag}>  calculated</Text> : null}
                          {p.added ? <Text style={s.addTag}>  not on the report yet</Text> : null}
                        </Text>
                        {!!(ref || p.unit) && <Text style={s.meta}>{ref ? `Ref: ${ref}` : ''}{ref && p.unit ? '  ·  ' : ''}{p.unit || ''}</Text>}
                        {!!p.method && <Text style={s.meta}>{p.method}</Text>}
                      </View>
                      <View style={{ width: 112, alignItems: 'center' }}>
                        {can
                          ? <TextInput value={String(p.value ?? '')} onChangeText={v => setVal(pi, ri, v)}
                              multiline={!!p.multiline}
                              keyboardType={!p.multiline && num(p.orig) !== null ? 'decimal-pad' : 'default'}
                              style={[s.input, p.multiline && { minHeight: 56, textAlignVertical: 'top' }, { borderColor: bd, backgroundColor: bg, color: fg }]} />
                          : <Text style={[s.fixed, { color: fg }]}>{String(p.value ?? '—')}</Text>}
                        {can ? (
                          // the flag the report prints — picked by hand when the
                          // range cannot decide it
                          <View style={s.flagRow}>
                            {FLAGS.map(([v, t]) => {
                              const on = f === v;
                              return (
                                <TouchableOpacity key={v} onPress={() => setFlag(pi, ri, v)}
                                  style={[s.flagChip, on && (v === 'H' ? s.flagOnH : v === 'L' ? s.flagOnL : s.flagOnN)]}>
                                  <Text style={[s.flagChipText, on && { color: '#fff' }]}>{v}</Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        ) : (hi || lo) ? (
                          <View style={[s.tag, { backgroundColor: hi ? '#DC2626' : '#2563EB' }]}><Text style={s.tagText}>{hi ? 'HIGH' : 'LOW'}</Text></View>
                        ) : null}
                      </View>
                    </View>
                  </View>
                );
              })}

              {/* this test's comment, printed under it on the report */}
              <Text style={s.noteLbl}>COMMENTS</Text>
              {(locked || pn.noteId == null)
                ? <Text style={s.noteRead}>{pn.noteText || '—'}</Text>
                : <TextInput value={pn.noteText ?? ''} onChangeText={v => setNote(pi, v)}
                    multiline placeholder="A note printed under this test on the report" placeholderTextColor="#94A3B8"
                    style={[s.noteInput, noteDirty(pn) && { borderColor: '#16A34A' }]} />}
            </View>
          );
        })}
        <View style={{ height: 24 }} />
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  empty:     { color: '#94A3B8', fontSize: 13, textAlign: 'center', paddingVertical: 24 },
  bar:       { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9', marginBottom: 8 },
  note:      { fontSize: 11.5, fontWeight: '700' },
  hint:      { color: '#C2410C', fontSize: 11, fontWeight: '700' },
  count:     { color: '#94A3B8', fontSize: 11.5, fontWeight: '700' },
  calcBtn:   { borderWidth: 1, borderColor: '#F9731666', backgroundColor: '#fff', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  calcOn:    { backgroundColor: '#F97316', borderColor: '#F97316' },
  calcText:  { color: '#C2410C', fontWeight: '700', fontSize: 12 },
  saveBtn:   { backgroundColor: '#10B981', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 9 },
  saveText:  { color: '#fff', fontWeight: '800', fontSize: 12.5 },
  pBox:      { flexDirection: 'row', borderWidth: 1, borderColor: '#D9DEE8', marginBottom: 14 },
  pCell:     { flex: 1, padding: 8, borderRightWidth: 1, borderRightColor: '#D9DEE8' },
  pLbl:      { color: '#8892A4', fontSize: 8.5, fontWeight: '700', letterSpacing: 0.4 },
  pVal:      { color: '#0F172A', fontSize: 12.5, fontWeight: '800', marginTop: 2 },
  titleRow:  { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title:     { color: '#0F172A', fontSize: 14, fontWeight: '800', textTransform: 'uppercase', textDecorationLine: 'underline' },
  badgeSaved:   { color: '#166534', backgroundColor: '#DCFCE7', borderWidth: 1, borderColor: '#86EFAC', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2, fontSize: 9.5, fontWeight: '800' },
  badgeUnsaved: { color: '#92400E', backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FCD34D', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2, fontSize: 9.5, fontWeight: '800' },
  btnRow:    { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 7, marginBottom: 8, flexWrap: 'wrap' },
  locked:    { color: '#B45309', fontSize: 12, fontWeight: '700' },
  testSave:  { backgroundColor: '#16A34A', borderRadius: 7, paddingHorizontal: 14, paddingVertical: 7 },
  testSaveText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  testCalc:  { borderWidth: 1, borderColor: '#F9731666', backgroundColor: '#fff', borderRadius: 7, paddingHorizontal: 12, paddingVertical: 6 },
  testCalcText: { color: '#C2410C', fontWeight: '800', fontSize: 12 },
  moreBtn:   { borderWidth: 1, borderColor: '#C7D2FE', backgroundColor: '#EEF2FF', borderRadius: 7, paddingHorizontal: 12, paddingVertical: 6 },
  moreText:  { color: '#4338CA', fontWeight: '800', fontSize: 12 },
  thRow:     { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1.5, borderBottomColor: '#0F172A' },
  th:        { color: '#0F172A', fontSize: 10, fontWeight: '800', letterSpacing: 0.2 },
  heading:   { color: '#0F172A', fontSize: 11.5, fontWeight: '800', textTransform: 'uppercase', paddingTop: 10, paddingBottom: 3 },
  row:       { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  name:      { color: '#0F172A', fontSize: 13, fontWeight: '500' },
  calcTag:   { color: '#C2410C', fontSize: 9.5, fontWeight: '700' },
  addTag:    { color: '#4338CA', fontSize: 9.5, fontWeight: '700' },
  meta:      { color: '#64748B', fontSize: 11, marginTop: 1 },
  input:     { width: 104, textAlign: 'center', paddingHorizontal: 6, paddingVertical: 7, borderRadius: 6, borderWidth: 1.5, fontSize: 14, fontWeight: '800' },
  fixed:     { fontSize: 14, fontWeight: '800' },
  flagRow:   { flexDirection: 'row', gap: 4, marginTop: 4 },
  flagChip:  { borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#fff', borderRadius: 5, paddingHorizontal: 8, paddingVertical: 2 },
  flagChipText: { color: '#64748B', fontSize: 10, fontWeight: '800' },
  flagOnN:   { backgroundColor: '#64748B', borderColor: '#64748B' },
  flagOnH:   { backgroundColor: '#DC2626', borderColor: '#DC2626' },
  flagOnL:   { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  tag:       { marginTop: 3, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  tagText:   { color: '#fff', fontSize: 9.5, fontWeight: '800' },
  noteLbl:   { color: '#8892A4', fontSize: 9, fontWeight: '800', letterSpacing: 0.5, marginTop: 12, marginBottom: 4 },
  noteRead:  { color: '#475569', fontSize: 12.5 },
  noteInput: { borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#fff', color: '#0F172A', fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8, minHeight: 56, textAlignVertical: 'top' },
});
