import { authHeader, API_BASE } from '../../../src/utils/auth';
import React, { useState, useRef, useEffect } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator, Alert, FlatList, Platform, Modal } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';

const pad2 = (n: number) => String(n).padStart(2, '0');
const toYMD = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
import { router, useFocusEffect } from 'expo-router';
import { scanBridge } from '../../scanBridge';
import DepartmentFilter, { useDepartments, todayStr } from '../../components/DepartmentFilter';
import TestFilter, { useTestOptions, splitTestFilter } from '../../components/TestFilter';

const STATUS_FLOW = [
  { key: 'collected',  label: '🧪 Collected',  color: '#3B82F6' },
  { key: 'received',   label: '📥 Received',   color: '#06B6D4' },
  { key: 'tested',     label: '🔬 Tested',     color: '#F97316' },
  { key: 'validated',  label: '✅ Validated',  color: '#A855F7' },
  { key: 'reported',   label: '📄 Reported',   color: '#10B981' },
];

const STATUS_COLOR: Record<string, string> = { pending: '#F59E0B', collected: '#3B82F6', received: '#06B6D4', tested: '#F97316', validated: '#A855F7', reported: '#10B981', sample_rejected: '#EF4444', outsource: '#8B5CF6' };
const STATUS_LABEL: Record<string, string> = { outsource: 'OUTSOURCED', sample_rejected: 'REJECTED' };
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s;

type Mode = 'search' | 'scan';
interface ScanLogItem { id: string; code: string; outcome: 'advanced' | 'skipped' | 'not_found'; detail: string; }

export default function ChangeStatus() {
  const [mode, setMode] = useState<Mode>('search');

  // ── Search mode state
  const [barcode, setBarcode]     = useState('');
  const [accession, setAccession] = useState('');
  const [fromDate, setFromDate]   = useState(todayStr());   // opens on today's samples
  const [toDate, setToDate]       = useState(todayStr());
  const [showFromPicker, setShowFromPicker] = useState(false);
  const [showToPicker, setShowToPicker]     = useState(false);
  const [orgPick, setOrgPick]     = useState('');
  const [deptPick, setDeptPick]   = useState('');
  const [orgs, setOrgs]           = useState<{ id: number; name: string; code?: string }[]>([]);
  const [branches, setBranches]   = useState<{ id: number; name: string }[]>([]);
  // A lab can have dozens of referring organizations, so the chip row became
  // unusable — this is a searchable picker instead, like the web page.
  const [orgOpen, setOrgOpen]     = useState(false);
  const [orgQuery, setOrgQuery]   = useState('');
  const depts                     = useDepartments();
  const [testPick, setTestPick]   = useState('');           // 't:ID' (test) or 'p:ID' (group)
  const testOptions               = useTestOptions();
  const [results, setResults]     = useState<any[]>([]);
  const [selected, setSelected]   = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [advancing, setAdvancing] = useState(false);

  // ── Scan mode state
  const [scanCode, setScanCode]     = useState('');
  const [scanBusy, setScanBusy]     = useState(false);
  const [scanLog, setScanLog]       = useState<ScanLogItem[]>([]);
  const scanInputRef = useRef<TextInput>(null);

  // ── Camera scanner — lives in its own full-screen route (src/app/scan-camera.tsx)
  // rather than an in-screen Modal/overlay, so it truly covers the whole device
  // screen (including the drawer header) and avoids the Android CameraView-in-Modal
  // black-screen issue. Scanned codes come back via scanBridge.
  const cameraLockRef = useRef(false); // prevents double-firing on the same frame burst

  // Receive the scanned code whenever this screen is focused (i.e. right after
  // the camera route calls router.back()).
  useFocusEffect(
    React.useCallback(() => {
      const unsubscribe = scanBridge.subscribe((code) => {
        cameraLockRef.current = false;
        handleScan(code);
      });
      return unsubscribe;
    }, []) // eslint-disable-line
  );

  const searchSamples = async () => {
    setSearching(true); setResults([]); setSelected([]);
    try {
      const params = new URLSearchParams();
      if (fromDate.trim())   params.set('date_from', fromDate.trim());
      if (toDate.trim())     params.set('date_to', toDate.trim());
      if (orgPick)           params.set('organization_id', orgPick);
      if (deptPick)          params.set('department_id', deptPick);
      Object.entries(splitTestFilter(testPick)).forEach(([k, v]) => params.set(k, v));
      if (barcode.trim())    params.set('barcode', barcode.trim());
      if (accession.trim())  params.set('accession_number', accession.trim());
      const res  = await fetch(`${API_BASE}/api/sample-status/search?${params.toString()}`, { headers: authHeader() });
      const data = await res.json();
      setResults(Array.isArray(data) ? data : []);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSearching(false); }
  };

  // opens on today's samples, like Results / Bills
  useEffect(() => {
    searchSamples();
    fetch(`${API_BASE}/api/b2b/organizations`, { headers: authHeader() })
      .then(r => (r.ok ? r.json() : [])).catch(() => [])
      .then((d: any) => setOrgs(Array.isArray(d) ? d : []));
    // only to turn the ids each row carries into names
    fetch(`${API_BASE}/api/admin/branches`, { headers: authHeader() })
      .then(r => (r.ok ? r.json() : [])).catch(() => [])
      .then((d: any) => setBranches(Array.isArray(d) ? d : []));
  }, []); // eslint-disable-line

  // The search returns franchise_id / branch_id, not their names.
  const nameOf = (list: any[], id: any) => {
    if (id === null || id === undefined || id === '') return '';
    const hit = (list || []).find(x => String(x.id) === String(id));
    return hit ? (hit.name || '') : '';
  };

  const orgLabel = (o: any) =>
    (o.code && !String(o.name || '').toUpperCase().startsWith(String(o.code).trim().toUpperCase()))
      ? `${o.code} - ${o.name}` : (o.name || String(o.id));
  const orgOptions = orgs.map(o => ({ value: String(o.id), label: orgLabel(o) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const orgShown = orgQuery.trim()
    ? orgOptions.filter(o => o.label.toLowerCase().includes(orgQuery.trim().toLowerCase()))
    : orgOptions;
  const orgPicked = orgOptions.find(o => o.value === String(orgPick));

  const toggleSelect = (id: number) =>
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  // Moving a test BACK to Collected or Received counts as a re-run: the server
  // clears the values entered for it, so they drop off the report. Name the tests
  // that would lose values and confirm first. Moving forward asks nothing.
  const STAGE_RANK: Record<string, number> = { collected: 0, received: 1, tested: 2, validated: 3, reported: 4 };
  const askBackward = (status: string) => {
    if (status !== 'collected' && status !== 'received') return false;
    const back = results.filter(r => selected.includes(r.id)
      && (STAGE_RANK[r.status] ?? -1) > (STAGE_RANK[status] ?? 99));
    if (back.length === 0) return false;
    const names = back.slice(0, 6).map(r =>
      `\u2022 ${r.accession_number || '\u2014'} ${r.test_name || ''} (${r.status}${r.has_result ? ', has values' : ''})`).join('\n')
      + (back.length > 6 ? `\n\u2026 and ${back.length - 6} more` : '');
    Alert.alert(
      `Move back to ${status}?`,
      `${back.length} selected test(s) are already further along. Moving back to ${status} counts as a re-run \u2014 `
      + `the values entered for them are cleared and they come off the report. `
      + `Raw analyser data is kept and the cleared values go to the audit trail, but they cannot be put back from here.\n\n${names}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Yes, clear and move back', style: 'destructive', onPress: () => advance(status, true) },
      ]);
    return true;
  };

  const advance = async (status: string, confirmed = false) => {
    if (selected.length === 0) { Alert.alert('Select at least one sample'); return; }
    if (!confirmed && askBackward(status)) return;
    setAdvancing(true);
    try {
      const res  = await fetch(`${API_BASE}/api/sample-status/advance`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_ids: selected, status }),
      });
      const data = await res.json();
      if (!res.ok || !data.updated) {
        Alert.alert('Nothing updated', `${data.detail ?? 'No matching samples were changed. Please check and try again.'}`);
        return;
      }
      Alert.alert('✅ Done', `${data.updated} sample(s) → ${status}`);
      setResults(prev => prev.map(r => selected.includes(r.id) ? { ...r, status } : r));
      setSelected([]);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setAdvancing(false); }
  };

  const reject = () => Alert.alert('Reject Samples', `Reject ${selected.length} sample(s)?`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Reject', style: 'destructive', onPress: () => advance('sample_rejected') },
  ]);

  // ── Scan Mode: every scan moves that whole tube straight to Received —
  // but ONLY the tests currently Collected. Anything further along
  // (tested, validated, reported, ...) is left untouched.
  const handleScan = async (rawCode?: string) => {
    const code = (rawCode ?? scanCode).trim();
    if (!code) return;
    setScanBusy(true);
    try {
      // One accession number belongs to one TUBE, and a tube can carry several tests
      // (HDL + LDL + Total Cholesterol all on one Serum tube), so a single scan has to
      // receive every test drawn into it. /scan does exactly that server-side in one
      // call: it matches the accession label first, falls back to the patient barcode
      // for scanner-gun / manual entry, and moves only the 'collected' ones — anything
      // further along comes back under 'skipped', untouched. (Searching and advancing
      // by hand from here would only ever catch the first test on the tube.)
      const res = await fetch(`${API_BASE}/api/sample-status/scan`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      const updated: any[] = Array.isArray(data?.updated) ? data.updated : [];
      const skipped: any[] = Array.isArray(data?.skipped) ? data.skipped : [];

      if (!res.ok) {
        setScanLog(prev => [{ id: `${Date.now()}`, code, outcome: 'not_found', detail: data?.detail ?? 'Not found' }, ...prev].slice(0, 30));
      } else if (updated.length > 0) {
        const who   = updated[0].patient_name ?? '';
        const names = updated.map(u => u.test_name).filter(Boolean).join(', ');
        const tail  = skipped.length > 0 ? ` · ${skipped.length} already further along` : '';
        setScanLog(prev => [{ id: `${Date.now()}`, code, outcome: 'advanced',
          detail: `${who} · ${updated.length} test(s) → Received: ${names}${tail}` }, ...prev].slice(0, 30));
      } else if (skipped.length > 0) {
        const states = Array.from(new Set(skipped.map(s => s.status).filter(Boolean))).join(', ');
        setScanLog(prev => [{ id: `${Date.now()}`, code, outcome: 'skipped',
          detail: `All ${skipped.length} test(s) already ${states} — no change` }, ...prev].slice(0, 30));
      } else {
        setScanLog(prev => [{ id: `${Date.now()}`, code, outcome: 'not_found', detail: 'Nothing was updated' }, ...prev].slice(0, 30));
      }
    } catch (e: any) {
      setScanLog(prev => [{ id: `${Date.now()}`, code, outcome: 'not_found', detail: e.message ?? 'Error' }, ...prev].slice(0, 30));
    } finally {
      setScanCode('');
      setScanBusy(false);
      scanInputRef.current?.focus();
    }
  };

  const openCameraScanner = () => {
    cameraLockRef.current = false;
    scanBridge.clear(); // drop any stale code from a previous abandoned scan
    router.push('/scan-camera');
  };

  return (
    <View style={styles.container}>
      {/* Mode tabs */}
      <View style={styles.tabRow}>
        <TouchableOpacity style={[styles.tab, mode === 'search' && styles.tabActive]} onPress={() => setMode('search')}>
          <Text style={[styles.tabText, mode === 'search' && styles.tabTextActive]}>🔍  Search</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.tab, mode === 'scan' && styles.tabActive]} onPress={() => { setMode('scan'); setTimeout(() => scanInputRef.current?.focus(), 100); }}>
          <Text style={[styles.tabText, mode === 'scan' && styles.tabTextActive]}>📷  Scan Mode</Text>
        </TouchableOpacity>
      </View>

      {mode === 'search' ? (
        <>
          {/* Search fields */}
          <View style={styles.searchFieldsCard}>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>From</Text>
                <TouchableOpacity style={styles.fieldInput} onPress={() => setShowFromPicker(true)}>
                  <Text style={{ color: fromDate ? '#0F172A' : '#94A3B8', fontSize: 13 }}>📅  {fromDate || 'Any'}</Text>
                </TouchableOpacity>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>To</Text>
                <TouchableOpacity style={styles.fieldInput} onPress={() => setShowToPicker(true)}>
                  <Text style={{ color: toDate ? '#0F172A' : '#94A3B8', fontSize: 13 }}>📅  {toDate || 'Any'}</Text>
                </TouchableOpacity>
              </View>
            </View>
            {orgs.length > 0 && (
              <View style={{ marginBottom: 12 }}>
                <Text style={styles.fieldLabel}>Organization</Text>
                <TouchableOpacity style={styles.fieldInput} onPress={() => { setOrgQuery(''); setOrgOpen(true); }}>
                  <Text style={{ color: orgPicked ? '#0F172A' : '#94A3B8', fontSize: 13 }} numberOfLines={1}>
                    {orgPicked ? orgPicked.label : 'All organizations'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={{ marginBottom: 12 }}>
              <DepartmentFilter value={deptPick} onChange={setDeptPick} depts={depts} />
            </View>
            <View style={{ marginBottom: 12 }}>
              <TestFilter value={testPick} onChange={setTestPick} options={testOptions} />
            </View>

            <Text style={styles.fieldLabel}>Barcode</Text>
            <TextInput style={styles.fieldInput} value={barcode} onChangeText={setBarcode}
              placeholder="e.g. HC58922" placeholderTextColor="#94A3B8"
              onSubmitEditing={searchSamples} returnKeyType="search" />

            <Text style={[styles.fieldLabel, { marginTop: 12 }]}>Accession No.</Text>
            <TextInput style={styles.fieldInput} value={accession} onChangeText={setAccession}
              placeholder="e.g. HC58922A" placeholderTextColor="#94A3B8"
              onSubmitEditing={searchSamples} returnKeyType="search" />

            <TouchableOpacity style={styles.searchBtn} onPress={searchSamples} disabled={searching}>
              {searching ? <ActivityIndicator color="#fff" /> : <Text style={styles.searchBtnText}>Search</Text>}
            </TouchableOpacity>
          </View>

          {/* Advance buttons */}
          {selected.length > 0 && (
            <View style={styles.advanceBar}>
              <Text style={styles.selectedCount}>{selected.length} selected · advance to:</Text>
              <View style={styles.advanceBtns}>
                {STATUS_FLOW.map(s => (
                  <TouchableOpacity key={s.key} style={[styles.advBtn, { borderColor: s.color }]}
                    onPress={() => advance(s.key)} disabled={advancing}>
                    <Text style={[styles.advBtnText, { color: s.color }]}>{s.label.split(' ')[1]}</Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity style={[styles.advBtn, { borderColor: '#8B5CF6' }]}
                  onPress={() => advance('outsource')} disabled={advancing}>
                  <Text style={[styles.advBtnText, { color: '#8B5CF6' }]}>📤 Outsource</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.advBtn, { borderColor: '#EF4444' }]} onPress={reject} disabled={advancing}>
                  <Text style={[styles.advBtnText, { color: '#EF4444' }]}>Reject</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Results */}
          {!searching && (
            <Text style={{ paddingHorizontal: 14, paddingTop: 8, fontSize: 12, fontWeight: '700', color: '#64748B' }}>
              {results.length} row(s){results.length >= 200 ? ' — showing the first 200, narrow the filters to see the rest' : ''}
            </Text>
          )}
          {searching ? <ActivityIndicator color="#17B9A1" style={{ marginTop: 48 }} /> : (
            <FlatList data={results} keyExtractor={r => r.id.toString()}
              contentContainerStyle={{ padding: 12, paddingBottom: 32 }}
              renderItem={({ item: r }) => {
                const isSel = selected.includes(r.id);
                const color = STATUS_COLOR[r.status] ?? '#64748B';
                return (
                  <TouchableOpacity style={[styles.card, isSel && styles.cardSelected]} onPress={() => toggleSelect(r.id)}>
                    <View style={styles.cardRow}>
                      <View style={styles.checkbox}>
                        {isSel && <Text style={styles.checkmark}>✓</Text>}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.patName}>{r.patient_name}{r.test_name ? ` · ${r.test_name}` : ''}</Text>
                        <Text style={styles.barcode}>{r.barcode}{r.accession_number ? ` · ${r.accession_number}` : ''}{r.package_name ? ` · ${r.package_name}` : ''}</Text>
                        {!!r.department && <Text style={[styles.barcode, { color: '#0E7490', fontWeight: '700' }]}>🧬 {r.department}</Text>}
                        {/* where the sample came from. A walk-in has none of
                            these, so the line is left out rather than reading
                            "Direct" on every row. */}
                        {(nameOf(orgs, r.franchise_id) || nameOf(branches, r.branch_id) || r.collected_by) ? (
                          <Text style={styles.orgLine} numberOfLines={1}>
                            🏢 {nameOf(orgs, r.franchise_id) || 'Direct'}
                            {nameOf(branches, r.branch_id) ? `  ·  ${nameOf(branches, r.branch_id)}` : ''}
                            {r.collected_by ? `  ·  🧑‍🔬 ${r.collected_by}` : ''}
                          </Text>
                        ) : null}
                      </View>
                      <View style={[styles.badge, { borderColor: color }]}>
                        <Text style={[styles.badgeText, { color }]}>{statusLabel(r.status)}</Text>
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={styles.empty}>
                  <Text style={styles.emptyIcon}>🔍</Text>
                  <Text style={styles.emptyText}>No samples match these filters</Text>
                </View>
              }
            />
          )}
        </>
      ) : (
        <>
          {/* Scan Mode */}
          <View style={styles.scanCard}>
            <Text style={styles.scanHint}>
              Each scan moves every test on that tube straight to <Text style={{ fontWeight: '700', color: '#06B6D4' }}>Received</Text> — but
              only the ones currently <Text style={{ fontWeight: '700', color: '#3B82F6' }}>Collected</Text>. Anything already
              further along (tested, validated, reported...) is left untouched.
            </Text>

            <TouchableOpacity style={styles.cameraScanBtn} onPress={openCameraScanner} disabled={scanBusy}>
              <Text style={styles.cameraScanBtnIcon}>📷</Text>
              <Text style={styles.cameraScanBtnText}>Scan with Camera</Text>
            </TouchableOpacity>

            <Text style={styles.scanOrDivider}>— or use a scanner / type manually —</Text>

            <TextInput ref={scanInputRef} style={styles.scanInput} value={scanCode} onChangeText={setScanCode}
              placeholder="Scan barcode / accession label..." placeholderTextColor="#94A3B8"
              onSubmitEditing={() => handleScan()} returnKeyType="search" autoFocus
              editable={!scanBusy} blurOnSubmit={false} />
            {scanBusy && <ActivityIndicator color="#17B9A1" style={{ marginTop: 8 }} />}
          </View>

          <FlatList data={scanLog} keyExtractor={item => item.id}
            contentContainerStyle={{ padding: 12, paddingBottom: 32 }}
            renderItem={({ item }) => {
              const color = item.outcome === 'advanced' ? '#06B6D4' : item.outcome === 'skipped' ? '#F59E0B' : '#EF4444';
              const icon  = item.outcome === 'advanced' ? '✅' : item.outcome === 'skipped' ? '⏭' : '❌';
              return (
                <View style={[styles.scanLogRow, { borderColor: color }]}>
                  <Text style={styles.scanLogIcon}>{icon}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.scanLogCode}>{item.code}</Text>
                    <Text style={[styles.scanLogDetail, { color }]}>{item.detail}</Text>
                  </View>
                </View>
              );
            }}
            ListEmptyComponent={
              <View style={styles.empty}>
                <Text style={styles.emptyIcon}>📷</Text>
                <Text style={styles.emptyText}>Scan a barcode or accession label to begin</Text>
              </View>
            }
          />
        </>
      )}

      {/* Date filters open the phone's own calendar — the same picker the
          Franchise and Results screens already use, so every date behaves alike. */}
      {showFromPicker && (
        <DateTimePicker value={fromDate ? new Date(fromDate) : new Date()} mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => { setShowFromPicker(false); if (d) setFromDate(toYMD(d)); }} />
      )}
      {showToPicker && (
        <DateTimePicker value={toDate ? new Date(toDate) : new Date()} mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => { setShowToPicker(false); if (d) setToDate(toYMD(d)); }} />
      )}

      {/* Organization picker — type to narrow, tap to choose */}
      <Modal visible={orgOpen} transparent animationType="slide" onRequestClose={() => setOrgOpen(false)}>
        <View style={styles.pickOverlay}>
          <View style={styles.pickBox}>
            <Text style={styles.pickTitle}>Organization</Text>
            <TextInput style={styles.fieldInput} value={orgQuery} onChangeText={setOrgQuery}
              placeholder="Type code or name…" placeholderTextColor="#94A3B8" autoFocus />
            <FlatList
              data={[{ value: '', label: 'All organizations' }, ...orgShown]}
              keyExtractor={o => o.value || 'all'}
              style={{ maxHeight: 320, marginTop: 8 }}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item: o }) => (
                <TouchableOpacity style={[styles.pickRow, String(orgPick) === o.value && styles.pickRowOn]}
                  onPress={() => { setOrgPick(o.value); setOrgOpen(false); }}>
                  <Text style={styles.pickRowText} numberOfLines={1}>{o.label}</Text>
                </TouchableOpacity>
              )}
              ListEmptyComponent={<Text style={styles.pickEmpty}>Nothing matches that</Text>} />
            <TouchableOpacity style={styles.pickCancel} onPress={() => setOrgOpen(false)}>
              <Text style={styles.pickCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#F8FAFC' },
  tabRow:          { flexDirection: 'row', backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingTop: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', gap: 8 },
  tab:             { paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabActive:       { borderBottomColor: '#17B9A1' },
  tabText:         { fontSize: 14, fontWeight: '600', color: '#64748B' },
  tabTextActive:   { color: '#17B9A1' },

  searchFieldsCard:{ backgroundColor: '#FFFFFF', margin: 12, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  fieldLabel:      { fontSize: 11, fontWeight: '700', color: '#64748B', letterSpacing: 0.4, marginBottom: 6 },
  fieldInput:      { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  searchBtn:       { backgroundColor: '#17B9A1', paddingVertical: 12, borderRadius: 10, alignItems: 'center', marginTop: 14 },
  searchBtnText:   { color: '#fff', fontWeight: '700' },

  advanceBar:      { backgroundColor: '#FFFFFF', padding: 12, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  selectedCount:   { color: '#94A3B8', fontSize: 12, marginBottom: 8 },
  advanceBtns:     { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  advBtn:          { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, borderWidth: 1 },
  advBtnText:      { fontSize: 11, fontWeight: '700' },
  card:            { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: '#E2E8F0' },
  cardSelected:    { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  cardRow:         { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkbox:        { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  checkmark:       { color: '#17B9A1', fontWeight: 'bold' },
  patName:         { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  barcode:         { color: '#64748B', fontSize: 11 },
  orgLine:         { color: '#0D9488', fontSize: 11, fontWeight: '600', marginTop: 1 },
  pickOverlay:     { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'flex-end' },
  pickBox:         { backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, paddingBottom: 24 },
  pickTitle:       { color: '#0F172A', fontSize: 15, fontWeight: '800', marginBottom: 10 },
  pickRow:         { paddingVertical: 11, paddingHorizontal: 10, borderRadius: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  pickRowOn:       { backgroundColor: '#E6FFFA' },
  pickRowText:     { color: '#0F172A', fontSize: 13.5, fontWeight: '600' },
  pickEmpty:       { color: '#94A3B8', fontSize: 12.5, paddingVertical: 18, textAlign: 'center' },
  pickCancel:      { marginTop: 10, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' },
  pickCancelText:  { color: '#64748B', fontWeight: '700', fontSize: 13 },
  badge:           { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  badgeText:       { fontSize: 10, fontWeight: '700' },
  empty:           { alignItems: 'center', marginTop: 60 },
  emptyIcon:       { fontSize: 48 },
  emptyText:       { color: '#475569', fontSize: 16, marginTop: 12, textAlign: 'center', paddingHorizontal: 24 },

  scanCard:        { backgroundColor: '#FFFFFF', margin: 12, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  scanHint:        { fontSize: 12.5, color: '#64748B', lineHeight: 18, marginBottom: 12 },
  cameraScanBtn:   { flexDirection: 'row', backgroundColor: '#17B9A1', paddingVertical: 14, borderRadius: 10, alignItems: 'center', justifyContent: 'center', gap: 8 },
  cameraScanBtnIcon:{ fontSize: 18 },
  cameraScanBtnText:{ color: '#fff', fontWeight: '700', fontSize: 15 },
  scanOrDivider:   { textAlign: 'center', color: '#94A3B8', fontSize: 11, marginVertical: 12 },
  scanInput:       { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 14, borderRadius: 10, fontSize: 15, borderWidth: 1.5, borderColor: '#17B9A1' },
  scanLogRow:      { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFFFFF', borderRadius: 10, padding: 12, marginBottom: 8, borderWidth: 1 },
  scanLogIcon:     { fontSize: 18 },
  scanLogCode:     { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  scanLogDetail:   { fontSize: 12, marginTop: 2, fontWeight: '600' },

  // Camera scanner modal
  // Camera scanner styles now live in src/app/scan-camera.tsx
});
