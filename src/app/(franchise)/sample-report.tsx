import { authHeader, API_BASE, getToken } from '../../../src/utils/auth';
import { router } from 'expo-router';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity, StyleSheet,
  ActivityIndicator, RefreshControl, Modal, ScrollView, Platform, Alert,
} from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { todayStr } from '../../components/DepartmentFilter';
import { TestStage, TestSummary } from '../../components/TestStage';

const inr = (n: number) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const when = (d?: string) => d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

// Tests an admin took off the bill. A deleted group is one entry, members listed under it.
const deletedEntries = (list: any[] = []) => {
  const out: any[] = []; const byPkg: Record<string, any> = {};
  list.forEach(d => {
    if (d.package_id) {
      const k = `${d.bill_no}:${d.package_id}`;
      if (!byPkg[k]) { byPkg[k] = { ...d, name: d.package_name || 'Group', price: 0, members: [] }; out.push(byPkg[k]); }
      byPkg[k].price += Number(d.price) || 0;
      byPkg[k].members.push(d.test_name);
    } else out.push({ ...d, name: d.test_name });
  });
  return out;
};

// Stage colours now live in components/TestStage, so the web and the app
// cannot drift apart on what "Received" looks like.

const STATUS_OPTIONS = ['', 'dispatched', 'received', 'tested', 'validated', 'reported'];

function toYMD(d: Date) {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}

function fmtDate(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    + ', ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

export default function SampleReport() {
  const [rows, setRows]         = useState<any[]>([]);
  const [kpis, setKpis]         = useState<{ patients: number; billed: number; collected: number; balance: number } | null>(null);
  const [loading, setLoading]   = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filters — no franchise picker here, this portal is already scoped to
  // the logged-in franchise on the backend.
  // The franchise id is still resolved and sent as a filter, but it is no
  // longer what keeps this portal to its own patients: /api/reports2/
  // sample-details now pins a franchise login to its own rows in the query,
  // so the param only narrows what is already scoped.
  const [franchiseId, setFranchiseId] = useState<number | null>(null);
  const [barcode, setBarcode]   = useState('');
  const [patientName, setPatientName] = useState('');
  const [status, setStatus]     = useState('');
  const [showStatusPicker, setShowStatusPicker] = useState(false);
  const [fromDate, setFromDate] = useState(todayStr());   // opens on today's samples
  const [toDate, setToDate]     = useState(todayStr());
  const [showFromPicker, setShowFromPicker] = useState(false);
  const [showToPicker, setShowToPicker]     = useState(false);

  // Detail
  const [sel, setSel]           = useState<any>(null);
  const [tab, setTab]           = useState<'tests' | 'payments' | 'history'>('tests');
  const [pdfLoading, setPdfLoading] = useState<number | 'all' | null>(null);

  // Credit gate. The server marks a row locked when this franchise is over its
  // credit limit; the row still opens and the tests, payments and history can
  // all be read, but no report leaves until the outstanding is settled — the
  // same rule the web Download Report page applies.
  const showLockedAlert = () => {
    Alert.alert(
      '🔒 Report Locked',
      'This report is locked because your outstanding balance has crossed the credit limit. Clear the due amount to download the PDF.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Manage Credit →', onPress: () => router.push('/(franchise)/manage-credit' as any) },
      ]
    );
  };

  const LockedPdfBtn = () => (
    <TouchableOpacity style={styles.lockedBtn} onPress={showLockedAlert}>
      <Text style={styles.lockedBtnText}>🔒 Locked</Text>
    </TouchableOpacity>
  );

  // Download a single test's report PDF
  const downloadReport = async (resultId: number, testName: string) => {
    if (sel?.locked) { showLockedAlert(); return; }
    setPdfLoading(resultId);
    try {
      const tok = getToken();
      const fileUri = FileSystem.cacheDirectory + `Report_${sel?.barcode}_${resultId}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/${resultId}/pdf`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Report not accessible'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Report — ${testName}` });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setPdfLoading(null); }
  };

  // Download every reported test for this patient as one combined PDF.
  // `withHeader` maps to the backend's ?with_header=true|false — false is for
  // printing on pre-printed letterhead. `perTest` gives each test its own page
  // with its own sign-off and end of report, all bound into the one file. The
  // same four choices the web Download Report offers.
  const downloadAllReports = async (withHeader = true, perTest = false) => {
    if (sel?.locked) { showLockedAlert(); return; }
    const ids = (sel?.tests ?? []).filter((t: any) => t.result_id).map((t: any) => t.result_id);
    if (ids.length === 0) { Alert.alert('No reports yet', 'None of these tests have a report to download.'); return; }
    setPdfLoading('all');
    try {
      const tok = getToken();
      const suffix = `${perTest ? '_PerTest' : ''}${withHeader ? '' : '_noheader'}`;
      const fileUri = FileSystem.cacheDirectory + `Reports_${sel?.barcode}${suffix}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/combined-pdf?ids=${ids.join(',')}&with_header=${withHeader}${perTest ? '&per_test=true' : ''}`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Could not download combined report'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Reports — ${sel?.barcode}` });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setPdfLoading(null); }
  };

  // Mobile's equivalent of the web split-button: an action sheet offering the
  // same layouts. Tapping always asks — more discoverable on touch than a
  // hidden caret. "Page per Test" is only worth offering for more than one.
  const chooseLayoutThenDownloadAll = () => {
    if (sel?.locked) { showLockedAlert(); return; }
    const n = (sel?.tests ?? []).filter((t: any) => t.result_id).length;
    if (n === 0) { Alert.alert('No reports yet', 'None of these tests have a report to download.'); return; }
    const opts: any[] = [
      { text: 'With Header', onPress: () => downloadAllReports(true, false) },
      { text: 'Without Header (for letterhead paper)', onPress: () => downloadAllReports(false, false) },
    ];
    if (n > 1) {
      opts.push({ text: 'Page per Test — With Header', onPress: () => downloadAllReports(true, true) });
      opts.push({ text: 'Page per Test — Without Header', onPress: () => downloadAllReports(false, true) });
    }
    opts.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Download Reports', 'Choose a layout for the report.', opts);
  };

  const fetchData = useCallback(async () => {
    if (!franchiseId) return; // wait until we know our own franchise id
    try {
      const params = new URLSearchParams();
      params.set('franchise_id', String(franchiseId));
      if (barcode.trim())    params.set('barcode', barcode.trim());
      if (patientName.trim()) params.set('patient_name', patientName.trim());
      if (status.trim())     params.set('status', status.trim());
      if (fromDate.trim())   params.set('date_from', fromDate.trim());
      if (toDate.trim())     params.set('date_to', toDate.trim());
      const res  = await fetch(`${API_BASE}/api/reports2/sample-details?${params.toString()}`, { headers: authHeader() });
      const json = await res.json();
      const list = json.rows ?? (Array.isArray(json) ? json : []);
      setRows(list);
      // Derive KPIs
      const billed    = list.reduce((s: number, r: any) => s + (r.billed || 0), 0);
      const collected = list.reduce((s: number, r: any) => s + (r.collected || 0), 0);
      setKpis({ patients: list.length, billed, collected, balance: billed - collected });
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [franchiseId, barcode, patientName, status, fromDate, toDate]);

  // Resolve the logged-in user's own franchise (same pattern as the franchise dashboard)
  useEffect(() => {
    fetch(`${API_BASE}/api/admin/franchises`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : [])
      .then(list => { const mine = Array.isArray(list) ? list[0] : null; if (mine) setFranchiseId(mine.id); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (franchiseId) { setLoading(true); fetchData(); }
  }, [franchiseId]); // eslint-disable-line
  const onRefresh = async () => { setRefreshing(true); await fetchData(); setRefreshing(false); };
  const applyFilters = () => { setLoading(true); fetchData(); };

  const openDetail = (row: any) => { setSel(row); setTab('tests'); };

  const renderRow = ({ item: r }: { item: any }) => {
    return (
      <TouchableOpacity style={styles.card} onPress={() => openDetail(r)}>
        <View style={styles.cardRow}>
          <Text style={styles.barcode}>📋 {r.barcode}{r.locked ? '  🔒' : ''}</Text>
          {/* the barcode's tests counted by stage, in place of the patient's
              own status — which named none of them on a part-finished sample */}
          <TestSummary tests={r.tests} fallback={r.status} />
        </View>
        <Text style={styles.name}>{r.patient_name}</Text>
        <Text style={styles.meta}>👤 {r.age}y / {r.gender}  ·  🩺 {r.referring_doctor ?? '—'}</Text>
        <Text style={styles.meta}>🏢 {r.franchise} · {r.branch}</Text>
        {(() => { const ds = Array.from(new Set((r.tests ?? []).map((t: any) => t.department).filter(Boolean))); return ds.length ? <Text style={[styles.meta, { color: '#0E7490' }]}>🧬 {ds.join(', ')}</Text> : null; })()}
        {!!r.collected_by && <Text style={[styles.meta, { color: '#0D9488' }]}>🧑‍🔬 {r.collected_by}</Text>}
        <View style={styles.amtRow}>
          <Text style={styles.amtItem}>Billed <Text style={styles.amtVal}>{inr(r.billed)}</Text></Text>
          <Text style={styles.amtItem}>Collected <Text style={[styles.amtVal, { color: '#10B981' }]}>{inr(r.collected)}</Text></Text>
          <Text style={styles.amtItem}>Bal <Text style={[styles.amtVal, { color: r.balance > 0 ? '#EF4444' : '#10B981' }]}>{inr(r.balance)}</Text></Text>
        </View>
        <Text style={[styles.tapHint, r.locked && { color: '#DC2626', fontWeight: '700' }]}>
          {r.tests?.length ?? 0} test(s) · {r.locked ? 'Reports held — credit limit exceeded' : 'Tap for details ›'}
        </Text>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      {/* Filters */}
      <View style={styles.filterCol}>
        <View style={styles.filterBar}>
          <TextInput style={[styles.filterInput, { flex: 1 }]} value={patientName} onChangeText={setPatientName}
            placeholder="Patient name..." placeholderTextColor="#475569" />
        </View>
        <View style={styles.filterBar}>
          <TextInput style={[styles.filterInput, { flex: 2 }]} value={barcode} onChangeText={setBarcode}
            placeholder="Barcode..." placeholderTextColor="#475569" />
          <TouchableOpacity style={[styles.filterInput, { flex: 1.4, justifyContent: 'center' }]} onPress={() => setShowStatusPicker(true)}>
            <Text style={{ color: status ? '#0F172A' : '#475569', fontSize: 13 }}>{status || 'Status'}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.filterBar}>
          <TouchableOpacity style={[styles.filterInput, { flex: 1, justifyContent: 'center' }]} onPress={() => setShowFromPicker(true)}>
            <Text style={{ color: fromDate ? '#0F172A' : '#475569', fontSize: 12 }}>{fromDate || 'From date'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.filterInput, { flex: 1, justifyContent: 'center' }]} onPress={() => setShowToPicker(true)}>
            <Text style={{ color: toDate ? '#0F172A' : '#475569', fontSize: 12 }}>{toDate || 'To date'}</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity style={styles.applyBtnFull} onPress={applyFilters}>
          <Text style={styles.applyBtnText}>Apply Filters</Text>
        </TouchableOpacity>

        {/* Clear filters */}
        {(fromDate !== todayStr() || toDate !== todayStr() || status || barcode || patientName) ? (
          <TouchableOpacity style={styles.clearBtn} onPress={() => {
            setFromDate(todayStr()); setToDate(todayStr()); setStatus(''); setBarcode(''); setPatientName('');
            setTimeout(applyFilters, 100);
          }}>
            <Text style={styles.clearBtnText}>Clear all filters</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Date pickers */}
      {showFromPicker && (
        <DateTimePicker
          value={fromDate ? new Date(fromDate) : new Date()}
          mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => {
            setShowFromPicker(false);
            if (d) setFromDate(toYMD(d));
          }}
        />
      )}
      {showToPicker && (
        <DateTimePicker
          value={toDate ? new Date(toDate) : new Date()}
          mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => {
            setShowToPicker(false);
            if (d) setToDate(toYMD(d));
          }}
        />
      )}

      {/* KPIs */}
      {kpis && (
        <View style={styles.kpiRow}>
          <View style={styles.kpiBox}><Text style={[styles.kpiVal, { color: '#8B5CF6' }]}>{kpis.patients}</Text><Text style={styles.kpiLabel}>Patients</Text></View>
          <View style={styles.kpiBox}><Text style={[styles.kpiVal, { color: '#0F172A' }]}>{inr(kpis.billed)}</Text><Text style={styles.kpiLabel}>Billed</Text></View>
          <View style={styles.kpiBox}><Text style={[styles.kpiVal, { color: '#10B981' }]}>{inr(kpis.collected)}</Text><Text style={styles.kpiLabel}>Collected</Text></View>
          <View style={styles.kpiBox}><Text style={[styles.kpiVal, { color: '#EF4444' }]}>{inr(kpis.balance)}</Text><Text style={styles.kpiLabel}>Balance</Text></View>
        </View>
      )}

      {loading ? <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} /> : (
        <FlatList data={rows} keyExtractor={(r, i) => (r.patient_id ?? i).toString()} renderItem={renderRow}
          contentContainerStyle={{ paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" />}
          ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyIcon}>📄</Text><Text style={styles.emptyText}>No samples found</Text></View>}
        />
      )}

      {/* Status picker */}
      <Modal visible={showStatusPicker} transparent animationType="slide" onRequestClose={() => setShowStatusPicker(false)}>
        <View style={styles.overlay}>
          <View style={styles.pickerBox}>
            <Text style={styles.modalTitle}>Filter by Status</Text>
            {STATUS_OPTIONS.map(s => (
              <TouchableOpacity key={s || 'all'} style={[styles.pickerItem, status === s && styles.pickerItemSel]}
                onPress={() => { setStatus(s); setShowStatusPicker(false); }}>
                <Text style={styles.pickerText}>{s || 'All'}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.modalCancel} onPress={() => setShowStatusPicker(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Detail modal with tabs */}
      <Modal visible={!!sel} transparent animationType="slide" onRequestClose={() => setSel(null)}>
        <View style={styles.overlay}>
          <View style={styles.detailBox}>
            <View style={styles.detailHeader}>
              <View>
                <Text style={styles.detailName}>{sel?.patient_name}</Text>
                <Text style={styles.detailBarcode}>{sel?.barcode} · {sel?.status}</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                {sel?.locked ? (
                  <TouchableOpacity style={styles.lockedBtn} onPress={showLockedAlert}>
                    <Text style={styles.lockedBtnText}>🔒 Locked</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity style={styles.downloadAllBtn} onPress={chooseLayoutThenDownloadAll} disabled={pdfLoading === 'all'}>
                    {pdfLoading === 'all'
                      ? <ActivityIndicator color="#17B9A1" size="small" />
                      : <Text style={styles.downloadAllBtnText}>⬇ Download ({(sel?.tests ?? []).filter((t: any) => t.result_id).length})</Text>}
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setSel(null)}><Text style={styles.closeX}>✕</Text></TouchableOpacity>
              </View>
            </View>

            {/* Credit notice — the tests, payments and history below stay
                readable; only the reports themselves are held back. */}
            {sel?.locked && (
              <TouchableOpacity style={styles.lockNotice} onPress={showLockedAlert}>
                <Text style={styles.lockNoticeTitle}>🔒 Your credit limit is exceeded</Text>
                <Text style={styles.lockNoticeText}>
                  Settle the outstanding from Manage Credit to view or download this report.
                </Text>
              </TouchableOpacity>
            )}

            {/* Tabs */}
            <View style={styles.tabRow}>
              {([['tests', `Tests (${sel?.tests?.length ?? 0}${deletedEntries(sel?.deleted_tests).length ? ` · ${deletedEntries(sel?.deleted_tests).length} deleted` : ''})`], ['payments', `Payments (${sel?.payment_history?.length ?? 0})`], ['history', `History (${sel?.clinical_history?.length ?? 0})`]] as const).map(([key, label]) => (
                <TouchableOpacity key={key} style={[styles.tab, tab === key && styles.tabActive]} onPress={() => setTab(key as any)}>
                  <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <ScrollView style={{ maxHeight: 400 }}>
              {/* Tests — grouped by package so the panel's total price shows
                  once at the group level, not misattributed to one member */}
              {tab === 'tests' && (() => {
                const list = sel?.tests ?? [];
                const groupOrder: string[] = [];
                const groupMap: Record<string, any[]> = {};
                const standalone: any[] = [];
                list.forEach((t: any) => {
                  if (t.package_name) {
                    const key = `${t.bill_no ?? ''}__${t.package_name}`;
                    if (!groupMap[key]) { groupMap[key] = []; groupOrder.push(key); }
                    groupMap[key].push(t);
                  } else {
                    standalone.push(t);
                  }
                });
                return (
                  <>
                    {groupOrder.map(key => {
                      const members = groupMap[key];
                      const groupTotal = members.reduce((s, t) => s + (Number(t.price) || 0), 0);
                      return (
                        <View key={key} style={styles.groupBlock}>
                          <View style={styles.groupHeaderRow}>
                            <Text style={styles.groupHeaderText}>{members[0].package_name} <Text style={styles.grpTag}>GROUP</Text></Text>
                            <Text style={styles.itemPrice}>{inr(groupTotal)}</Text>
                          </View>
                          {members.map((t: any, i: number) => (
                            <View key={i} style={styles.groupMemberRow}>
                              <View style={{ flex: 1 }}>
                                <Text style={styles.itemMain}>• {t.test_name}</Text>
                                <Text style={styles.itemSub}>{t.doctor ?? 'No doctor'}{t.department ? ` · ${t.department}` : ''} · {t.bill_no ?? '—'}</Text>
                                <View style={{ marginTop: 3 }}><TestStage status={t.test_status} /></View>
                              </View>
                              {sel?.locked ? <LockedPdfBtn /> : t.result_id ? (
                                <TouchableOpacity style={styles.reportPdfBtn} onPress={() => downloadReport(t.result_id, t.test_name)} disabled={pdfLoading === t.result_id}>
                                  {pdfLoading === t.result_id
                                    ? <ActivityIndicator color="#F97316" size="small" />
                                    : <Text style={styles.reportPdfBtnText}>📄 Report PDF</Text>}
                                </TouchableOpacity>
                              ) : (
                                <Text style={styles.itemReport}>No report</Text>
                              )}
                            </View>
                          ))}
                        </View>
                      );
                    })}
                    {standalone.map((t: any, i: number) => (
                      <View key={i} style={styles.detailItem}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.itemMain}>{t.test_name}</Text>
                          <Text style={styles.itemSub}>{t.doctor ?? 'No doctor'}{t.department ? ` · ${t.department}` : ''} · {t.bill_no ?? '—'}</Text>
                          <View style={{ marginTop: 3 }}><TestStage status={t.test_status} /></View>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.itemPrice}>{inr(t.price)}</Text>
                          {sel?.locked ? <LockedPdfBtn /> : t.result_id ? (
                            <TouchableOpacity style={styles.reportPdfBtn} onPress={() => downloadReport(t.result_id, t.test_name)} disabled={pdfLoading === t.result_id}>
                              {pdfLoading === t.result_id
                                ? <ActivityIndicator color="#F97316" size="small" />
                                : <Text style={styles.reportPdfBtnText}>📄 Report PDF</Text>}
                            </TouchableOpacity>
                          ) : (
                            <Text style={styles.itemReport}>No report</Text>
                          )}
                        </View>
                      </View>
                    ))}
                    {deletedEntries(sel?.deleted_tests).length > 0 && (
                      <View style={{ marginTop: 12 }}>
                        <Text style={styles.delHead}>DELETED FROM BILL</Text>
                        {deletedEntries(sel?.deleted_tests).map((e: any, i: number) => (
                          <View key={'d' + i} style={styles.delItem}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                <Text style={styles.delName}>{e.name}</Text>
                                {e.package_id ? <Text style={styles.delPill}>GROUP</Text> : null}
                                <Text style={[styles.delPill, { color: '#475569' }]}>DELETED</Text>
                              </View>
                              <Text style={styles.delPrice}>{inr(e.price)}</Text>
                            </View>
                            {e.members ? <Text style={styles.delMembers}>{e.members.join(', ')}</Text> : null}
                            <Text style={styles.delMeta}>
                              {e.bill_no} · {when(e.deleted_at)}{e.deleted_by ? ` · by ${e.deleted_by}` : ''}{e.reason ? ` · “${e.reason}”` : ''}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </>
                );
              })()}

              {/* Payments */}
              {tab === 'payments' && (sel?.payment_history ?? []).length === 0 && <Text style={styles.noData}>No payments</Text>}
              {tab === 'payments' && (sel?.payment_history ?? []).map((p: any, i: number) => (
                <View key={i} style={styles.detailItem}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemMain}>{p.status} · {p.method}</Text>
                    <Text style={styles.itemSub}>{p.bill_no} · {fmtDate(p.at)}</Text>
                    {p.error && <Text style={styles.itemError}>{p.error}</Text>}
                  </View>
                  <Text style={[styles.itemPrice, { color: p.status === 'success' ? '#10B981' : '#EF4444' }]}>{inr(p.amount)}</Text>
                </View>
              ))}

              {/* History */}
              {tab === 'history' && (sel?.clinical_history ?? []).length === 0 && <Text style={styles.noData}>No clinical history</Text>}
              {tab === 'history' && (sel?.clinical_history ?? []).map((h: any, i: number) => (
                <View key={i} style={styles.historyItem}>
                  <View style={styles.historyRow}>
                    {(h.asked_for ?? []).map((a: string, j: number) => (
                      <View key={j} style={styles.askChip}><Text style={styles.askChipText}>{a}</Text></View>
                    ))}
                    <Text style={styles.historyDate}>{fmtDate(h.answered_at ?? h.created_at)}</Text>
                  </View>
                  {h.note && <Text style={styles.historyNote}>Q: {h.note}</Text>}
                  <Text style={styles.historyAnswer}>Answer: {h.answer ?? '—'}</Text>
                  <Text style={[styles.historyStatus, { color: h.status === 'answered' ? '#10B981' : '#F59E0B' }]}>{h.status}</Text>
                </View>
              ))}
            </ScrollView>

            <TouchableOpacity style={styles.closeBtn} onPress={() => setSel(null)}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container:      { flex: 1, backgroundColor: '#F8FAFC' },
  filterCol:      { padding: 12, paddingBottom: 4 },
  filterBar:      { flexDirection: 'row', gap: 6, alignItems: 'center', marginBottom: 6 },
  applyBtnFull:   { backgroundColor: '#17B9A1', padding: 11, borderRadius: 10, alignItems: 'center' },
  clearBtn:       { padding: 8, alignItems: 'center', marginTop: 4 },
  clearBtnText:   { color: '#EF4444', fontSize: 12 },
  filterInput:    { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 10, borderRadius: 10, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0' },
  applyBtn:       { backgroundColor: '#17B9A1', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 },
  applyBtnText:   { color: '#fff', fontWeight: '700', fontSize: 13 },
  kpiRow:         { flexDirection: 'row', paddingHorizontal: 12, gap: 6, marginBottom: 8 },
  kpiBox:         { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 10, padding: 10, alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0' },
  kpiVal:         { fontSize: 14, fontWeight: 'bold' },
  kpiLabel:       { color: '#64748B', fontSize: 10, marginTop: 2 },
  card:           { backgroundColor: '#FFFFFF', marginHorizontal: 12, marginBottom: 10, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  cardRow:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  barcode:        { color: '#64748B', fontSize: 12 },
  badge:          { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1 },
  badgeText:      { fontSize: 11, fontWeight: '700' },
  name:           { color: '#0F172A', fontSize: 15, fontWeight: 'bold', marginBottom: 4 },
  meta:           { color: '#64748B', fontSize: 12, marginBottom: 2 },
  amtRow:         { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: '#F8FAFC', borderRadius: 8, padding: 8, marginTop: 8 },
  amtItem:        { color: '#64748B', fontSize: 11 },
  amtVal:         { color: '#0F172A', fontSize: 12, fontWeight: '700' },
  tapHint:        { color: '#475569', fontSize: 11, marginTop: 8 },
  empty:          { alignItems: 'center', marginTop: 60 },
  emptyIcon:      { fontSize: 48 },
  emptyText:      { color: '#475569', fontSize: 16, marginTop: 12 },
  overlay:        { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  pickerBox:      { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
  modalTitle:     { color: '#0F172A', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pickerItem:     { padding: 14, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E2E8F0' },
  pickerItemSel:  { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  pickerText:     { color: '#0F172A', fontSize: 14 },
  modalCancel:    { marginTop: 8, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  modalCancelText:{ color: '#EF4444', fontWeight: '700' },
  detailBox:      { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 28 },
  detailHeader:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 },
  detailName:     { color: '#0F172A', fontSize: 18, fontWeight: 'bold' },
  detailBarcode:  { color: '#64748B', fontSize: 12, marginTop: 2 },
  closeX:         { color: '#64748B', fontSize: 22 },
  tabRow:         { flexDirection: 'row', backgroundColor: '#F8FAFC', borderRadius: 10, padding: 4, marginBottom: 12 },
  tab:            { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  tabActive:      { backgroundColor: '#17B9A1' },
  tabText:        { color: '#64748B', fontSize: 12, fontWeight: '600' },
  tabTextActive:  { color: '#fff' },
  delHead:        { color: '#94A3B8', fontSize: 10, fontWeight: '700', letterSpacing: 1, marginBottom: 4 },
  delItem:        { backgroundColor: '#64748B0D', paddingVertical: 9, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  delName:        { color: '#64748B', fontSize: 14, fontWeight: '600', textDecorationLine: 'line-through' },
  delPill:        { color: '#64748B', backgroundColor: '#64748B1F', fontSize: 9.5, fontWeight: '800', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 10, overflow: 'hidden' },
  delPrice:       { color: '#94A3B8', fontSize: 13, fontWeight: '700', textDecorationLine: 'line-through' },
  delMembers:     { color: '#94A3B8', fontSize: 11, marginTop: 2, textDecorationLine: 'line-through' },
  delMeta:        { color: '#94A3B8', fontSize: 11, marginTop: 3 },
  detailItem:     { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  itemMain:       { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  itemSub:        { color: '#64748B', fontSize: 11, marginTop: 2 },
  itemError:      { color: '#EF4444', fontSize: 11, marginTop: 2 },
  itemPrice:      { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  itemReport:     { color: '#475569', fontSize: 10, marginTop: 2 },
  reportPdfBtn:   { backgroundColor: '#F9731615', borderWidth: 1, borderColor: '#F97316', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5, marginTop: 4 },
  reportPdfBtnText: { color: '#F97316', fontSize: 11, fontWeight: '700' },
  downloadAllBtn:   { backgroundColor: '#17B9A115', borderWidth: 1, borderColor: '#17B9A1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  downloadAllBtnText: { color: '#17B9A1', fontSize: 11, fontWeight: '700' },
  lockedBtn:        { backgroundColor: '#DC262615', borderWidth: 1, borderColor: '#DC2626', borderRadius: 8,
                      paddingHorizontal: 10, paddingVertical: 6, marginTop: 4 },
  lockedBtnText:    { color: '#DC2626', fontSize: 11, fontWeight: '700' },
  lockNotice:       { backgroundColor: '#DC26260D', borderWidth: 1, borderColor: '#DC262640', borderRadius: 10,
                      padding: 11, marginBottom: 12 },
  lockNoticeTitle:  { color: '#DC2626', fontSize: 13, fontWeight: '800' },
  lockNoticeText:   { color: '#7F1D1D', fontSize: 11.5, marginTop: 3, lineHeight: 17 },
  noData:         { color: '#64748B', textAlign: 'center', paddingVertical: 24 },
  historyItem:    { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  historyRow:     { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 },
  askChip:        { backgroundColor: '#F59E0B22', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  askChipText:    { color: '#F59E0B', fontSize: 11, fontWeight: '600' },
  historyDate:    { color: '#475569', fontSize: 11, marginLeft: 'auto' },
  historyNote:    { color: '#94A3B8', fontSize: 12, marginTop: 2 },
  historyAnswer:  { color: '#0F172A', fontSize: 13, marginTop: 2 },
  historyStatus:  { fontSize: 11, fontWeight: '600', marginTop: 2 },
  closeBtn:       { marginTop: 14, padding: 14, borderRadius: 10, backgroundColor: '#EF444415', borderWidth: 1, borderColor: '#EF4444', alignItems: 'center' },
  closeBtnText:   { color: '#EF4444', fontWeight: '700' },
  groupBlock:       { backgroundColor: '#6366F108', borderLeftWidth: 3, borderLeftColor: '#6366f1', borderRadius: 8, padding: 10, marginBottom: 10 },
  groupHeaderRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  groupHeaderText:  { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  grpTag:           { color: '#6366f1', fontSize: 10, fontWeight: '700' },
  groupMemberRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6, paddingLeft: 8 },
});
