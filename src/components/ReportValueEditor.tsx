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
 *  - A High value shows red, Low blue, live as it is typed.
 *  - A test with no values has no buttons; a Reported test is locked.
 *
 *   ids          result ids the report covers
 *   results      the Results list (stored parameters of each result)
 *   info         { name, barcode, accession } for the patient box
 *   onlyTestId   show just this billed test
 *   skipTestIds  tests already Reported — shown locked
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
  skipTestIds?: number[];
  onSaved?: (list: { id: number; updated: any }[]) => void;
}

export default function ReportValueEditor({ ids, results, info = {}, onlyTestId = null, skipTestIds = [], onSaved }: Props) {
  const [panels, setPanels]       = useState<any[] | null>(null);   // null = loading
  const [busy, setBusy]           = useState(false);
  const [msg, setMsg]             = useState<Record<string, string>>({});
  const [calcBusy, setCalcBusy]   = useState(false);
  const [calcDirty, setCalcDirty] = useState(false);
  const latest    = useRef<Record<number, any[]>>({});   // result id -> its stored parameters, kept current after each save
  const panelsRef = useRef<any[] | null>(null);
  panelsRef.current = panels;
  const idsKey = ids.join(',');

  const load = useCallback((keepTyped: boolean) => {
    let live = true;
    fetch(`${API_BASE}/api/results/report-view?ids=${idsKey}`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null).then(d => {
        if (!live) return;
        // what is typed but not saved yet survives a reload, so saving one test
        // never wipes what is half-typed in another
        const typed: Record<string, any> = {};
        if (keepTyped) (panelsRef.current || []).forEach(pn => pn.rows.forEach((r: any) => {
          if (r.src_ix != null && r.result_id != null && String(r.value ?? '') !== String(r.orig ?? '')) typed[rowKey(r)] = r.value;
        }));
        let n = 0;
        setPanels(((d && d.panels) || [])
          .filter((pn: any) => onlyTestId == null || (pn.test_id ?? null) === onlyTestId)
          .map((pn: any) => ({
            title: pn.title, testId: pn.test_id ?? null,
            // a parameter nobody has a value for is not on the printed report either
            rows: (pn.parameters || []).filter((p: any) => p.src_ix != null || String(p.value ?? '').trim() !== '').map((p: any) => {
              const orig = p.value ?? '';
              const k = p.src_ix != null && p.result_id != null ? rowKey(p) : null;
              return { ...p, _k: `k${n++}`, orig, value: (k && k in typed) ? typed[k] : orig };
            }),
          })));
      }).catch(() => { if (live) setPanels([]); });
    return () => { live = false; };
  }, [idsKey, onlyTestId]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPanels(null); setMsg({}); setCalcDirty(false); latest.current = {}; return load(false); }, [load]);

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
          .map((r: any) => { const { _k, heading, result_id, src_ix, orig, ...rest } = r; return rest; });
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
              rows.push({ ...op, result_id: primary, _k: `c${Date.now()}_${pi}_${oi}`, orig: op.value ?? '' });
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

  const editable    = (p: any) => p.src_ix != null && p.result_id != null && !p.calculated;
  const lockedPanel = (pn: any) => pn.testId != null && skipTestIds.includes(pn.testId);
  const dirtyRows   = (pn: any) => lockedPanel(pn) ? [] : pn.rows.filter((r: any) => editable(r) && String(r.value ?? '') !== String(r.orig ?? ''));
  const totalDirty  = (panels || []).reduce((a, pn) => a + dirtyRows(pn).length, 0);
  // Save is always available: it confirms the test as checked by a person.
  const savableRows = (pn: any) => lockedPanel(pn) ? [] : pn.rows.filter(editable);
  const anySavable  = (panels || []).some(pn => savableRows(pn).length > 0);

  // one PUT per stored result, whatever number of tests the rows belong to
  const commit = async (indices: number[], label: string | number) => {
    if (!panels) return;
    const changed = indices.flatMap(pi => savableRows(panels[pi]));
    if (!changed.length) { setMsg({ [label]: 'Nothing to save here' }); return; }
    setBusy(true); setMsg({});
    try {
      const byId = new Map<number, any[]>();
      changed.forEach((r: any) => { if (!byId.has(r.result_id)) byId.set(r.result_id, []); byId.get(r.result_id)!.push(r); });
      const saved: { id: number; updated: any }[] = [];
      for (const [id, rows] of byId) {
        const params = storedParams(id).map((p: any) => ({ ...p }));
        const mark: string[] = [];
        rows.forEach((r: any) => { const sp = params[r.src_ix]; if (sp) { sp.value = r.value; mark.push(sp.param || sp.name); } });
        const note = (results.find(x => x.id === id) || {}).note || '';
        const res = await fetch(`${API_BASE}/api/results/${id}`, {
          method: 'PUT', headers: { ...authHeader(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ parameters: params, note, mark_params: mark }),
        });
        const updated = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(errText(updated.detail) || 'Save failed');
        latest.current[id] = ((updated.parsed_data?.parameters) || []).map((p: any) => ({ ...p }));
        saved.push({ id, updated });
      }
      // what was typed is now the stored value
      const done = new Set(changed.map((r: any) => r._k));
      setPanels(prev => prev && prev.map(x => ({ ...x, rows: x.rows.map((r: any) => done.has(r._k) ? { ...r, orig: r.value ?? '' } : r) })));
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
          return (
            <View key={`${pn.testId ?? 'p'}|${pi}`} style={{ marginBottom: 18 }}>
              <Text style={s.title}>{pn.title}</Text>
              <View style={s.btnRow}>
                {locked
                  ? <Text style={s.locked}>🔒 Reported</Text>
                  : savableRows(pn).length === 0 ? null
                  : <>
                      <TouchableOpacity style={s.testSave} onPress={() => commit([pi], pi)} disabled={busy}>
                        <Text style={s.testSaveText}>✓ Save</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={s.testCalc} onPress={() => calculate(pi)} disabled={calcBusy || busy}>
                        <Text style={s.testCalcText}>🧮 Calculate</Text>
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
                const changed = can && String(p.value ?? '') !== String(p.orig ?? '');
                const f = flagOf(p);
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
                        {(hi || lo) && <View style={[s.tag, { backgroundColor: hi ? '#DC2626' : '#2563EB' }]}><Text style={s.tagText}>{hi ? 'HIGH' : 'LOW'}</Text></View>}
                      </View>
                    </View>
                  </View>
                );
              })}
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
  title:     { color: '#0F172A', fontSize: 14, fontWeight: '800', textTransform: 'uppercase', textDecorationLine: 'underline' },
  btnRow:    { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 7, marginBottom: 8, flexWrap: 'wrap' },
  locked:    { color: '#B45309', fontSize: 12, fontWeight: '700' },
  testSave:  { backgroundColor: '#16A34A', borderRadius: 7, paddingHorizontal: 14, paddingVertical: 7 },
  testSaveText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  testCalc:  { borderWidth: 1, borderColor: '#F9731666', backgroundColor: '#fff', borderRadius: 7, paddingHorizontal: 12, paddingVertical: 6 },
  testCalcText: { color: '#C2410C', fontWeight: '800', fontSize: 12 },
  thRow:     { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1.5, borderBottomColor: '#0F172A' },
  th:        { color: '#0F172A', fontSize: 10, fontWeight: '800', letterSpacing: 0.2 },
  heading:   { color: '#0F172A', fontSize: 11.5, fontWeight: '800', textTransform: 'uppercase', paddingTop: 10, paddingBottom: 3 },
  row:       { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  name:      { color: '#0F172A', fontSize: 13, fontWeight: '500' },
  calcTag:   { color: '#C2410C', fontSize: 9.5, fontWeight: '700' },
  meta:      { color: '#64748B', fontSize: 11, marginTop: 1 },
  input:     { width: 104, textAlign: 'center', paddingHorizontal: 6, paddingVertical: 7, borderRadius: 6, borderWidth: 1.5, fontSize: 14, fontWeight: '800' },
  fixed:     { fontSize: 14, fontWeight: '800' },
  tag:       { marginTop: 3, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  tagText:   { color: '#fff', fontSize: 9.5, fontWeight: '800' },
});
