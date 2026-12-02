import { authHeader, API_BASE, getToken } from '../../../src/utils/auth';
import { router } from 'expo-router';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, TextInput, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, RefreshControl, Alert, Modal, ScrollView,
} from 'react-native';

interface Param  { name: string; value: number | string; unit?: string; ref_min?: number; ref_max?: number; flag?: string; }
interface Result {
  id: number; barcode: string; patient_name: string;
  test_name?: string; billed_test_name?: string | null; test_status?: string | null; status: string; lifecycle_status?: string;
  created_at: string; device_name?: string; franchise?: string;
  over_limit?: boolean; locked?: boolean; accession_number?: string;
  parsed_data?: { parameters?: Param[]; protocol?: string } | null;
  // Outsourced-origin marker — field name not fully confirmed against the live
  // API response yet, so isOutsourced() below checks several plausible names.
  is_outsourced?: boolean;
  source?: string;
}
interface Attachment {
  result_id: number; test_name?: string; id: number; filename: string;
  content_type?: string; url: string; uploaded_at?: string;
}

// NOTE: confirm the exact field the live /api/results/ response uses to mark
// an outsourced-origin result — checking several plausible names defensively
// until that's verified, same caution as other endpoints in this app.
const isOutsourced = (r: Result) =>
  !!r.is_outsourced || r.source === 'outsourced' || r.status === 'outsource' || r.lifecycle_status === 'outsource';

const STATUS_COLOR: Record<string, string> = {
  pending: '#F59E0B', collected: '#3B82F6', tested: '#F97316',
  validated: '#A855F7', reported: '#10B981', completed: '#10B981',
  sample_rejected: '#EF4444', rejected: '#EF4444',
};

// The one status shown per test: where THAT test (its own accession) stands.
const TEST_STATUS_LABEL: Record<string, string> = {
  collected: 'Collected', dispatched: 'Dispatched', received: 'Received', tested: 'Tested',
  validated: 'Validated', reported: 'Reported', outsource: 'Outsourced', sample_rejected: 'Rejected', rejected: 'Rejected',
};
const TEST_STATUS_COLOR: Record<string, string> = {
  collected: '#0EA5E9', dispatched: '#6366F1', received: '#8B5CF6', tested: '#F59E0B',
  validated: '#16A34A', reported: '#0F766E', outsource: '#7C3AED', sample_rejected: '#DC2626', rejected: '#DC2626',
};
const testStatusOf = (r: Result) => isOutsourced(r) ? 'outsource' : (r.test_status || r.lifecycle_status || r.status || 'collected');
const initialsOf = (name?: string) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

const fmtDateTime = (iso?: string) => iso ? new Date(iso).toLocaleString('en-IN', {
  day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
}) : '';

export default function FranchiseResults() {
  const [results, setResults]       = useState<Result[]>([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [barcode, setBarcode]       = useState('');
  const [patientName, setPatientName] = useState('');
  const [patientId, setPatientId]   = useState('');

  // Detail modal
  const [sel, setSel]               = useState<Result | null>(null);
  const [selLoading, setSelLoading] = useState(false);
  const [pdfLoading, setPdfLoading] = useState<number | null>(null);
  const [combineLoading, setCombineLoading] = useState(false);

  // Outsourced-result attachments — franchise only ever uses the any-role
  // read-only endpoint (attachments-for); upload/delete is lab-staff only.
  const [attachmentsForDl, setAttachmentsForDl] = useState<Attachment[]>([]);
  const [attLoading, setAttLoading] = useState(false);

  const [view, setView] = useState<any[] | null>(null);   // report-shaped panels for the selected patient

  const fetchResults = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (barcode.trim())   params.set('barcode', barcode.trim());
      if (patientId.trim()) params.set('patient_id', patientId.trim());
      if (patientName.trim()) params.set('patient_name', patientName.trim());
      const res  = await fetch(`${API_BASE}/api/results/?${params.toString()}`, { headers: authHeader() });
      const data = await res.json();
      setResults(Array.isArray(data) ? data : data.items ?? []);
    } catch (e) { console.error(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [barcode, patientId, patientName]);

  // Load only this franchise's reports on mount (server scopes it)
  useEffect(() => { fetchResults(); }, []); // eslint-disable-line

  const onRefresh = () => { setRefreshing(true); fetchResults(); };
  const applySearch = () => { setLoading(true); fetchResults(); };
  const clearSearch = () => { setBarcode(''); setPatientId(''); setPatientName(''); setLoading(true); setTimeout(fetchResults, 50); };

  const showLockedAlert = () => {
    Alert.alert(
      '🔒 Report Locked',
      'This report is locked because your outstanding balance has crossed the credit limit. Clear the due amount to view report details and download the PDF.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Manage Credit →', onPress: () => router.push('/(franchise)/manage-credit' as any) },
      ]
    );
  };

  // A test that is not reported yet. The franchise now sees every one of its
  // tests and where each stands, but the values wait for the report: a figure
  // sitting on a tube no pathologist has validated is not a result yet. The
  // server withholds them too, so this only explains what is already true.
  const showHeldAlert = (name?: string, status?: string) => {
    Alert.alert(
      '🕓 Still on its way',
      `${name || 'This test'} is ${status || 'in progress'}. Values are shown once the test has been `
      + 'validated and reported. The report will appear here on its own — no need to ask the lab.',
      [{ text: 'OK' }]
    );
  };

  const openDetail = async (r: Result) => {
    if (r.locked) { showLockedAlert(); return; }
    if (testStatusOf(r) !== 'reported') {
      showHeldAlert(r.billed_test_name || r.test_name, TEST_STATUS_LABEL[testStatusOf(r)] || testStatusOf(r));
      return;
    }
    setSel(r); setSelLoading(true);
    setAttachmentsForDl([]);
    if (isOutsourced(r)) fetchAttachmentsForDl(r.id);
    try {
      const res  = await fetch(`${API_BASE}/api/results/${r.id}`, { headers: authHeader() });
      if (res.ok) {
        const data = await res.json();
        // Merge onto the list item rather than replacing it — the detail
        // endpoint's response shape isn't guaranteed to repeat every field
        // (e.g. it may omit patient_name/device_name), so we keep whichever
        // value is actually present instead of letting a missing key blank
        // out something we already know from the list.
        setSel(prev => {
          const base = prev ?? r;
          return {
            ...base,
            ...data,
            patient_name:     data?.patient_name     ?? base.patient_name,
            barcode:          data?.barcode           ?? base.barcode,
            device_name:      data?.device_name       ?? base.device_name,
            test_name:        data?.test_name         ?? base.test_name,
            status:           data?.status            ?? base.status,
            lifecycle_status: data?.lifecycle_status  ?? base.lifecycle_status,
            created_at:       data?.created_at        ?? base.created_at,
            parsed_data:      data?.parsed_data
                               ?? (data?.protocol || data?.parameters
                                    ? { protocol: data.protocol, parameters: data.parameters }
                                    : base.parsed_data),
          };
        });
      }
    } catch (e) { /* keep the list item as a fallback */ }
    finally { setSelLoading(false); }
  };

  const closeDetail = () => setSel(null);

  const fetchAttachmentsForDl = async (id: number) => {
    setAttLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/results/attachments-for?ids=${id}`, { headers: authHeader() });
      if (res.ok) setAttachmentsForDl(await res.json());
    } catch (e) { console.error(e); }
    finally { setAttLoading(false); }
  };

  // `url` is a direct public static link — no auth header needed to fetch it.
  const downloadAttachmentFile = async (att: Attachment) => {
    setPdfLoading(att.result_id);
    try {
      const fileUri = FileSystem.cacheDirectory + att.filename;
      const dl = await FileSystem.downloadAsync(att.url, fileUri);
      if (dl.status !== 200) { Alert.alert('Error', 'Attachment not accessible'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { dialogTitle: att.filename });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setPdfLoading(null); }
  };

  const downloadOutsourcedForSel = async () => {
    if (attachmentsForDl.length === 0) return;
    for (const att of attachmentsForDl) await downloadAttachmentFile(att); // sequential — never merged/zipped
  };

  // `withHeader` maps to the shared backend's ?with_header=true|false — false
  // is for printing on pre-printed letterhead paper (skips logo/address
  // header, footer band, watermark, but preserves the same layout/spacing).
  const viewPDF = async (r: Result, withHeader: boolean) => {
    if (r.locked) { showLockedAlert(); return; }
    if (!r.id) { Alert.alert('Error', 'No report id'); return; }
    setPdfLoading(r.id);
    try {
      const tok = getToken();
      const suffix = withHeader ? '' : '_noheader';
      const fileUri = FileSystem.cacheDirectory + `Report_${r.barcode}_${r.id}${suffix}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/${r.id}/pdf?with_header=${withHeader}`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Report not accessible'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Report ${r.barcode}` });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setPdfLoading(null); }
  };

  // Mobile's equivalent of the web split-button: an action sheet offering
  // both header variants. Tapping the button always asks — simpler and more
  // discoverable on touch than a hidden dropdown arrow.
  const chooseHeaderThenDownload = (r: Result) => {
    if (r.locked) { showLockedAlert(); return; }
    Alert.alert(
      'Download PDF',
      'Choose a layout for this report.',
      [
        { text: 'With Header', onPress: () => viewPDF(r, true) },
        { text: 'Without Header (for letterhead paper)', onPress: () => viewPDF(r, false) },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  };

  // Combine every result sharing this barcode into one PDF, PLUS separately
  // download/share any outsourced attachments among them — never merged into
  // the report itself, always as their own individual shared files.
  const downloadCombined = async (barcode: string, withHeader: boolean, perTest = false) => {
    const group = results.filter(r => r.barcode === barcode);
    const ids = group.map(r => r.id);
    if (ids.length === 0) return;
    const inHouseIds    = group.filter(r => !isOutsourced(r)).map(r => r.id);
    const outsourcedIds = group.filter(r => isOutsourced(r)).map(r => r.id);
    setCombineLoading(true);
    try {
      if (inHouseIds.length > 0) {
        const tok = getToken();
        const suffix = withHeader ? '' : '_noheader';
        const fileUri = FileSystem.cacheDirectory + `Reports_${barcode}${perTest ? '_PerTest' : ''}${suffix}.pdf`;
        const dl = await FileSystem.downloadAsync(
          `${API_BASE}/api/results/combined-pdf?ids=${ids.join(',')}&with_header=${withHeader}${perTest ? '&per_test=true' : ''}`, fileUri,
          { headers: { Authorization: `Bearer ${tok}` } }
        );
        if (dl.status === 200) {
          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Reports ${barcode}` });
          } else { Alert.alert('Saved', dl.uri); }
        } else {
          Alert.alert('Error', 'Could not download combined report');
        }
      }
      if (outsourcedIds.length > 0) {
        const attRes = await fetch(`${API_BASE}/api/results/attachments-for?ids=${outsourcedIds.join(',')}`, { headers: authHeader() });
        const atts: Attachment[] = attRes.ok ? await attRes.json() : [];
        for (const att of atts) await downloadAttachmentFile(att);
      }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setCombineLoading(false); }
  };

  const chooseHeaderThenDownloadCombined = (barcode: string) => {
    Alert.alert(
      'Combine & Download',
      'Choose a layout for the combined report.',
      [
        { text: 'With Header', onPress: () => downloadCombined(barcode, true) },
        { text: 'Without Header (for letterhead paper)', onPress: () => downloadCombined(barcode, false) },
        // Each test as its own complete report — own page, own sign-off, own
        // end of report — all bound into the one file.
        { text: 'Page per Test', onPress: () => downloadCombined(barcode, true, true) },
        { text: 'Page per Test (no header)', onPress: () => downloadCombined(barcode, false, true) },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  };

  const activeFilterCount = [barcode, patientId, patientName].filter(s => s.trim()).length;

  // One card per patient (barcode), listing every test that patient has; the several analyser
  // transmissions of one test (same accession) share one test row.
  const patientGroups = (() => {
    const order: any[] = []; const byKey = new Map<string, any>();
    results.forEach((r, i) => {
      const key = r.barcode ? `${r.patient_name}|${r.barcode}` : `row-${i}`;
      if (!byKey.has(key)) {
        const g = { key, patient_name: r.patient_name, barcode: r.barcode, created_at: r.created_at, rows: [] as Result[], tests: new Map<string, any>() };
        byKey.set(key, g); order.push(g);
      }
      const g = byKey.get(key);
      g.rows.push(r);
      if (new Date(r.created_at) > new Date(g.created_at)) g.created_at = r.created_at;
      // One tube can carry several billed tests (creatinine + lipid profile +
      // LFT on one serum sample), so each gets its own row — the same way the
      // report now prints one panel per test. A tube the bill says nothing
      // about keeps the single row it has always had.
      const abase = r.accession_number || `r-${r.id ?? i}`;
      const billed = ((r as any).billed_tests && (r as any).billed_tests.length)
        ? (r as any).billed_tests
        : [{ test_id: null, name: r.billed_test_name || r.test_name, department: (r as any).department }];
      billed.forEach((bt: any) => {
        const tkey = `${abase}|${bt.test_id ?? ''}`;
        if (!g.tests.has(tkey)) g.tests.set(tkey, { key: tkey, accession: r.accession_number, test_id: bt.test_id ?? null,
          name: bt.name || r.test_name, department: bt.department || (r as any).department,
          edited: !!bt.edited,
          // the test's own stage, not the tube's last one
          status: r.status === 'outsource' ? 'outsource' : (bt.status || testStatusOf(r)),
          results: [] as Result[] });
        // Several transmissions land on one tube; the save belongs to the test
        // if any of them carries it.
        if (bt.edited) g.tests.get(tkey).edited = true;
        if (bt.status) g.tests.get(tkey).status = r.status === 'outsource' ? 'outsource' : bt.status;
        g.tests.get(tkey).results.push(r);
      });
    });
    return order.map(g => ({ ...g, tests: [...g.tests.values()] }));
  })();

  const siblingKey = sel ? results.filter(r => r.id != null && r.barcode === sel.barcode && !isOutsourced(r) && !r.locked).map(r => r.id).join(',') : '';
  // The detail sheet shows what the printed report shows (merged per test, report order and names).
  useEffect(() => {
    setView(null);
    if (!sel || sel.locked || isOutsourced(sel) || !siblingKey) return;
    let live = true;
    fetch(`${API_BASE}/api/results/report-view?ids=${siblingKey}`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null).then(d => { if (live) setView(d && Array.isArray(d.panels) ? d.panels : null); }).catch(() => {});
    return () => { live = false; };
  }, [sel?.id, siblingKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  const renderGroup = ({ item: g }: { item: any }) => {
    // Tapping the patient header opens whichever of their tests can actually be
    // read, so a barcode with one report out and two still coming opens on the
    // one that is ready rather than on an explanation.
    const first = g.rows.find((r: Result) => !r.locked && testStatusOf(r) === 'reported')
               || g.rows.find((r: Result) => !r.locked) || g.rows[0];
    return (
      <View style={styles.card}>
        <TouchableOpacity activeOpacity={0.8} onPress={() => openDetail(first)} style={styles.gHead}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{initialsOf(g.patient_name)}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name} numberOfLines={1}>{g.patient_name}</Text>
            <Text style={styles.gCode}>{g.barcode}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.gTime}>{fmtDateTime(g.created_at)}</Text>
            <Text style={styles.gCount}>{g.tests.length} TEST{g.tests.length === 1 ? '' : 'S'}</Text>
          </View>
        </TouchableOpacity>
        {g.tests.map((t: any, ti: number) => {
          const c = TEST_STATUS_COLOR[t.status] ?? '#94A3B8';
          const tf = t.results.find((r: Result) => !r.locked) || t.results[0];
          const locked = t.results.some((r: Result) => r.locked);
          // on its way, not out yet — the row shows the stage, the values wait
          const held = !locked && t.status !== 'reported';
          return (
            <TouchableOpacity key={t.key} activeOpacity={0.7}
              onPress={() => { if (held) { showHeldAlert(t.name, TEST_STATUS_LABEL[t.status] ?? t.status); return; }
                               openDetail(tf); }}
              style={[styles.tRow, ti > 0 && { borderTopWidth: 1, borderTopColor: '#F1F5F9' }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.tName}>{t.name || 'Test'}{locked ? '  🔒' : held ? '  🕓' : ''}</Text>
                {t.accession ? <Text style={styles.tAcc}>{t.accession}</Text> : null}
                {t.department ? <Text style={styles.tDept}>{t.department}</Text> : null}
              </View>
              <View style={[styles.badge, { borderColor: c, backgroundColor: c + '14' }]}>
                <Text style={[styles.badgeText, { color: c }]}>● {TEST_STATUS_LABEL[t.status] ?? t.status}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* Search filters */}
      <View style={styles.searchWrap}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldLabel}>Barcode</Text>
            <TextInput style={styles.input} value={barcode} onChangeText={setBarcode}
              placeholder="e.g. DEMO-1-5E" placeholderTextColor="#475569"
              onSubmitEditing={applySearch} returnKeyType="search" autoCapitalize="characters" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldLabel}>Patient ID</Text>
            <TextInput style={styles.input} value={patientId} onChangeText={setPatientId}
              placeholder="e.g. 203" placeholderTextColor="#475569"
              onSubmitEditing={applySearch} returnKeyType="search" keyboardType="numeric" />
          </View>
        </View>
        <View style={{ marginTop: 8 }}>
          <Text style={styles.fieldLabel}>Patient Name</Text>
          <TextInput style={styles.input} value={patientName} onChangeText={setPatientName}
            placeholder="e.g. Sujata" placeholderTextColor="#475569"
            onSubmitEditing={applySearch} returnKeyType="search" />
        </View>
        <View style={{ flexDirection: 'row', marginTop: 10, gap: 10 }}>
          <TouchableOpacity style={styles.searchBtn} onPress={applySearch}>
            <Text style={styles.searchBtnText}>🔍 Search</Text>
          </TouchableOpacity>
          {activeFilterCount > 0 && (
            <TouchableOpacity style={styles.clearBtn} onPress={clearSearch}>
              <Text style={styles.clearBtnText}>Clear</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {!loading && <Text style={styles.headerCount}>{patientGroups.length} patient{patientGroups.length !== 1 ? 's' : ''} · {results.length} result{results.length !== 1 ? 's' : ''} — tap to view details</Text>}

      {loading ? <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} /> : (
        <FlatList data={patientGroups} keyExtractor={(g: any) => g.key} renderItem={renderGroup}
          contentContainerStyle={{ paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" />}
          ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyIcon}>📋</Text><Text style={styles.emptyText}>No results found</Text></View>}
        />
      )}

      {/* Detail modal — mirrors the web "Lab Report" side panel */}
      <Modal visible={!!sel} transparent animationType="slide" onRequestClose={closeDetail}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            {sel && (
              <>
                <View style={styles.modalHeader}>
                  <View>
                    <Text style={styles.modalTitle}>Lab Report</Text>
                    <Text style={styles.modalSub}>Result #{sel.id}</Text>
                  </View>
                  <TouchableOpacity onPress={closeDetail} style={styles.closeX}>
                    <Text style={styles.closeXText}>✕</Text>
                  </TouchableOpacity>
                </View>

                {selLoading ? <ActivityIndicator color="#17B9A1" style={{ marginVertical: 24 }} /> : (
                  <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator={false}>
                    <View style={styles.infoGrid}>
                      <View style={styles.infoBox}>
                        <Text style={styles.infoLabel}>PATIENT</Text>
                        <Text style={styles.infoVal}>{sel.patient_name}</Text>
                      </View>
                      <View style={styles.infoBox}>
                        <Text style={styles.infoLabel}>BARCODE</Text>
                        <Text style={styles.infoVal}>{sel.barcode}</Text>
                      </View>
                      <View style={styles.infoBox}>
                        <Text style={styles.infoLabel}>ACCESSION NO.</Text>
                        <Text style={[styles.infoVal, { color: '#F97316' }]}>{sel.accession_number ?? '—'}</Text>
                      </View>
                      <View style={styles.infoBox}>
                        <Text style={styles.infoLabel}>DEVICE</Text>
                        <Text style={styles.infoVal}>{sel.device_name ?? '—'}</Text>
                      </View>
                      <View style={styles.infoBox}>
                        <Text style={styles.infoLabel}>PROTOCOL</Text>
                        <Text style={styles.infoVal}>{sel.parsed_data?.protocol ?? '—'}</Text>
                      </View>
                    </View>

                    <Text style={styles.paramTitle}>PARAMETERS ({view ? view.reduce((n: number, pn: any) => n + pn.parameters.length, 0) : (sel.parsed_data?.parameters?.length ?? 0)})</Text>
                    {view && view.length > 0 && view.map((pn: any, pi: number) => (
                      <View key={pn.accession || pi} style={{ marginBottom: 10 }}>
                        <Text style={styles.panelTitle}>{pn.title}</Text>
                        {pn.parameters.map((p: any, i: number) => {
                          const flag = p.flag === 'H' || p.flag === 'L';
                          const ref = p.ref_text ? String(p.ref_text) : ((p.ref_min != null && p.ref_min !== '') || (p.ref_max != null && p.ref_max !== '') ? `${p.ref_min ?? ''}–${p.ref_max ?? ''}` : '');
                          return (
                            <View key={i}>
                              {p.heading ? <Text style={styles.panelHeading}>{p.heading}</Text> : null}
                              <View style={styles.paramRow2}>
                                <View style={{ flex: 1 }}>
                                  <Text style={styles.paramName2}>{p.name || p.param}</Text>
                                  {ref ? <Text style={styles.paramRef2}>Ref: {ref}</Text> : null}
                                </View>
                                <Text style={[styles.paramValue, flag && { color: p.flag === 'H' ? '#EF4444' : '#2563EB', fontWeight: '800' }]}>
                                  {p.value}{p.unit ? ` ${p.unit}` : ''}{flag ? (p.flag === 'H' ? ' ↑' : ' ↓') : ''}
                                </Text>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    ))}
                    {!(view && view.length > 0) && (<>
                    {(sel.parsed_data?.parameters ?? []).map((p, i) => {
                      const flag = p.flag === 'H' || p.flag === 'L';
                      return (
                        <View key={i} style={styles.paramRow}>
                          <Text style={styles.paramName}>{p.name}</Text>
                          <Text style={[styles.paramValue, flag && { color: '#EF4444', fontWeight: '700' }]}>
                            {p.value}{p.unit ? ` ${p.unit}` : ''}{p.flag ? ` ${p.flag === 'H' ? '↑' : '↓'}` : ''}
                          </Text>
                          {(p.ref_min != null || p.ref_max != null) && (
                            <Text style={styles.paramRef}>{p.ref_min}–{p.ref_max}</Text>
                          )}
                        </View>
                      );
                    })}
                    </>)}

                    {isOutsourced(sel) && (
                      <>
                        <Text style={styles.paramTitle}>ATTACHMENTS ({attachmentsForDl.length})</Text>
                        {attLoading ? <ActivityIndicator color="#8B5CF6" style={{ marginVertical: 10 }} /> : (
                          attachmentsForDl.length === 0
                            ? <Text style={styles.attEmpty}>No attachment uploaded yet from the external lab.</Text>
                            : attachmentsForDl.map(att => (
                                <TouchableOpacity key={att.id} style={styles.attRow} onPress={() => downloadAttachmentFile(att)}>
                                  <Text style={styles.attName} numberOfLines={1}>📎 {att.filename}</Text>
                                </TouchableOpacity>
                              ))
                        )}
                      </>
                    )}

                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                      {results.filter(r => r.barcode === sel.barcode).length > 1 && (
                        <TouchableOpacity style={[styles.pdfBtn, styles.combineBtn, { flex: 1 }]}
                          onPress={() => chooseHeaderThenDownloadCombined(sel.barcode)} disabled={combineLoading}>
                          <Text style={styles.combineBtnText} numberOfLines={1}>
                            {combineLoading ? 'Loading…' : `🔗 Combine (${results.filter(r => r.barcode === sel.barcode).length})`}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {isOutsourced(sel) ? (
                        <TouchableOpacity
                          style={[styles.pdfBtn, { flex: 1, marginTop: 0 }, attachmentsForDl.length === 0 && styles.pdfBtnDisabled]}
                          onPress={downloadOutsourcedForSel}
                          disabled={attachmentsForDl.length === 0 || pdfLoading === sel.id}>
                          <Text style={styles.pdfBtnText} numberOfLines={1}>
                            {pdfLoading === sel.id ? 'Loading…' : attachmentsForDl.length === 0 ? '📎 No Attachment Yet' : `📎 Download Attachment${attachmentsForDl.length > 1 ? 's' : ''}`}
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <TouchableOpacity style={[styles.pdfBtn, { flex: 1, marginTop: 0 }]} onPress={() => chooseHeaderThenDownload(sel)} disabled={pdfLoading === sel.id}>
                          <Text style={styles.pdfBtnText} numberOfLines={1}>{pdfLoading === sel.id ? 'Loading…' : '📄 Download PDF'}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    <View style={{ height: 8 }} />
                  </ScrollView>
                )}
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container:      { flex: 1, backgroundColor: '#F8FAFC' },
  searchWrap:     { padding: 12, paddingBottom: 4 },
  fieldLabel:     { color: '#94A3B8', fontSize: 11, fontWeight: '600', marginBottom: 6 },
  input:          { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 11, borderRadius: 10, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0' },
  searchBtn:      { flex: 1, backgroundColor: '#F97316', padding: 12, borderRadius: 10, alignItems: 'center' },
  searchBtnText:  { color: '#fff', fontWeight: '700', fontSize: 13 },
  clearBtn:       { paddingHorizontal: 16, justifyContent: 'center' },
  clearBtnText:   { color: '#EF4444', fontSize: 13, fontWeight: '600' },
  headerCount:    { color: '#64748B', fontSize: 12, marginHorizontal: 12, marginBottom: 8, marginTop: 4 },
  card:           { backgroundColor: '#FFFFFF', marginHorizontal: 12, marginBottom: 10, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden' },
  gHead:          { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: '#FFFAF5', borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  avatar:         { width: 38, height: 38, borderRadius: 11, backgroundColor: '#F97316', alignItems: 'center', justifyContent: 'center' },
  avatarText:     { color: '#fff', fontWeight: '800', fontSize: 12 },
  gCode:          { color: '#F97316', fontWeight: '700', fontSize: 12, marginTop: 1 },
  gTime:          { color: '#94A3B8', fontSize: 10.5 },
  gCount:         { color: '#475569', fontSize: 10, fontWeight: '800', marginTop: 2 },
  tRow:           { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11 },
  tName:          { color: '#0F172A', fontSize: 13.5, fontWeight: '700' },
  tAcc:           { color: '#C2410C', fontSize: 11, fontWeight: '700', marginTop: 2 },
  tDept:          { color: '#0E7490', fontSize: 10.5, fontWeight: '700', marginTop: 2 },
  panelTitle:     { color: '#0F172A', fontSize: 12, fontWeight: '800', textTransform: 'uppercase', borderBottomWidth: 2, borderBottomColor: '#0F172A', paddingBottom: 3, marginBottom: 2, marginTop: 6 },
  panelHeading:   { color: '#0F172A', fontSize: 11.5, fontWeight: '800', textDecorationLine: 'underline', marginTop: 8, marginBottom: 2 },
  paramRow2:      { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  paramName2:     { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  paramRef2:      { color: '#94A3B8', fontSize: 10.5, marginTop: 1 },
  cardRow:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  name:           { color: '#0F172A', fontSize: 15, fontWeight: 'bold', flex: 1 },
  lock:           { fontSize: 14, marginLeft: 6 },
  testName:       { color: '#60A5FA', fontSize: 12, marginTop: 4 },
  barcodeInline:  { color: '#F97316', fontSize: 12 },
  badgeRow:       { flexDirection: 'row', gap: 6, marginTop: 8, flexWrap: 'wrap' },
  badge:          { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1 },
  badgeText:      { fontSize: 10, fontWeight: '700' },
  date:           { color: '#475569', fontSize: 11, marginTop: 8 },
  empty:          { alignItems: 'center', marginTop: 60 },
  emptyIcon:      { fontSize: 48 },
  emptyText:      { color: '#475569', fontSize: 16, marginTop: 12 },
  overlay:        { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:       { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 28 },
  modalHeader:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 },
  modalTitle:     { color: '#0F172A', fontSize: 18, fontWeight: 'bold' },
  modalSub:       { color: '#64748B', fontSize: 12, marginTop: 2 },
  closeX:         { padding: 6 },
  closeXText:     { color: '#64748B', fontSize: 16 },
  infoGrid:       { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: '#F8FAFC', borderRadius: 10, padding: 12, gap: 14 },
  infoBox:        { width: '45%' },
  infoLabel:      { color: '#475569', fontSize: 10, fontWeight: '700', marginBottom: 3 },
  infoVal:        { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  paramTitle:     { color: '#475569', fontSize: 11, fontWeight: '700', marginTop: 16, marginBottom: 6, textTransform: 'uppercase' },
  paramRow:       { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#F8FAFC' },
  paramName:      { flex: 1, color: '#94A3B8', fontSize: 12 },
  paramValue:     { color: '#0F172A', fontSize: 13, fontWeight: '600', marginRight: 8 },
  paramRef:       { color: '#475569', fontSize: 10, width: 60, textAlign: 'right' },
  pdfBtn:         { backgroundColor: '#F97316', padding: 13, borderRadius: 10, alignItems: 'center', marginTop: 16 },
  pdfBtnText:     { color: '#fff', fontSize: 13, fontWeight: '700' },
  combineBtn:     { backgroundColor: '#6366F115', borderWidth: 1, borderColor: '#6366f1' },
  combineBtnText: { color: '#6366f1', fontSize: 13, fontWeight: '700' },
  pdfBtnDisabled: { backgroundColor: '#CBD5E1' },
  attEmpty:       { color: '#94A3B8', fontSize: 12, marginBottom: 8 },
  attRow:         { backgroundColor: '#F8FAFC', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8, borderWidth: 1, borderColor: '#E2E8F0' },
  attName:        { color: '#3B82F6', fontSize: 13, fontWeight: '600' },
});
