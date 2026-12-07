import { authHeader, API_BASE, getToken, getUser } from '../../../src/utils/auth';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator,
  RefreshControl, Modal, ScrollView, TextInput, Alert, Switch,
} from 'react-native';
import MergedEditor from '../../components/MergedEditor';

// With / Without Header choice for a report PDF (Without = for letterhead paper)
const askHeader = (go: (withHeader: boolean) => void) => Alert.alert('Report layout', 'Choose a layout for the report.', [
  { text: 'With Header', onPress: () => go(true) },
  { text: 'Without Header (for letterhead paper)', onPress: () => go(false) },
  { text: 'Cancel', style: 'cancel' },
]);


interface PendingReport {
  id: number; barcode: string; patient_name: string; age?: number | null; gender?: string;
  status: string; needs_history: boolean; assigned_doctor_id?: number | null;
  organization_id?: number | null; created_at: string; accession_numbers?: string[]; test_names?: string[];
}
interface Param { name: string; value: number | string; unit?: string; ref_min?: number; ref_max?: number; flag?: string; param?: string; calculated?: boolean; flag_manual?: boolean; added?: boolean;
  // report-view rows carry the sub-group heading they sit under (printed once)
  // and, for age/sex-banded tests, the range as text instead of min–max.
  heading?: string | null; ref_text?: string | null; }
interface ResultItem { id: number; test_name: string; status: string; created_at: string; accession_number?: string; note?: string | null; parsed_data?: { protocol?: string; parameters?: Param[] }; }
interface HistoryTrail { id: number; asked_for: string[]; note?: string | null; status: string; answer?: string | null; answer_checklist?: string[]; created_at: string; answered_at?: string | null; }
/** One billed test, with its own sign-off state. */
interface BilledTest { test_id: number | null; name: string; status: string; accession_number?: string | null; }
/** One block of the report as it prints — the unit the doctor signs. */
interface Panel { title: string; accession?: string | null; test_id?: number | null; result_ids: number[]; parameters: Param[]; }
interface ReportDetail extends PendingReport {
  doctor_name?: string; clinical_history?: string; history_checklist?: Record<string, boolean>;
  validated_by?: number; validated_at?: string;
  results?: ResultItem[]; tests?: BilledTest[]; open_history_request?: any; history_trail?: HistoryTrail[];
}

// Same checklist keys used on the lab side's History Needed screen — keep in sync.
const CHECKLIST_LABELS: Record<string, string> = {
  diabetic: 'Diabetic?', fasting_sample: 'Fasting sample?', on_medication: 'On medication?',
  hypertension: 'Hypertension?', pregnant: 'Pregnant?',
};

const FLAG_COLOR: Record<string, string> = { H: '#EF4444', L: '#3B82F6' };
const POLL_MS = 8000;

// Admins can look at every report, but only a doctor validates — their
// signature is what goes on it.
const isAdminUser = ['super_admin', 'lab_admin'].includes(String(getUser()?.role ?? '').toLowerCase());

// A block's own identity. A tube with a single test has no test id to tell its
// block apart, so the accession and the title carry it.
const pnKey = (pn: Panel, i: number) => `${pn.accession || 'p'}|${pn.test_id ?? pn.title ?? i}`;

const fmtDate = (iso?: string | null) => iso ? new Date(iso).toLocaleString('en-IN', {
  day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
}) : '—';

export default function ReportValidate() {
  const [items, setItems]           = useState<PendingReport[]>([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  // Review modal
  const [sel, setSel]                       = useState<ReportDetail | null>(null);
  const [selLoading, setSelLoading]         = useState(false);
  const [panel, setPanel]                   = useState<'review' | 'history'>('review');
  const [validating, setValidating]         = useState(false);
  const [sendingHistory, setSendingHistory] = useState(false);
  const [checklist, setChecklist]           = useState<Record<string, boolean>>({});
  const [note, setNote]                     = useState('');
  const [pdfLoading, setPdfLoading]         = useState<number | null>(null);

  // One block per billed test, the way the report prints, so the doctor can
  // sign off creatinine without waiting on the sodium that needs more history.
  const [panels, setPanels]       = useState<Panel[] | null>(null);  // null = loading
  const [editKey, setEditKey]     = useState<string | null>(null);   // which block is open for editing
  const [mhTest, setMhTest]       = useState<{ test_id: number | null; name: string } | null>(null);
  const [panelTick, setPanelTick] = useState(0);                     // bump to reload after a save

  const fetchPending = useCallback(async () => {
    try {
      const res  = await fetch(`${API_BASE}/api/reports/pending`, { headers: authHeader() });
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch (e) { console.error(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);

  // Auto-refresh the list every few seconds while this screen is mounted
  useEffect(() => {
    fetchPending();
    timer.current = setInterval(fetchPending, POLL_MS);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [fetchPending]);

  const onRefresh = () => { setRefreshing(true); fetchPending(); };

  const openReview = async (id: number) => {
    setSelLoading(true); setPanel('review'); setChecklist({}); setNote(''); setSel(null);
    setPanels(null); setEditKey(null); setMhTest(null);
    try {
      const res  = await fetch(`${API_BASE}/api/reports/${id}`, { headers: authHeader() });
      const data = await res.json();
      if (!res.ok) { Alert.alert('Error', data.detail ?? 'Could not load report'); return; }
      setSel(data);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSelLoading(false); }
  };

  const closeReview = () => { setSel(null); setPanel('review'); setEditKey(null); setMhTest(null); };

  // The results the report is built from; outsourced ones come as their own
  // attachments, not as pages of this PDF.
  const resultIds = (sel?.results ?? []).filter(r => r.id != null && r.status !== 'outsource').map(r => r.id);
  const idsKey = resultIds.join(',');

  useEffect(() => {
    if (!sel || !idsKey) { setPanels(sel ? [] : null); return; }
    let live = true;
    setPanels(null);
    fetch(`${API_BASE}/api/results/report-view?ids=${idsKey}`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (live) setPanels((d && Array.isArray(d.panels)) ? d.panels : []); })
      .catch(() => { if (live) setPanels([]); });
    return () => { live = false; };
  }, [idsKey, panelTick]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Which billed tests are already signed off — their block shows the badge
  // instead of the buttons.
  const reportedTestIds = new Set((sel?.tests ?? []).filter(t => t.status === 'reported').map(t => t.test_id));

  // Pull the open report again. The editor diffs what the doctor typed against
  // each result's STORED parameters, which it reads from sel.results — so after
  // a save those have to be refreshed, or a second edit of the same test would
  // write the pre-save values back over the first one.
  const reloadDetail = async (): Promise<boolean> => {
    if (!sel) return false;
    try {
      const res = await fetch(`${API_BASE}/api/reports/${sel.id}`, { headers: authHeader() });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data) return false;
      setSel(data); setPanelTick(t => t + 1);
      return true;
    } catch { return false; }
  };

  // Download the report PDF with the auth token → open the share sheet. One
  // test of a shared tube prints on its own; without a test id it is the whole
  // report, exactly as the web's View PDF does it.
  const viewPDF = async (testId: number | null, title: string, tag: number, withHeader: boolean = true) => {
    if (!idsKey) { Alert.alert('Report', 'Nothing to show yet'); return; }
    setPdfLoading(tag);
    try {
      const tok = getToken();
      const safe = String(title || 'Report').replace(/[^A-Za-z0-9]+/g, '_').slice(0, 40);
      const fileUri = FileSystem.cacheDirectory + `Report_${sel?.barcode ?? ''}_${safe}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/combined-pdf?ids=${idsKey}&with_header=${withHeader}`
          + (testId != null ? `&test_id=${testId}` : ''),
        fileUri, { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Report not accessible'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: title || `Report ${sel?.barcode ?? ''}` });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setPdfLoading(null); }
  };

  // Signs off ONE billed test, or — with no test id — everything still open on
  // the report. Sending the test ids matters for more than tidiness: the server
  // refuses a whole-report validate while any history request is open, so
  // without them one sodium waiting on history would keep the doctor from
  // signing anything at all on that tube.
  const validateReport = async (testId: number | null = null) => {
    if (!sel) return;
    setValidating(true);
    try {
      const res  = await fetch(`${API_BASE}/api/reports/${sel.id}/validate`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ test_ids: testId != null ? [testId] : [] }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (testId != null) {
          // One test signed leaves the rest of the report to go through, so the
          // sheet stays open on the reloaded report instead of sending the
          // doctor back to the list to find the same patient again.
          Alert.alert('✅ Validated', 'Test validated.');
          if (!(await reloadDetail())) closeReview();
        } else {
          Alert.alert('✅ Validated', 'Report has been validated and sent for reporting.');
          closeReview();
        }
        fetchPending();
      } else {
        Alert.alert('Error', data.detail ?? 'Could not validate report');
      }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setValidating(false); }
  };

  const toggleCheck = (key: string) => setChecklist(c => ({ ...c, [key]: !c[key] }));

  const sendHistoryRequest = async () => {
    if (!sel) return;
    const checked = Object.fromEntries(Object.entries(checklist).filter(([, v]) => v));
    if (Object.keys(checked).length === 0 && !note.trim()) {
      Alert.alert('Nothing selected', 'Choose at least one item or add a note'); return;
    }
    setSendingHistory(true);
    try {
      const res  = await fetch(`${API_BASE}/api/reports/${sel.id}/need-history`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        // Naming the test holds only that test; an empty list holds the whole
        // report, the way every request made before per-test holds did.
        body: JSON.stringify({ checklist: checked, note: note.trim() || null,
                               test_ids: mhTest && mhTest.test_id != null ? [mhTest.test_id] : [] }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        // Mirrors the web behaviour: patients under a franchise get a WhatsApp
        // notification (org_notified), patients under a branch only get the
        // lab notification bell.
        Alert.alert('✅ Request sent', (mhTest ? `${mhTest.name} is held. ` : '')
          + (data.org_notified
            ? 'The franchise has been notified via WhatsApp.'
            : 'The lab has been notified.'));
        closeReview();
        fetchPending();
      } else {
        Alert.alert('Error', data.detail ?? 'Could not send request');
      }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSendingHistory(false); }
  };

  const renderItem = ({ item }: { item: PendingReport }) => (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <Text style={styles.barcode}>{item.barcode}{item.accession_numbers && item.accession_numbers.length > 0 ? ` · ${item.accession_numbers.join(', ')}` : ''}</Text>
        <View style={styles.statusBadge}><Text style={styles.statusText}>{item.status}</Text></View>
      </View>
      <Text style={styles.patientName}>{item.patient_name}</Text>
      {!!item.test_names?.length && <Text style={[styles.meta, { color: '#334155', fontWeight: '600' }]}>🧪 {item.test_names.join(', ')}</Text>}
      <Text style={styles.meta}>{item.age ?? '—'} / {item.gender ?? '—'}  ·  Registered {fmtDate(item.created_at)}</Text>
      {item.needs_history && <Text style={styles.historyFlag}>📜 History requested</Text>}
      <TouchableOpacity style={styles.reviewBtn} onPress={() => openReview(item.id)}>
        <Text style={styles.reviewBtnText}>Review</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={styles.container}>
      <FlatList
        data={items}
        keyExtractor={(it) => it.id.toString()}
        renderItem={renderItem}
        contentContainerStyle={{ padding: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" />}
        ListHeaderComponent={!loading ? (
          <Text style={styles.headerCount}>{items.length} report{items.length !== 1 ? 's' : ''} awaiting your validation</Text>
        ) : null}
        ListEmptyComponent={loading ? (
          <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} />
        ) : (
          <View style={styles.empty}><Text style={styles.emptyIcon}>🩺</Text><Text style={styles.emptyText}>No reports awaiting validation</Text></View>
        )}
      />

      {/* Review / Need-more-history modal */}
      <Modal visible={!!sel || selLoading} transparent animationType="slide" onRequestClose={closeReview}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            {selLoading || !sel ? (
              <ActivityIndicator color="#17B9A1" size="large" style={{ marginVertical: 40 }} />
            ) : panel === 'review' ? (
              <ScrollView style={{ maxHeight: 520 }} showsVerticalScrollIndicator={false}>
                <Text style={styles.modalTitle}>{sel.patient_name}</Text>
                <Text style={styles.modalSub}>{sel.barcode} · {sel.age ?? '—'} / {sel.gender ?? '—'}</Text>

                {/* History request trail */}
                {(sel.history_trail ?? []).length > 0 && (
                  <View style={{ marginTop: 16 }}>
                    {sel.history_trail!.map(h => (
                      <View key={h.id} style={styles.trailRow}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={styles.trailLabel}>{h.asked_for.map(k => CHECKLIST_LABELS[k] ?? k).join(', ')}</Text>
                          {!!h.answer && <Text style={styles.trailAnswer} numberOfLines={2}>"{h.answer}"</Text>}
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <View style={[styles.trailBadge, h.status === 'answered' ? styles.trailBadgeAnswered : styles.trailBadgePending]}>
                            <Text style={styles.trailBadgeText}>{h.status.toUpperCase()}</Text>
                          </View>
                          <Text style={styles.trailDate}>{fmtDate(h.created_at)}</Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}

                {/* Results */}
                <Text style={styles.sectionLabel}>Results</Text>
                {panels === null && <ActivityIndicator color="#17B9A1" style={{ marginVertical: 14 }} />}
                {panels && panels.length === 0 && (
                  <Text style={{ color: '#475569', fontSize: 13, marginTop: 8 }}>No results yet</Text>
                )}
                {panels && panels.map((pn, pi) => {
                  const key  = pnKey(pn, pi);
                  const done = pn.test_id != null && reportedTestIds.has(pn.test_id);
                  const isEditing = editKey === key;
                  return (
                    <View key={key} style={[styles.resultCard, isEditing && styles.resultCardEditing]}>
                      <View style={styles.resultHeader}>
                        <Text style={styles.resultName} numberOfLines={2}>
                          {pn.title}
                          {pn.accession ? <Text style={styles.accessionTag}>  ·  {pn.accession}</Text> : null}
                        </Text>
                        {done && (
                          <View style={styles.doneBadge}><Text style={styles.doneBadgeText}>✓ VALIDATED</Text></View>
                        )}
                        {!isEditing && (
                          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                            <TouchableOpacity style={styles.editResultBtn} onPress={() => setEditKey(key)}>
                              <Text style={styles.editResultBtnText}>✎ Edit</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={styles.pdfBtn} onPress={() => askHeader(h => viewPDF(pn.test_id ?? null, pn.title, pi, h))} disabled={pdfLoading === pi}>
                              <Text style={styles.pdfBtnText}>{pdfLoading === pi ? 'Loading…' : '📄 PDF'}</Text>
                            </TouchableOpacity>
                            {!isAdminUser && !done && (
                              <TouchableOpacity style={styles.testValidateBtn} onPress={() => validateReport(pn.test_id ?? null)} disabled={validating}>
                                <Text style={styles.testValidateBtnText}>✓ Validate</Text>
                              </TouchableOpacity>
                            )}
                            {!done && (
                              <TouchableOpacity style={styles.testHistoryBtn} disabled={validating}
                                onPress={() => { setMhTest({ test_id: pn.test_id ?? null, name: pn.title }); setChecklist({}); setNote(''); setPanel('history'); }}>
                                <Text style={styles.testHistoryBtnText}>Need History</Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        )}
                      </View>

                      {!isEditing ? (
                        <>
                          <View style={styles.paramHeaderRow}>
                            <Text style={[styles.paramHeaderText, { flex: 1.6 }]}>PARAMETER</Text>
                            <Text style={[styles.paramHeaderText, { flex: 1 }]}>RESULT</Text>
                            <Text style={[styles.paramHeaderText, { flex: 0.8 }]}>UNIT</Text>
                            <Text style={[styles.paramHeaderText, { flex: 1.2 }]}>RANGE</Text>
                            <Text style={[styles.paramHeaderText, { flex: 0.6, textAlign: 'right' }]}>FLAG</Text>
                          </View>
                          {(pn.parameters ?? []).map((p, idx) => (
                            <View key={idx}>
                              {p.heading ? <Text style={styles.paramHeading}>{p.heading}</Text> : null}
                              <View style={styles.paramRow}>
                                <Text style={[styles.paramText, { flex: 1.6, fontWeight: '600', color: '#0F172A' }]}>{p.name}</Text>
                                <Text style={[styles.paramText, { flex: 1 }]}>{String(p.value ?? '—')}</Text>
                                <Text style={[styles.paramText, { flex: 0.8 }]}>{p.unit ?? '—'}</Text>
                                <Text style={[styles.paramText, { flex: 1.2 }]}>
                                  {p.ref_text ? String(p.ref_text).split('\n')[0] : `${p.ref_min ?? '—'}–${p.ref_max ?? '—'}`}
                                </Text>
                                <Text style={[styles.paramText, { flex: 0.6, textAlign: 'right', color: FLAG_COLOR[p.flag ?? ''] ?? '#94A3B8', fontWeight: '700' }]}>{p.flag ?? '—'}</Text>
                              </View>
                            </View>
                          ))}
                          {(pn.parameters ?? []).length === 0 && (
                            <Text style={{ color: '#475569', fontSize: 12, marginTop: 6 }}>No parsed parameters</Text>
                          )}
                        </>
                      ) : (
                        <View style={{ marginTop: 4 }}>
                          {/* Which test is being edited, and which Save covers it —
                              on a phone the editor fills the screen, so without
                              this the doctor cannot tell what the Save applies to. */}
                          <View style={styles.editingBar}>
                            <View style={styles.editingTag}><Text style={styles.editingTagText}>✎ EDITING</Text></View>
                            <Text style={styles.editingWhat} numberOfLines={1}>{pn.title}</Text>
                          </View>
                          <Text style={styles.editingHint}>Save below applies to this test only</Text>
                          <MergedEditor ids={pn.result_ids} results={sel.results ?? []}
                            noteResultId={pn.result_ids[0]} onlyTestId={pn.test_id ?? null}
                            maxHeight={340}
                            onSaved={() => { setEditKey(null); reloadDetail(); }}
                            onCancel={() => setEditKey(null)} />
                        </View>
                      )}
                    </View>
                  );
                })}

                <View style={{ height: 12 }} />
              </ScrollView>
            ) : (
              <ScrollView style={{ maxHeight: 520 }} showsVerticalScrollIndicator={false}>
                <Text style={styles.modalTitle}>
                  Request more history{mhTest ? ` — ${mhTest.name}` : ' — whole report'}
                </Text>
                <Text style={styles.mhScope}>
                  {mhTest ? 'Only this test is held. The rest can still be validated and sent.'
                          : 'Every test on this report is held until the history comes back.'}
                </Text>
                <View style={styles.checklistGrid}>
                  {Object.entries(CHECKLIST_LABELS).map(([key, label]) => (
                    <TouchableOpacity key={key} style={styles.checkRow} onPress={() => toggleCheck(key)} activeOpacity={0.7}>
                      <Switch value={!!checklist[key]} onValueChange={() => toggleCheck(key)}
                        trackColor={{ false: '#E2E8F0', true: '#F59E0B' }} thumbColor="#fff" />
                      <Text style={styles.checkLabel}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.fieldLabel}>Note (optional)</Text>
                <TextInput style={styles.noteInput} value={note} onChangeText={setNote}
                  placeholder="e.g. Confirm last meal time and any thyroid medication" placeholderTextColor="#475569"
                  multiline numberOfLines={3} textAlignVertical="top" />
                <View style={{ height: 8 }} />
              </ScrollView>
            )}

            {!selLoading && sel && (
              <View style={styles.btnRow}>
                {panel === 'review' ? (
                  <>
                    {!isAdminUser && (
                      <TouchableOpacity style={[styles.validateBtn, validating && { opacity: 0.7 }]} onPress={() => validateReport(null)} disabled={validating}>
                        {validating ? <ActivityIndicator color="#fff" /> : <Text style={styles.validateBtnText}>✓ Validate Everything Left</Text>}
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity style={styles.historyBtn} disabled={validating}
                      onPress={() => { setMhTest(null); setChecklist({}); setNote(''); setPanel('history'); }}>
                      <Text style={styles.historyBtnText}>Need History (whole report)</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <TouchableOpacity style={styles.backBtn} onPress={() => { setMhTest(null); setPanel('review'); }} disabled={sendingHistory}>
                      <Text style={styles.backBtnText}>Back</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.sendBtn, sendingHistory && { opacity: 0.7 }]} onPress={sendHistoryRequest} disabled={sendingHistory}>
                      {sendingHistory ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendBtnText}>Send Request + Notify Org</Text>}
                    </TouchableOpacity>
                  </>
                )}
              </View>
            )}

            {!selLoading && sel && (
              <TouchableOpacity style={styles.closeBtn} onPress={closeReview}>
                <Text style={styles.closeBtnText}>Close</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#F8FAFC' },
  headerCount:     { color: '#64748B', fontSize: 13, marginBottom: 10 },
  card:            { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  cardTop:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  barcode:         { color: '#17B9A1', fontSize: 12, fontWeight: '700', letterSpacing: 0.3 },
  statusBadge:     { backgroundColor: '#F9731633', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  statusText:      { color: '#F97316', fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },
  patientName:     { color: '#0F172A', fontSize: 15, fontWeight: 'bold', marginTop: 8 },
  meta:            { color: '#64748B', fontSize: 12, marginTop: 4 },
  historyFlag:     { color: '#F59E0B', fontSize: 11, fontWeight: '600', marginTop: 6 },
  reviewBtn:       { backgroundColor: '#8B5CF6', borderRadius: 8, paddingVertical: 10, alignItems: 'center', marginTop: 12 },
  reviewBtnText:   { color: '#fff', fontWeight: '700', fontSize: 13 },
  empty:           { alignItems: 'center', marginTop: 60 },
  emptyIcon:       { fontSize: 48 },
  emptyText:       { color: '#475569', fontSize: 16, marginTop: 12 },
  overlay:         { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:        { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 28 },
  modalTitle:      { color: '#0F172A', fontSize: 18, fontWeight: 'bold' },
  modalSub:        { color: '#64748B', fontSize: 12, marginTop: 3 },
  sectionLabel:    { color: '#94A3B8', fontSize: 13, fontWeight: '700', marginTop: 18, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.4 },
  trailRow:        { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: '#F8FAFC', borderRadius: 10, padding: 10, marginBottom: 6 },
  trailLabel:      { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  trailAnswer:     { color: '#64748B', fontSize: 11, marginTop: 3, fontStyle: 'italic' },
  trailBadge:      { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  trailBadgeAnswered: { backgroundColor: '#10B98133' },
  trailBadgePending:  { backgroundColor: '#F59E0B33' },
  trailBadgeText:  { fontSize: 9, fontWeight: '700', color: '#10B981' },
  trailDate:       { color: '#475569', fontSize: 10, marginTop: 4 },
  resultCard:      { backgroundColor: '#F8FAFC', borderRadius: 10, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  resultCardEditing: { borderColor: '#17B9A1', borderWidth: 1.5, backgroundColor: '#17B9A108' },
  resultHeader:    { marginBottom: 8 },
  resultName:      { color: '#0F172A', fontSize: 14, fontWeight: '700', marginBottom: 8 },
  accessionTag:    { color: '#F97316', fontSize: 12, fontWeight: '600' },
  editResultBtn:   { backgroundColor: '#17B9A115', borderWidth: 1, borderColor: '#17B9A1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center' },
  editResultBtnText: { color: '#17B9A1', fontSize: 12, fontWeight: '700' },
  pdfBtn:          { backgroundColor: '#1E40AF', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  pdfBtnText:      { color: '#fff', fontSize: 12, fontWeight: '700' },
  doneBadge:       { alignSelf: 'flex-start', backgroundColor: 'rgba(22,163,74,0.1)', borderWidth: 1, borderColor: 'rgba(22,163,74,0.3)', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2, marginBottom: 8 },
  doneBadgeText:   { color: '#16A34A', fontSize: 9.5, fontWeight: '800', letterSpacing: 0.3 },
  testValidateBtn:     { backgroundColor: '#16A34A', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center' },
  testValidateBtnText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  testHistoryBtn:      { backgroundColor: '#FFFFFF', borderWidth: 1.5, borderColor: '#F59E0B', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, justifyContent: 'center' },
  testHistoryBtnText:  { color: '#B45309', fontSize: 12, fontWeight: '800' },
  editingBar:      { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 3 },
  editingTag:      { backgroundColor: 'rgba(249,115,22,0.12)', borderWidth: 1, borderColor: 'rgba(249,115,22,0.3)', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 2 },
  editingTagText:  { color: '#C2410C', fontSize: 9.5, fontWeight: '800', letterSpacing: 0.4 },
  editingWhat:     { color: '#0F172A', fontSize: 13, fontWeight: '800', flexShrink: 1 },
  editingHint:     { color: '#8892A4', fontSize: 11, marginBottom: 8 },
  mhScope:         { color: '#92400E', fontSize: 12, marginTop: 6 },
  paramHeading:    { color: '#475569', fontSize: 10.5, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 8, marginBottom: 2 },
  paramHeaderRow:  { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#E2E8F0', paddingBottom: 6, marginTop: 4 },
  paramHeaderText: { color: '#475569', fontSize: 9, fontWeight: '700' },
  paramRow:        { flexDirection: 'row', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  paramText:       { color: '#94A3B8', fontSize: 12 },
  checklistGrid:   { flexDirection: 'row', flexWrap: 'wrap', marginTop: 14 },
  checkRow:        { flexDirection: 'row', alignItems: 'center', width: '50%', marginBottom: 12, paddingRight: 8 },
  checkLabel:      { color: '#0F172A', fontSize: 13, marginLeft: 8, flexShrink: 1 },

  // Parameter editing now lives in MergedEditor, which carries its own styles —
  // the same component the lab's Results screen uses, so both look alike.
  fieldLabel:      { color: '#94A3B8', fontSize: 12, fontWeight: '600', marginBottom: 6, marginTop: 6 },
  noteInput:       { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0', minHeight: 70 },
  btnRow:          { flexDirection: 'row', gap: 10, marginTop: 18 },
  validateBtn:     { flex: 1.3, backgroundColor: '#10B981', padding: 14, borderRadius: 10, alignItems: 'center' },
  validateBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  historyBtn:      { flex: 1, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#F59E0B', padding: 14, borderRadius: 10, alignItems: 'center' },
  historyBtnText:  { color: '#F59E0B', fontWeight: '700', fontSize: 12.5 },
  backBtn:         { flex: 0.7, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', padding: 14, borderRadius: 10, alignItems: 'center' },
  backBtnText:     { color: '#94A3B8', fontWeight: '600', fontSize: 13 },
  sendBtn:         { flex: 1.6, backgroundColor: '#F59E0B', padding: 14, borderRadius: 10, alignItems: 'center' },
  sendBtnText:     { color: '#fff', fontWeight: '700', fontSize: 12.5 },
  closeBtn:        { marginTop: 10, padding: 10, alignItems: 'center' },
  closeBtnText:    { color: '#475569', fontSize: 12 },
});
