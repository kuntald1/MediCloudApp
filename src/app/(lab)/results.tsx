import { authHeader, API_BASE, getToken, getUser } from '../../../src/utils/auth';
import TestFilter, { splitTestFilter, useTestOptions } from '../../components/TestFilter';
import DepartmentFilter, { useDepartments } from '../../components/DepartmentFilter';
import MergedEditor from '../../components/MergedEditor';
import ReportValueEditor from '../../components/ReportValueEditor';
import { uploadPickedFile } from '../../../src/utils/uploadPickedFile';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, TextInput, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, RefreshControl, Alert, Modal, ScrollView, Platform,
  Animated, Easing,
} from 'react-native';

const STAGES = ['', 'dispatched', 'received', 'tested', 'validated', 'reported'];
const toYMD = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const orgLabel = (o: any) => (o.code && !String(o.name || '').toUpperCase().startsWith(String(o.code).trim().toUpperCase())) ? `${o.code} - ${o.name}` : o.name;

interface Param  { name: string; value: number | string; unit?: string; ref_min?: number; ref_max?: number; flag?: string; param?: string; calculated?: boolean; flag_manual?: boolean; added?: boolean; }
interface Result {
  id: number; barcode: string; patient_name: string; gender?: string | null;
  test_name?: string; billed_test_name?: string | null; test_status?: string | null; status: string; lifecycle_status?: string;
  created_at: string; device_name?: string; accession_number?: string;
  parsed_data?: { parameters?: Param[]; protocol?: string } | null;
  note?: string | null;
  edited?: { at?: string; by?: string; count?: number } | null;   // someone changed it after the analyser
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
// Who may edit a result — the same four roles the web Results page gates its
// Edit button on, and the only ones the backend accepts a save from.
const CAN_EDIT_RESULTS = ['super_admin', 'lab_admin', 'pathologist', 'technician'];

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

const FLAG_OPTIONS = [
  { label: 'Normal', value: '' },
  { label: 'High',   value: 'H' },
  { label: 'Low',    value: 'L' },
];

const fmtDateTime = (iso?: string) => iso ? new Date(iso).toLocaleString('en-IN', {
  day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
}) : '';

// What the server needs for one edited row. `param` (the analyser code) and
// `calculated` (VLDL / lipid ratios) must travel too, or a saved calculated row
// can't be refreshed by Calculate later.
const toPayload = (p: any) => ({
  param: p.param, name: p.name,
  value: isNaN(Number(p.value)) || String(p.value).trim() === '' ? p.value : Number(p.value),
  unit: p.unit, ref_min: p.ref_min, ref_max: p.ref_max, flag: p.flag || undefined,
  flag_manual: p.flag_manual || undefined, calculated: p.calculated || undefined,
  added: p.added || undefined,
});

export default function Results() {
  const [results, setResults]       = useState<Result[]>([]);
  const [loading, setLoading]       = useState(true);
  // the lab's own logo, for the loader — the same one the reports carry
  const [logoUrl, setLogoUrl]       = useState<string | null>(null);
  useEffect(() => {
    fetch(`${API_BASE}/api/report-settings`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        const u = d && d.logo_url ? String(d.logo_url) : '';
        if (u) setLogoUrl(/^https?:/i.test(u) ? u : `${API_BASE}${u.startsWith('/') ? '' : '/'}${u}`);
      })
      .catch(() => {});
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch]         = useState('');
  const [patientName, setPatientName] = useState('');
  // more filters (same set as the web Results page) + the report ZIP
  const [showFilters, setShowFilters] = useState(false);
  const [orgs, setOrgs]             = useState<any[]>([]);
  const [orgId, setOrgId]           = useState<number | null>(null);
  const [orgQuery, setOrgQuery]     = useState('');
  const [patientId, setPatientId]   = useState('');
  // The list opens on today's work — a lab looks at what came in today far more
  // often than at everything ever run.
  const TODAY = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const [testPick, setTestPick]     = useState('');   // "t:<id>" or "p:<id>" — see components/TestFilter
  const testOptions                 = useTestOptions();
  const [deptPick, setDeptPick]       = useState('');   // department id
  const depts                       = useDepartments();
  const [fromDate, setFromDate]     = useState(TODAY);
  const [toDate, setToDate]         = useState(TODAY);
  const [stage, setStage]           = useState('');
  // "Saved by hand": the list opens on the tests nobody has confirmed yet (same as the web page)
  const [editedFilter, setEditedFilter] = useState<'' | 'yes' | 'no'>('no');
  const [picker, setPicker]         = useState<'org' | 'stage' | 'from' | 'to' | null>(null);
  const [zipBusy, setZipBusy]       = useState(false);
  const [pdfLoading, setPdfLoading] = useState<number | null>(null);
  const [combineLoading, setCombineLoading] = useState(false);
  // What has already been downloaded on this phone — its card and test rows change
  // colour and say so. Kept while the app is open.
  const [done, setDone] = useState<Record<string, boolean>>({});
  const markDone = (k: string) => setDone(prev => ({ ...prev, [k]: true }));

  // Detail modal
  const [sel, setSel] = useState<Result | null>(null);

  // Outsourced-result attachments. `attachments` = full management list
  // (lab-staff only, powers upload/delete). `attachmentsForDl` = the
  // any-role read-only list — this is what the Download button relies on,
  // per the confirmed contract, so its "empty → disable" check is accurate
  // regardless of role.
  const [attachments, setAttachments]         = useState<Attachment[]>([]);
  const [attachmentsForDl, setAttachmentsForDl] = useState<Attachment[]>([]);
  const [attLoading, setAttLoading]           = useState(false);
  const [attUploading, setAttUploading]       = useState(false);

  // Edit mode (lab admin only — franchise portal has no Edit at all)
  // ---- Edit All: every result now listed, each editable in place ----
  const [editAllOpen, setEditAllOpen] = useState(false);
  const [openRows, setOpenRows]       = useState<Record<number, boolean>>({});
  const canEditResults = CAN_EDIT_RESULTS.includes(String(getUser()?.role ?? '').toLowerCase());
  const editableResults = results.filter(r => r.id != null && !isOutsourced(r) && r.status !== 'outsource');
  const afterRowSaved = (id: number, data: any) => setResults(prev => prev.map(r => r.id === id
    ? { ...r, parsed_data: data.parsed_data ?? r.parsed_data, note: data.note ?? r.note,
        edited: data.parsed_data?.edited ?? r.edited } : r));

  const [editing, setEditing]     = useState(false);
  const [editMerged, setEditMerged] = useState(false);   // editing the whole report-shaped list (MergedEditor)
  const [view, setView]           = useState<any[] | null>(null);   // report-shaped panels for the selected patient
  const [viewTick, setViewTick]   = useState(0);
  const [editSearch, setEditSearch] = useState('');
  const [editParams, setEditParams] = useState<Param[]>([]);
  const [editNote, setEditNote]     = useState('');
  const [saving, setSaving]         = useState(false);

  const filterQuery = () => {
    const qs = new URLSearchParams();
    if (search.trim())      qs.set('barcode', search.trim());
    if (patientName.trim()) qs.set('patient_name', patientName.trim());
    if (orgId)              qs.set('organization_id', String(orgId));
    if (patientId.trim())   qs.set('patient_id', patientId.trim());
    if (fromDate)           qs.set('date_from', fromDate);
    if (toDate)             qs.set('date_to', toDate);
    if (stage)              qs.set('stage', stage);
    Object.entries(splitTestFilter(testPick)).forEach(([k, v]) => qs.set(k, v));
    if (deptPick) qs.set('department_id', deptPick);
    return qs;
  };

  useEffect(() => {
    fetch(`${API_BASE}/api/admin/franchises`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : []).then(d => setOrgs(Array.isArray(d) ? d : [])).catch(() => {});
  }, []);

  // Every finished report in the date range — one PDF per patient — as a ZIP,
  // handed to the share sheet (save to Files / Drive / WhatsApp).
  const downloadZip = async () => {
    if (!fromDate || !toDate) { Alert.alert('Pick dates', 'Choose a From and a To date first.'); return; }
    setZipBusy(true);
    try {
      const qs = filterQuery();
      const uri = (FileSystem.cacheDirectory ?? '') + `Reports_${fromDate}_to_${toDate}.zip`;
      const dl = await FileSystem.downloadAsync(`${API_BASE}/api/results/reports-zip?${qs.toString()}`, uri,
        { headers: { Authorization: `Bearer ${getToken()}` } });
      if (dl.status !== 200) {
        let msg = 'Could not build the ZIP';
        try { const t = await FileSystem.readAsStringAsync(dl.uri); msg = JSON.parse(t).detail || msg; } catch {}
        throw new Error(msg);
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/zip', dialogTitle: 'Reports ZIP' });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) { Alert.alert('Download Zip', String(e?.message || 'Please try again.')); }
    setZipBusy(false);
  };

  const activeFilters = [orgId, patientId.trim(), fromDate, toDate, stage, testPick, deptPick].filter(Boolean).length;
  const clearFilters = () => { setOrgId(null); setPatientId(''); setFromDate(TODAY); setToDate(TODAY); setStage(''); setTestPick(''); setEditedFilter('no'); };

  const fetchResults = useCallback(async () => {
    try {
      const qs = filterQuery();
      const url = qs.toString() ? `${API_BASE}/api/results/?${qs.toString()}` : `${API_BASE}/api/results/`;
      const res  = await fetch(url, { headers: authHeader() });
      const data = await res.json();
      setResults(Array.isArray(data) ? data : data.items ?? []);
    } catch (e) { console.error(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [search, patientName, orgId, patientId, fromDate, toDate, stage, testPick, deptPick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setLoading(true); fetchResults(); }, [fetchResults]);
  const onRefresh = () => { setRefreshing(true); fetchResults(); };

  // One card per patient (barcode), listing every test that patient has; the several analyser
  // transmissions of one test (same accession) share one test row.
  const allGroups = (() => {
    const order: any[] = []; const byKey = new Map<string, any>();
    results.forEach((r, i) => {
      const key = r.barcode ? `${r.patient_name}|${r.barcode}` : `row-${i}`;
      if (!byKey.has(key)) {
        const g = { key, patient_name: r.patient_name, gender: r.gender ?? null, barcode: r.barcode, created_at: r.created_at, rows: [] as Result[], tests: new Map<string, any>() };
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

  // The list the screen draws, narrowed by the Saved-by-hand filter.
  const patientGroups = allGroups
    .map((g: any) => editedFilter
      ? { ...g, tests: g.tests.filter((t: any) => (editedFilter === 'yes') === !!t.edited) }
      : g)
    .filter((g: any) => g.tests.length);

  // How much of a patient's work is already saved by hand. Counted over the
  // WHOLE list, never the filtered one: with "Not saved" showing, a patient
  // with three of five tests done would otherwise read as nothing done.
  const savedProgress: Record<string, { total: number; saved: number; keys: Set<string> }> = (() => {
    const m: Record<string, { total: number; saved: number; keys: Set<string> }> = {};
    allGroups.forEach((g: any) => {
      const live = g.tests.filter((t: any) => t.status !== 'outsource');
      m[g.key] = {
        total: live.length,
        saved: live.filter((t: any) => t.edited).length,
        keys: new Set<string>(live.filter((t: any) => t.edited)
          .map((t: any) => `${t.accession || ''}|${t.test_id ?? ''}`)),
      };
    });
    return m;
  })();

  // Which tests are actually on screen, for the Test / Group picker to offer
  // instead of the whole catalog. Taken from the groups the screen is drawing,
  // so it narrows and widens with every filter applied.
  const testsOnScreen = new Set<string>();
  patientGroups.forEach((g: any) => (g.tests || []).forEach((t: any) => {
    if (t.test_id != null) testsOnScreen.add(`t:${t.test_id}`);
  }));

  // Edit All: the same patient cards, restricted to what can be edited, filtered by the search box
  const editIds = new Set(editableResults.map(r => r.id));
  const editGroups = patientGroups
    .map((g: any) => ({ ...g, rows: g.rows.filter((r: Result) => editIds.has(r.id)),
      tests: g.tests.map((t: any) => ({ ...t, results: t.results.filter((r: Result) => editIds.has(r.id)) })).filter((t: any) => t.results.length) }))
    .filter((g: any) => g.rows.length)
    .filter((g: any) => {
      const q = editSearch.trim().toLowerCase();
      if (!q) return true;
      return String(g.patient_name || '').toLowerCase().includes(q) || String(g.barcode || '').toLowerCase().includes(q)
        || g.rows.some((r: Result) => String(r.accession_number || '').toLowerCase().includes(q));
    });

  // Which of a patient's tests are Reported — locked in the value editor. Read from every
  // row, not the filtered tests: a Reported test already saved by hand is filtered out of
  // `g.tests` but must still stay locked.
  const reportedIdsOf = (rows: Result[]) => [...new Set(rows.flatMap((r: any) => isOutsourced(r) ? [] : ((r.billed_tests || []) as any[])
    .filter(bt => bt.test_id != null && (bt.status || testStatusOf(r)) === 'reported').map(bt => bt.test_id as number)))];

  // Edit All (patients): everyone with a test not yet saved by hand. Fixed when the window opens,
  // so a patient does not vanish from the list the moment their last test is saved.
  // With a Saved-by-hand filter on, Edit All follows the filter rather than its
  // own "not yet saved" rule — picking "Saved by hand: Yes" and then being
  // shown the unsaved ones was the opposite of what was asked for.
  const inEditAll = (t: any) => (editedFilter === '' ? !t.edited : true)
    && t.status !== 'reported' && t.status !== 'outsource';
  const unsavedPatients = patientGroups
    .filter((g: any) => g.tests.some((t: any) => inEditAll(t) && t.results.some((r: Result) => editIds.has(r.id)))
                     || g.rows.some((r: any) => r.id == null && (r.bill_item_ids || []).length))
    .map((g: any) => ({
      key: g.key, name: g.patient_name, gender: g.gender, barcode: g.barcode,
      ids: g.rows.filter((r: Result) => editIds.has(r.id) && !isOutsourced(r)).map((r: Result) => r.id),
      // Every tube still waiting, alongside whatever is already stored. One
      // patient can have both, and saving one tube must not put the others out
      // of reach. Each waiting tube becomes a row of its own when something is
      // typed into it.
      billItemIds: [...new Set(g.rows.filter((r: any) => r.id == null)
                                     .flatMap((r: any) => (r.bill_item_ids || []) as number[]))],
      reportedIds: reportedIdsOf(g.rows),
      // with more than one tube in play, the box at the top names them all
      accession: ([...new Set([
          ...g.rows.filter((r: any) => editIds.has(r.id) && r.id != null && r.accession_number)
                   .map((r: any) => r.accession_number as string),
          ...g.rows.filter((r: any) => r.id == null && r.accession_number)
                   .map((r: any) => r.accession_number as string)])].join(', ')
        || (g.rows.find((r: Result) => r.accession_number) || {} as any).accession_number),
      tests: g.tests.filter(inEditAll).length,
      // which billed tests the filter left standing, so the editor can show
      // only those panels instead of every test on the tube
      testIds: [...new Set(g.tests.filter((t: any) => t.test_id != null).map((t: any) => t.test_id as number))],
      progress: savedProgress[g.key] ?? { total: 0, saved: 0, keys: new Set<string>() },
    }))
    .filter((pt: any) => pt.ids.length || pt.billItemIds.length);
  const [multiEdit, setMultiEdit] = useState<null | { patients: any[]; active: number | null; touched: Record<string, boolean> }>(null);
  const [editPdfOpen, setEditPdfOpen] = useState(false);   // "Edit PDF" on the open report

  // after the value editor saves: show it in the list at once, then read back which tests carry the mark
  const afterValuesSaved = (list: { id: number; updated: any }[]) => {
    list.forEach(({ id, updated }) => {
      afterRowSaved(id, updated);
      if (sel && id === sel.id) setSel(prev => prev ? { ...prev, parsed_data: updated.parsed_data ?? prev.parsed_data, note: updated.note ?? prev.note } : prev);
    });
    setViewTick(t => t + 1);
    // A tube that had no row has one now, so what this sheet was opened on is
    // gone from the list. Closing it is honest; leaving it open would show a
    // report that no longer matches anything.
    if (sel && sel.id == null) { setEditPdfOpen(false); setSel(null); }
    fetchResults();
  };
  const multiSaved = (list: { id: number; updated: any }[]) => {
    afterValuesSaved(list);
    setMultiEdit(prev => (prev && prev.active != null) ? { ...prev, touched: { ...prev.touched, [prev.patients[prev.active]?.key]: true } } : prev);
  };
  const selGroupRows = sel ? results.filter(r => r.barcode === sel.barcode) : [];

  const siblingIds = sel ? results.filter(r => r.id != null && r.barcode === sel.barcode && !isOutsourced(r) && !(r as any).locked).map(r => r.id) : [];
  // The open tube has no result row at all: its bill items are what a save
  // would create one from. Empty for every ordinary result.
  const selBlankItems: number[] = (sel && sel.id == null) ? (((sel as any).bill_item_ids || []) as number[]) : [];
  const siblingKey = siblingIds.join(',');
  // The detail sheet shows what the printed report shows (merged per test, report order and names).
  // Falls back to the plain per-result list if this can't be loaded.
  useEffect(() => {
    setView(null);
    if (!sel || (sel as any).locked || isOutsourced(sel) || !siblingKey) return;
    let live = true;
    fetch(`${API_BASE}/api/results/report-view?ids=${siblingKey}`, { headers: authHeader() })
      .then(r => r.ok ? r.json() : null).then(d => { if (live) setView(d && Array.isArray(d.panels) ? d.panels : null); }).catch(() => {});
    return () => { live = false; };
  }, [sel?.id, siblingKey, sel?.parsed_data, viewTick]);   // eslint-disable-line react-hooks/exhaustive-deps

  const afterMergedSaved = (list: { id: number; updated: any }[]) => {
    list.forEach(({ id, updated }) => {
      afterRowSaved(id, updated);
      if (sel && id === sel.id) setSel(prev => prev ? { ...prev, parsed_data: updated.parsed_data ?? prev.parsed_data, note: updated.note ?? prev.note } : prev);
    });
    setViewTick(t => t + 1);
    setEditing(false); setEditMerged(false);
  };

  const openDetail = (r: Result) => {
    setSel(r); setEditing(false); setEditMerged(false);
    setAttachments([]); setAttachmentsForDl([]);
    if (isOutsourced(r)) fetchAttachmentsForResult(r.id);
  };
  const closeDetail = () => { setSel(null); setEditing(false); setEditMerged(false); };

  const fetchAttachmentsForResult = async (id: number) => {
    setAttLoading(true);
    try {
      // Management list (lab-staff only) — powers upload/delete UI below.
      const mgmtRes = await fetch(`${API_BASE}/api/results/${id}/attachments`, { headers: authHeader() });
      if (mgmtRes.ok) setAttachments(await mgmtRes.json());
      // Any-role read-only list — what the Download button checks/uses.
      const dlRes = await fetch(`${API_BASE}/api/results/attachments-for?ids=${id}`, { headers: authHeader() });
      if (dlRes.ok) setAttachmentsForDl(await dlRes.json());
    } catch (e) { console.error(e); }
    finally { setAttLoading(false); }
  };

  const pickAndUploadAttachment = async () => {
    if (!sel) return;
    const picked = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'],
      multiple: true, copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets?.length) return;
    setAttUploading(true);
    try {
      const tok = getToken();
      for (const asset of picked.assets) {
        const up = await uploadPickedFile(
          `${API_BASE}/api/results/${sel.id}/attachments`,
          asset.uri, asset.name, asset.mimeType || 'application/octet-stream', tok,
        );
        if (!up.ok) Alert.alert('Error', `Could not upload ${asset.name}`);
      }
      fetchAttachmentsForResult(sel.id);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setAttUploading(false); }
  };

  const deleteAttachment = (att: Attachment) => {
    if (!sel) return;
    Alert.alert('Remove Attachment', `Remove "${att.filename}"?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        try {
          const res = await fetch(`${API_BASE}/api/results/${sel.id}/attachments/${att.id}`, { method: 'DELETE', headers: authHeader() });
          if (res.ok) fetchAttachmentsForResult(sel.id);
          else Alert.alert('Error', 'Could not remove attachment');
        } catch (e: any) { Alert.alert('Error', e.message); }
      }},
    ]);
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

  const [calcBusy, setCalcBusy]   = useState(false);
  const [calcDirty, setCalcDirty] = useState(false);   // a value was edited since the last Calculate

  const [addList, setAddList] = useState<Param[] | null>(null);   // rows offered by "+ Add parameter"

  // Declared parameters the form has no row for (manual-entry ones like Myeloid,
  // or a row just removed) come back from the server as blank rows.
  const loadMissing = async (rows: Param[]): Promise<Param[]> => {
    if (!sel) return [];
    try {
      const res = await fetch(`${API_BASE}/api/results/${sel.id}/missing-parameters`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ parameters: rows.map(toPayload) }),
      });
      const data = await res.json().catch(() => ({}));
      return res.ok ? (data.parameters ?? []) : [];
    } catch { return []; }
  };
  // One rule for "this result can be edited right now", so the Edit link and tapping a
  // parameter row can never disagree about who may edit what.
  const canEditSel = !!sel && !editing && canEditResults && !(sel as any).locked
    && sel.status !== 'outsource' && sel.id != null;   // a report with no parameters left can still be opened to add them back

  const startEdit = () => {
    if (!sel) return;
    if (view && view.length > 0) { setEditMerged(true); setEditing(true); return; }
    const base = (sel.parsed_data?.parameters ?? []).map(p => ({ ...p }));
    setEditParams(base);
    setEditNote(sel.note ?? '');
    setCalcDirty(false);
    setAddList(null);
    setEditing(true);
    loadMissing(base).then(extra =>
      setEditParams(prev => [...prev, ...extra.filter(e => !prev.some(p => p.name === e.name))]));
  };
  const cancelEdit = () => { setEditing(false); setEditMerged(false); };
  const removeParam = (i: number) => {
    setEditParams(prev => prev.filter((_, idx) => idx !== i));
    setCalcDirty(true); setAddList(null);
  };
  const openAdd = async () => setAddList(await loadMissing(editParams));
  const addParam = (row: Param) => { setEditParams(prev => [...prev, row]); setAddList(null); };

  const setParamValue = (i: number, v: string) => {
    setCalcDirty(true);
    setEditParams(prev => prev.map((p, idx) => idx === i ? { ...p, value: v } : p));
  };
  const setParamFlag = (i: number, flag: string) =>   // a hand-picked flag survives Calculate
    setEditParams(prev => prev.map((p, idx) => idx === i ? { ...p, flag, flag_manual: true } : p));

  // Recompute VLDL / lipid ratios from the values as typed (nothing is saved until Save).
  const calculate = async () => {
    if (!sel) return;
    setCalcBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/results/${sel.id}/calculate`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ parameters: editParams.map(toPayload) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail ?? 'Calculate failed');
      setEditParams(data.parameters);
      setCalcDirty(false);
    } catch (e: any) { Alert.alert('Calculate', e.message); }
    finally { setCalcBusy(false); }
  };

  const saveEdit = async () => {
    if (!sel) return;
    setSaving(true);
    try {
      const payload = {
        parameters: editParams.map(toPayload),
        note: editNote,
      };
      const res  = await fetch(`${API_BASE}/api/results/${sel.id}`, {
        method: 'PUT',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail ?? 'Could not save changes');
      const merged: Result = {
        ...sel,
        parsed_data: data.parsed_data ?? sel.parsed_data,
        note: data.note ?? editNote,
        edited: data.parsed_data?.edited ?? sel.edited,
      };
      setSel(merged);
      setResults(prev => prev.map(r => r.id === merged.id ? merged : r));
      setEditing(false);
      Alert.alert('✅ Saved', 'Result updated');
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setSaving(false); }
  };

  // Download PDF with auth token → share sheet. `withHeader` maps to the
  // shared backend's ?with_header=true|false — false is for printing on
  // pre-printed letterhead paper (skips logo/address header, footer band,
  // watermark, but preserves the same layout/spacing).
  const viewPDF = async (r: Result, withHeader: boolean) => {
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
      markDone(`r:${r.id}`);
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

  // One billed test on its own, printed from the tube it shares with others.
  // A tube can carry three tests; the ward wants only the one it asked for.
  const downloadOneTest = async (t: any, withHeader: boolean) => {
    const ids = [...new Set((t.results as Result[]).filter(r => !isOutsourced(r)).map(r => r.id))];
    if (!ids.length) { Alert.alert('Download', 'This test has no in-house result to print.'); return; }
    setPdfLoading(ids[0]);
    try {
      const tok = getToken();
      const suffix = withHeader ? '' : '_noheader';
      const safe = String(t.name || 'Test').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Test';
      const fileUri = FileSystem.cacheDirectory + `${safe}_${t.accession || ids[0]}${suffix}.pdf`;
      const only = t.test_id != null ? `&test_id=${t.test_id}` : '';
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/combined-pdf?ids=${ids.join(',')}&with_header=${withHeader}${only}`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Report not accessible'); return; }
      ids.forEach(id => markDone(`r:${id}`));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: safe });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setPdfLoading(null); }
  };

  const chooseHeaderThenDownloadTest = (t: any) => {
    Alert.alert(
      t.name || 'Download test',
      'Print just this test.',
      [
        { text: 'With Header', onPress: () => downloadOneTest(t, true) },
        { text: 'Without Header (for letterhead paper)', onPress: () => downloadOneTest(t, false) },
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
      // 1) Combined report — only if there's at least one in-house test.
      // (The backend already silently drops outsourced ids from this PDF;
      // skipping the call entirely when NONE are in-house avoids downloading
      // an empty/meaningless report.)
      if (inHouseIds.length > 0) {
        const tok = getToken();
        const suffix = withHeader ? '' : '_noheader';
        const fileUri = FileSystem.cacheDirectory + `Reports_${barcode}${perTest ? '_PerTest' : ''}${suffix}.pdf`;
        const dl = await FileSystem.downloadAsync(
          `${API_BASE}/api/results/combined-pdf?ids=${ids.join(',')}&with_header=${withHeader}${perTest ? '&per_test=true' : ''}`, fileUri,
          { headers: { Authorization: `Bearer ${tok}` } }
        );
        if (dl.status === 200) {
          markDone(`b:${barcode}`);
          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Reports ${barcode}` });
          } else { Alert.alert('Saved', dl.uri); }
        } else {
          Alert.alert('Error', 'Could not download combined report');
        }
      }
      // 2) Outsourced attachments among this group — separate files, sequential shares.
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

  const renderGroup = ({ item: g }: { item: any }) => {
    const first = g.rows.find((r: Result) => !(r as any).locked) || g.rows[0];
    const selIn = !!sel && g.rows.some((r: Result) => r.id === sel.id);
    const gDone = !!done[`b:${g.barcode}`];
    return (
      <View style={[styles.card, selIn && { borderColor: '#F9731666' }, gDone && { borderColor: '#6366F1' }]}>
        <TouchableOpacity activeOpacity={0.8} onPress={() => openDetail(first)} style={[styles.gHead, gDone && { backgroundColor: '#EEF2FF' }]}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{initialsOf(g.patient_name)}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name} numberOfLines={1}>{g.patient_name}<SexTag g={g.gender} /></Text>
            <Text style={styles.gCode}>{g.barcode}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.gTime}>{fmtDateTime(g.created_at)}</Text>
            <Text style={styles.gCount}>{g.tests.length} TEST{g.tests.length === 1 ? '' : 'S'}</Text>
            {gDone ? <Text style={styles.doneTag}>✓ DOWNLOADED</Text> : null}
          </View>
        </TouchableOpacity>
        {g.tests.map((t: any, ti: number) => {
          const c = TEST_STATUS_COLOR[t.status] ?? '#94A3B8';
          const tf = t.results.find((r: Result) => !(r as any).locked) || t.results[0];
          const edited = (t as any).edited ? (t.results.find((r: Result) => r.edited)?.edited || {}) : null;
          // the row whose report is open — tinted and labelled, so it is never a
          // guess which test the panel below belongs to
          const tOpen = t.results.some((r: Result) => sel && r.id === sel.id);
          const tDone = gDone || t.results.some((r: Result) => !!done[`r:${r.id}`]);
          return (
            <TouchableOpacity key={t.key} activeOpacity={0.7} onPress={() => openDetail(tf)}
              style={[styles.tRow, ti > 0 && { borderTopWidth: 1, borderTopColor: '#F1F5F9' }, tDone && styles.tRowDone, tOpen && styles.tRowOn]}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text style={[styles.tName, tOpen && styles.tNameOn]}>{t.name || 'Test'}</Text>
                  {tOpen ? <View style={styles.viewingPill}><Text style={styles.viewingText}>VIEWING</Text></View> : null}
                </View>
                {t.accession ? <Text style={styles.tAcc}>{t.accession}</Text> : null}
                {t.department ? <Text style={styles.tDept}>{t.department}</Text> : null}
              </View>
              <View style={{ alignItems: 'flex-end', gap: 4 }}>
                {tDone ? <Text style={styles.doneTag}>✓ DOWNLOADED</Text> : null}
                {edited ? <View style={[styles.badge, { borderColor: '#7C3AED', backgroundColor: '#7C3AED14' }]}><Text style={[styles.badgeText, { color: '#7C3AED' }]}>✎ SAVED</Text></View> : null}
                <View style={[styles.badge, { borderColor: c, backgroundColor: c + '14' }]}>
                  <Text style={[styles.badgeText, { color: c }]}>● {TEST_STATUS_LABEL[t.status] ?? t.status}</Text>
                </View>
              </View>
              {/* this test on its own, with or without the letterhead */}
              <TouchableOpacity style={styles.tPdfBtn} onPress={() => chooseHeaderThenDownloadTest(t)}>
                <Text style={styles.tPdfIcon}>📄</Text>
              </TouchableOpacity>
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchWrap}>
        <TextInput style={styles.search} value={search} onChangeText={setSearch}
          placeholder="🔍  Search by barcode..." placeholderTextColor="#475569"
          onSubmitEditing={fetchResults} returnKeyType="search" />
        <TextInput style={[styles.search, { marginTop: 8 }]} value={patientName} onChangeText={setPatientName}
          placeholder="🔍  Search by patient name..." placeholderTextColor="#475569"
          onSubmitEditing={fetchResults} returnKeyType="search" />

        <View style={styles.savedRow}>
          <Text style={styles.savedLbl}>SAVED BY HAND</Text>
          {([['', 'All'], ['yes', 'Saved'], ['no', 'Not saved']] as const).map(([v, l]) => (
            <TouchableOpacity key={v || 'all'} style={[styles.savedChip, editedFilter === v && styles.savedChipOn]} onPress={() => setEditedFilter(v)}>
              <Text style={[styles.savedChipText, editedFilter === v && { color: '#fff' }]}>{l}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity style={styles.moreBtn} onPress={() => setShowFilters(v => !v)}>
          <Text style={styles.moreText}>{showFilters ? '▾' : '▸'}  More filters & Download Zip{activeFilters ? `  ·  ${activeFilters} on` : ''}</Text>
        </TouchableOpacity>
        {showFilters && (
          <View style={styles.filterBox}>
            <View style={styles.fRow}>
              <TouchableOpacity style={[styles.fInput, { flex: 1 }]} onPress={() => setPicker('org')}>
                <Text style={{ color: orgId ? '#0F172A' : '#64748B', fontSize: 13 }} numberOfLines={1}>
                  {orgId ? orgLabel(orgs.find(o => o.id === orgId) || {}) : 'All organizations'}
                </Text>
              </TouchableOpacity>
            </View>
            <View style={styles.fRow}>
              <TouchableOpacity style={[styles.fInput, { flex: 1 }]} onPress={() => setPicker('from')}>
                <Text style={{ color: fromDate ? '#0F172A' : '#64748B', fontSize: 13 }}>{fromDate || 'From date'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.fInput, { flex: 1 }]} onPress={() => setPicker('to')}>
                <Text style={{ color: toDate ? '#0F172A' : '#64748B', fontSize: 13 }}>{toDate || 'To date'}</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.fRow}>
              <TextInput style={[styles.fInput, { flex: 1 }]} value={patientId} onChangeText={setPatientId}
                placeholder="Patient ID" placeholderTextColor="#64748B" keyboardType="number-pad" />
              <TouchableOpacity style={[styles.fInput, { flex: 1 }]} onPress={() => setPicker('stage')}>
                <Text style={{ color: stage ? '#0F172A' : '#64748B', fontSize: 13, textTransform: 'capitalize' }}>{stage || 'Status: all'}</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.fRow}>
              <View style={{ flex: 1 }}>
                <TestFilter value={testPick} onChange={setTestPick} options={testOptions} available={testsOnScreen} />
              </View>
            </View>
            <View style={styles.fRow}>
              <DepartmentFilter value={deptPick} onChange={setDeptPick} depts={depts} />
            </View>
            <View style={styles.fRow}>
              {activeFilters > 0 && (
                <TouchableOpacity style={styles.clearBtn} onPress={clearFilters}>
                  <Text style={styles.clearText}>Clear</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={[styles.zipBtn, (!fromDate || !toDate) && { opacity: 0.55 }]} onPress={downloadZip} disabled={zipBusy}>
                {zipBusy ? <ActivityIndicator color="#0E7D6B" /> : <Text style={styles.zipText}>🗜️  Download Zip</Text>}
              </TouchableOpacity>
            </View>
            {canEditResults && (
              <View style={styles.fRow}>
                <TouchableOpacity
                  style={[styles.editAllBtn, editableResults.length === 0 && { opacity: 0.5 }]}
                  disabled={editableResults.length === 0}
                  onPress={() => { setOpenRows({}); setEditSearch(''); setEditAllOpen(true); }}>
                  <Text style={styles.editAllText}>✎  Edit All ({editableResults.length})</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.editAllBtn, { borderColor: 'rgba(124,58,237,0.5)' }, unsavedPatients.length === 0 && { opacity: 0.5 }]}
                  disabled={unsavedPatients.length === 0}
                  onPress={() => setMultiEdit({ patients: unsavedPatients, active: null, touched: {} })}>
                  <Text style={[styles.editAllText, { color: '#6D28D9' }]}>✎  Edit All ({unsavedPatients.length})</Text>
                </TouchableOpacity>
              </View>
            )}
            <Text style={styles.fHint}>Download Zip: every finished report between the dates, one PDF per patient.</Text>
          </View>
        )}
      </View>

      {(picker === 'from' || picker === 'to') && (
        <DateTimePicker
          value={(picker === 'from' ? fromDate : toDate) ? new Date(picker === 'from' ? fromDate : toDate) : new Date()}
          mode="date" display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(_e, d) => { const w = picker; setPicker(null); if (d) (w === 'from' ? setFromDate : setToDate)(toYMD(d)); }}
        />
      )}
      <Modal visible={picker === 'org' || picker === 'stage'} transparent animationType="slide" onRequestClose={() => setPicker(null)}>
        <View style={styles.pOverlay}>
          <View style={styles.pBox}>
            <Text style={styles.pTitle}>{picker === 'org' ? 'Organization' : 'Status'}</Text>
            {picker === 'org' && (
              <TextInput style={[styles.fInput, { marginBottom: 8 }]} value={orgQuery} onChangeText={setOrgQuery}
                placeholder="Type code or name…" placeholderTextColor="#64748B" />
            )}
            <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
              {picker === 'org' && (
                <>
                  <TouchableOpacity style={styles.pItem} onPress={() => { setOrgId(null); setPicker(null); setOrgQuery(''); }}>
                    <Text style={styles.pText}>All organizations</Text>
                  </TouchableOpacity>
                  {orgs.map(o => ({ o, l: orgLabel(o) }))
                    .filter(x => !orgQuery.trim() || x.l.toLowerCase().includes(orgQuery.trim().toLowerCase()))
                    .sort((a, b) => a.l.localeCompare(b.l))
                    .map(({ o, l }) => (
                      <TouchableOpacity key={o.id} style={[styles.pItem, orgId === o.id && styles.pItemOn]}
                        onPress={() => { setOrgId(o.id); setPicker(null); setOrgQuery(''); }}>
                        <Text style={styles.pText}>{l}</Text>
                      </TouchableOpacity>
                    ))}
                </>
              )}
              {picker === 'stage' && STAGES.map(s => (
                <TouchableOpacity key={s || 'all'} style={[styles.pItem, stage === s && styles.pItemOn]} onPress={() => { setStage(s); setPicker(null); }}>
                  <Text style={[styles.pText, { textTransform: 'capitalize' }]}>{s || 'All'}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.pCancel} onPress={() => setPicker(null)}>
              <Text style={styles.pCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      {loading ? <LabLoader logoUrl={logoUrl} /> : (
        <FlatList data={patientGroups} keyExtractor={(g: any) => g.key} renderItem={renderGroup}
          contentContainerStyle={{ paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" />}
          ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyIcon}>📋</Text><Text style={styles.emptyText}>No results found</Text></View>}
        />
      )}

      {/* Detail modal — mirrors the web "Lab Report" side panel, with Edit */}
      <Modal visible={!!sel && !editPdfOpen} transparent animationType="slide" onRequestClose={closeDetail}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            {sel && (
              <>
                <View style={styles.modalHeader}>
                  <View>
                    <Text style={styles.modalTitle}>Lab Report</Text>
                    <Text style={styles.modalSub}>Result #{sel.id}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                    {canEditSel && (
                      <TouchableOpacity onPress={startEdit}>
                        <Text style={styles.editLink}>✎ Edit</Text>
                      </TouchableOpacity>
                    )}
                    {((canEditSel && view && view.length > 0) || (canEditResults && selBlankItems.length > 0)) && (
                      <TouchableOpacity onPress={() => setEditPdfOpen(true)}>
                        <Text style={[styles.editLink, { color: '#7C3AED' }]}>✎ Edit PDF</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity onPress={closeDetail} style={styles.closeX}>
                      <Text style={styles.closeXText}>✕</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false} nestedScrollEnabled keyboardShouldPersistTaps="handled">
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

                  <Text style={styles.paramTitle}>PARAMETERS ({view && !(editing && !editMerged) ? view.reduce((n: number, pn: any) => n + pn.parameters.length, 0) : (editing ? editParams : sel.parsed_data?.parameters ?? []).length})</Text>

                  {editing && editMerged && (
                    <MergedEditor ids={siblingIds} results={results} noteResultId={sel.id} maxHeight={300}
                      onSaved={afterMergedSaved} onCancel={cancelEdit} />
                  )}

                  {!editing && view && view.length > 0 && view.map((pn: any, pi: number) => (
                    <View key={pn.accession || pi} style={{ marginBottom: 10 }}>
                      <Text style={styles.panelTitle}>{pn.title}</Text>
                      {pn.parameters.map((p: any, i: number) => {
                        const flag = p.flag === 'H' || p.flag === 'L';
                        const ref = p.ref_text ? String(p.ref_text) : ((p.ref_min != null && p.ref_min !== '') || (p.ref_max != null && p.ref_max !== '') ? `${p.ref_min ?? ''}–${p.ref_max ?? ''}` : '');
                        return (
                          <View key={i}>
                            {p.heading ? <Text style={styles.panelHeading}>{p.heading}</Text> : null}
                            <TouchableOpacity style={styles.paramRow2} activeOpacity={canEditSel ? 0.6 : 1} onPress={() => { if (canEditSel) startEdit(); }}>
                              <View style={{ flex: 1 }}>
                                <Text style={styles.paramName2}>{p.name || p.param}</Text>
                                {ref ? <Text style={styles.paramRef2}>Ref: {ref}</Text> : null}
                              </View>
                              <Text style={[styles.paramValue, flag && { color: p.flag === 'H' ? '#EF4444' : '#2563EB', fontWeight: '800' }]}>
                                {p.value}{p.unit ? ` ${p.unit}` : ''}{flag ? (p.flag === 'H' ? ' ↑' : ' ↓') : ''}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        );
                      })}
                    </View>
                  ))}

                  {!editing && !(view && view.length > 0) && (sel.parsed_data?.parameters ?? []).length === 0 && (
                    <TouchableOpacity disabled={!canEditSel} onPress={startEdit}>
                      <Text style={{ color: '#94A3B8', fontSize: 12.5, paddingVertical: 14, textAlign: 'center' }}>
                        No parameters on this report.{canEditSel ? '  Tap to add them back →' : ''}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {!editing && !(view && view.length > 0) && (sel.parsed_data?.parameters ?? []).map((p, i) => {
                    const flag = p.flag === 'H' || p.flag === 'L';
                    return (
                      <TouchableOpacity key={i} style={styles.paramRow} activeOpacity={canEditSel ? 0.6 : 1}
                        onPress={() => { if (canEditSel) startEdit(); }}>
                        <Text style={styles.paramName}>{p.name}</Text>
                        <Text style={[styles.paramValue, flag && { color: '#EF4444', fontWeight: '700' }]}>
                          {p.value}{p.unit ? ` ${p.unit}` : ''}{p.flag ? ` ${p.flag === 'H' ? '↑' : '↓'}` : ''}
                        </Text>
                        {(p.ref_min != null || p.ref_max != null) && (
                          <Text style={styles.paramRef}>{p.ref_min}–{p.ref_max}</Text>
                        )}
                      </TouchableOpacity>
                    );
                  })}

                  {editing && !editMerged && (
                  <View style={styles.calcRow}>
                    {calcDirty && <Text style={styles.calcHint}>Values changed — tap Calculate to refresh VLDL / ratios</Text>}
                    <TouchableOpacity style={[styles.calcBtn, calcDirty && styles.calcBtnOn]} onPress={calculate} disabled={calcBusy}>
                      {calcBusy ? <ActivityIndicator size="small" color={calcDirty ? '#fff' : '#C2410C'} />
                        : <Text style={[styles.calcBtnText, calcDirty && { color: '#fff' }]}>🧮 Calculate</Text>}
                    </TouchableOpacity>
                  </View>
                  )}
                  {editing && !editMerged && editParams.map((p, i) => (
                    <View key={i} style={styles.editParamRow}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                        <Text style={[styles.editParamName, { flex: 1 }]}>{p.name}{p.calculated ? <Text style={styles.calcTag}>  · calculated</Text> : null}{p.added ? <Text style={styles.calcTag}>  · enter manually</Text> : null}</Text>
                        <TouchableOpacity onPress={() => removeParam(i)} hitSlop={8}><Text style={{ color: '#DC2626', fontSize: 16, fontWeight: '700' }}>✕</Text></TouchableOpacity>
                      </View>
                      <TextInput style={styles.editParamInput} value={String(p.value)}
                        onChangeText={v => setParamValue(i, v)} keyboardType="numeric" />
                      <View style={styles.flagPicker}>
                        {FLAG_OPTIONS.map(opt => (
                          <TouchableOpacity key={opt.value} style={[styles.flagOpt, p.flag === opt.value && styles.flagOptSel]}
                            onPress={() => setParamFlag(i, opt.value)}>
                            <Text style={[styles.flagOptText, p.flag === opt.value && styles.flagOptTextSel]}>{opt.label}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                      <Text style={styles.editParamRef}>{p.unit ?? ''} · {p.ref_min}–{p.ref_max}</Text>
                    </View>
                  ))}

                  {editing && !editMerged && (
                    <View style={{ marginTop: 8 }}>
                      <TouchableOpacity style={styles.addParamBtn} onPress={openAdd}>
                        <Text style={styles.addParamBtnText}>+ Add parameter</Text>
                      </TouchableOpacity>
                      {addList && (addList.length === 0
                        ? <Text style={styles.calcHint}>Every parameter of this test is already listed.</Text>
                        : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                            {addList.map((r, k) => (
                              <TouchableOpacity key={k} style={styles.addParamChip} onPress={() => addParam(r)}>
                                <Text style={styles.addParamChipText}>{r.name}</Text>
                              </TouchableOpacity>
                            ))}
                          </View>)}
                    </View>
                  )}

                  {editing && !editMerged && (
                    <>
                      <Text style={styles.noteLabel}>NOTE (shown at the end of the report if filled in)</Text>
                      <TextInput style={styles.noteInput} value={editNote} onChangeText={setEditNote}
                        placeholder="e.g. Sample slightly hemolysed; recommend repeat in 2 weeks"
                        placeholderTextColor="#94A3B8" multiline numberOfLines={3} />
                      <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                        <TouchableOpacity style={[styles.saveBtn, { flex: 1 }]} onPress={saveEdit} disabled={saving}>
                          {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveBtnText}>✓ Save Changes</Text>}
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelEditBtn} onPress={cancelEdit} disabled={saving}>
                          <Text style={styles.cancelEditBtnText}>Cancel</Text>
                        </TouchableOpacity>
                      </View>
                    </>
                  )}

                  {isOutsourced(sel) && (
                    <>
                      <Text style={styles.paramTitle}>ATTACHMENTS ({attachments.length})</Text>
                      {attLoading ? <ActivityIndicator color="#8B5CF6" style={{ marginVertical: 10 }} /> : (
                        <>
                          {attachments.length === 0 && (
                            <Text style={styles.attEmpty}>No attachment uploaded yet from the external lab.</Text>
                          )}
                          {attachments.map(att => (
                            <View key={att.id} style={styles.attRow}>
                              <TouchableOpacity style={{ flex: 1 }} onPress={() => downloadAttachmentFile(att)}>
                                <Text style={styles.attName} numberOfLines={1}>📎 {att.filename}</Text>
                              </TouchableOpacity>
                              <TouchableOpacity onPress={() => deleteAttachment(att)} style={styles.attRemoveBtn}>
                                <Text style={styles.attRemoveText}>✕</Text>
                              </TouchableOpacity>
                            </View>
                          ))}
                          <TouchableOpacity style={styles.attAddBtn} onPress={pickAndUploadAttachment} disabled={attUploading}>
                            {attUploading
                              ? <ActivityIndicator color="#8B5CF6" size="small" />
                              : <Text style={styles.attAddBtnText}>+ Add Attachment (PDF/PNG/JPG/WEBP, ≤15MB)</Text>}
                          </TouchableOpacity>
                        </>
                      )}
                    </>
                  )}

                  {!editing && (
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
                  )}
                  <View style={{ height: 8 }} />
                </ScrollView>
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* Edit PDF — the open report laid out like the printed one; only values change, Save / Calculate per test */}
      <Modal visible={editPdfOpen && !!sel} transparent animationType="slide" onRequestClose={() => setEditPdfOpen(false)}>
        <View style={styles.overlay}>
          <View style={[styles.modalBox, { height: '94%' }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Edit PDF</Text>
                <Text style={styles.modalSub} numberOfLines={1}>{sel?.patient_name} · {sel?.barcode}</Text>
              </View>
              <TouchableOpacity onPress={() => setEditPdfOpen(false)} style={styles.closeX}>
                <Text style={styles.closeXText}>✕</Text>
              </TouchableOpacity>
            </View>
            {sel && editPdfOpen && (
              <View style={{ flex: 1 }}>
                <ReportValueEditor ids={siblingIds} results={results} billItemIds={selBlankItems}
                  info={{ name: sel.patient_name, barcode: sel.barcode, accession: sel.accession_number }}
                  savedTests={savedProgress[`${sel.patient_name}|${sel.barcode}`]?.keys ?? null}
                  skipTestIds={reportedIdsOf(selGroupRows)} onSaved={afterValuesSaved} />
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* Edit All (patients) — everyone with a test not saved by hand; tap a patient to edit all their tests */}
      <Modal visible={!!multiEdit} transparent animationType="slide" onRequestClose={() => setMultiEdit(null)}>
        <View style={styles.overlay}>
          <View style={[styles.modalBox, { height: '94%' }]}>
            {multiEdit && (() => {
              const pt = multiEdit.active != null ? multiEdit.patients[multiEdit.active] : null;
              const goto = (i: number) => setMultiEdit(prev => prev && ({ ...prev, active: i }));
              return (
                <>
                  <View style={styles.modalHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modalTitle}>{pt ? pt.name : 'Edit All'}</Text>
                      <Text style={styles.modalSub} numberOfLines={1}>
                        {pt ? `${pt.barcode || '—'} · patient ${multiEdit.active! + 1} of ${multiEdit.patients.length}`
                            : `${multiEdit.patients.length} patient(s) not saved by hand`}
                      </Text>
                    </View>
                    <TouchableOpacity onPress={() => setMultiEdit(null)} style={styles.closeX}>
                      <Text style={styles.closeXText}>✕</Text>
                    </TouchableOpacity>
                  </View>
                  {!pt ? (
                    <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
                      {multiEdit.patients.map((x: any, i: number) => (
                        <TouchableOpacity key={x.key} style={styles.mpRow} onPress={() => goto(i)}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.mpName} numberOfLines={1}>{x.name || '—'}<SexTag g={x.gender} /></Text>
                            <Text style={styles.mpCode}>{x.barcode || '—'}</Text>
                            <Text style={styles.mpMeta}>{x.tests} test(s) to save</Text>
                          </View>
                          {/* how far this patient already is — a part-done one
                              should not look the same as an untouched one */}
                          {x.progress.total > 0 && x.progress.saved > 0 && x.progress.saved < x.progress.total ? (
                            <Text style={styles.mpPartial}>Partial {x.progress.saved}/{x.progress.total}</Text>
                          ) : x.progress.total > 0 && x.progress.saved === x.progress.total ? (
                            <Text style={styles.mpAllDone}>✓ {x.progress.total}/{x.progress.total}</Text>
                          ) : null}
                          {multiEdit.touched[x.key] ? <Text style={{ color: '#16A34A', fontWeight: '800', fontSize: 15 }}>✓</Text> : null}
                          <Text style={styles.editAllChevron}>›</Text>
                        </TouchableOpacity>
                      ))}
                      <View style={{ height: 12 }} />
                    </ScrollView>
                  ) : (
                    <>
                      <View style={styles.mpNav}>
                        <TouchableOpacity style={styles.mpNavBtn} onPress={() => setMultiEdit(prev => prev && ({ ...prev, active: null }))}>
                          <Text style={styles.mpNavText}>‹ Patients</Text>
                        </TouchableOpacity>
                        <View style={{ flex: 1 }} />
                        <TouchableOpacity style={[styles.mpNavBtn, multiEdit.active === 0 && { opacity: 0.4 }]} disabled={multiEdit.active === 0}
                          onPress={() => goto(multiEdit.active! - 1)}><Text style={styles.mpNavText}>‹ Prev</Text></TouchableOpacity>
                        <TouchableOpacity style={[styles.mpNavBtn, multiEdit.active === multiEdit.patients.length - 1 && { opacity: 0.4 }]}
                          disabled={multiEdit.active === multiEdit.patients.length - 1}
                          onPress={() => goto(multiEdit.active! + 1)}><Text style={styles.mpNavText}>Next ›</Text></TouchableOpacity>
                      </View>
                      <View style={{ flex: 1 }}>
                        <ReportValueEditor key={`${pt.key}|${editedFilter}`} ids={pt.ids} results={results}
                          billItemIds={pt.billItemIds}
                          info={{ name: pt.name, barcode: pt.barcode, accession: pt.accession }}
                          onlyTestIds={editedFilter ? pt.testIds : null}
                          savedTests={pt.progress.keys}
                          skipTestIds={pt.reportedIds} onSaved={multiSaved} />
                      </View>
                    </>
                  )}
                </>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* Edit All — one block per PATIENT (barcode): name, barcode and every test with its own status;
          open it to edit all that patient's tests together in report format. Each patient saves on its own. */}
      <Modal visible={editAllOpen} transparent animationType="slide" onRequestClose={() => setEditAllOpen(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Edit All</Text>
                <Text style={styles.modalSub}>
                  {editGroups.length} patient(s) · {editableResults.length} result(s){fromDate || toDate ? ` · ${fromDate || '…'} to ${toDate || '…'}` : ''} — each patient saves on its own
                </Text>
              </View>
              <TouchableOpacity onPress={() => setEditAllOpen(false)} style={styles.closeX}>
                <Text style={styles.closeXText}>✕</Text>
              </TouchableOpacity>
            </View>
            <TextInput style={[styles.search, { marginBottom: 10 }]} value={editSearch} onChangeText={setEditSearch}
              placeholder="🔍  Patient name, barcode or accession no." placeholderTextColor="#475569" autoCorrect={false} />
            <ScrollView style={{ maxHeight: 480 }} showsVerticalScrollIndicator={false} nestedScrollEnabled
              keyboardShouldPersistTaps="handled">
              {editableResults.length === 0 && (
                <Text style={styles.editAllEmpty}>Nothing in this list can be edited.</Text>
              )}
              {editableResults.length > 0 && editGroups.length === 0 && (
                <Text style={styles.editAllEmpty}>No patient matches "{editSearch}".</Text>
              )}
              {editGroups.map((g: any) => {
                const open = !!openRows[g.key];
                const anyEdited = g.tests.some((t: any) => t.edited);
                return (
                  <View key={g.key} style={styles.editAllCard}>
                    <TouchableOpacity style={[styles.editAllHead, open && styles.editAllHeadOn]}
                      onPress={() => setOpenRows(o => ({ ...o, [g.key]: !o[g.key] }))}>
                      <View style={styles.avatarSm}><Text style={styles.avatarText}>{initialsOf(g.patient_name)}</Text></View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.editAllName} numberOfLines={1}>
                          {g.patient_name || '—'}  <Text style={styles.editAllCode}>{g.barcode || '—'}</Text>
                          {anyEdited ? <Text style={{ color: '#7C3AED', fontSize: 10, fontWeight: '800' }}>  ✎ SAVED</Text> : null}
                        </Text>
                        {g.tests.map((t: any) => {
                          const c = TEST_STATUS_COLOR[t.status] ?? '#94A3B8';
                          return (
                            <Text key={t.key} style={styles.editAllMeta} numberOfLines={1}>
                              {t.name}  <Text style={{ color: c, fontWeight: '800' }}>● {TEST_STATUS_LABEL[t.status] ?? t.status}</Text>
                            </Text>
                          );
                        })}
                      </View>
                      <Text style={styles.editAllChevron}>{open ? '▲' : '▼'}</Text>
                    </TouchableOpacity>
                    {open && (
                      <View style={styles.editAllBody}>
                        <MergedEditor ids={g.rows.map((r: Result) => r.id)} results={results} noteResultId={g.rows[0].id}
                          maxHeight={340}
                          onSaved={list => list.forEach(({ id, updated }) => afterRowSaved(id, updated))}
                          onCancel={() => setOpenRows(o => ({ ...o, [g.key]: false }))} />
                      </View>
                    )}
                  </View>
                );
              })}
              <View style={{ height: 8 }} />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// Waiting with the lab's own mark on it instead of a bare spinner: a teal ring
// turning around the logo set in Report Settings — the same one the reports
// carry. No logo configured means just the ring, never a broken image.
function LabLoader({ logoUrl }: { logoUrl?: string | null }) {
  const spin  = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }));
    const b = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    a.start(); b.start();
    return () => { a.stop(); b.stop(); };
  }, [spin, pulse]);
  const rotate  = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const opacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });
  return (
    <View style={styles.loaderWrap}>
      <View style={styles.loaderBox}>
        <Animated.View style={[styles.loaderRing, { transform: [{ rotate }] }]} />
        {logoUrl ? <Animated.Image source={{ uri: logoUrl }} style={[styles.loaderLogo, { opacity }]} resizeMode="contain" /> : null}
      </View>
      <Text style={styles.loaderText}>Loading results…</Text>
    </View>
  );
}

// M / F beside a patient's name. Sex decides which reference range a value is
// read against, so it is worth seeing without opening the report.
function SexTag({ g }: { g?: string | null }) {
  const c = String(g ?? '').trim().toUpperCase().charAt(0);
  if (c !== 'M' && c !== 'F') return null;
  return <Text style={c === 'M' ? styles.sexM : styles.sexF}>  {c}</Text>;
}

const styles = StyleSheet.create({
  loaderWrap:     { alignItems: 'center', marginTop: 56, gap: 12 },
  loaderBox:      { width: 58, height: 58, alignItems: 'center', justifyContent: 'center' },
  loaderRing:     { position: 'absolute', width: 58, height: 58, borderRadius: 29, borderWidth: 3, borderColor: '#CCFBF1', borderTopColor: '#17B9A1' },
  loaderLogo:     { width: 34, height: 34 },
  loaderText:     { color: '#94A3B8', fontSize: 12.5, fontWeight: '700' },
  tPdfBtn:        { marginLeft: 8, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: '#fff' },
  tPdfIcon:       { fontSize: 14 },
  sexM:           { color: '#1D4ED8', fontSize: 11, fontWeight: '800' },
  sexF:           { color: '#BE185D', fontSize: 11, fontWeight: '800' },
  mpPartial:      { color: '#B45309', backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FCD34D', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2, fontSize: 10, fontWeight: '800' },
  mpAllDone:      { color: '#166534', backgroundColor: '#DCFCE7', borderWidth: 1, borderColor: '#86EFAC', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2, fontSize: 10, fontWeight: '800' },
  // Edit All
  savedRow:       { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  savedLbl:       { color: '#64748B', fontSize: 10.5, fontWeight: '800', letterSpacing: 0.4, marginRight: 2 },
  savedChip:      { borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  savedChipOn:    { backgroundColor: '#F97316', borderColor: '#F97316' },
  savedChipText:  { color: '#475569', fontSize: 12, fontWeight: '700' },
  mpRow:          { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 11, marginBottom: 8, backgroundColor: '#F8FAFC' },
  mpName:         { color: '#0F172A', fontSize: 14.5, fontWeight: '800' },
  mpCode:         { color: '#C2410C', fontSize: 12, fontWeight: '700', marginTop: 1 },
  mpMeta:         { color: '#94A3B8', fontSize: 11, marginTop: 2 },
  mpNav:          { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  mpNavBtn:       { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: '#fff' },
  mpNavText:      { color: '#475569', fontSize: 12, fontWeight: '700' },
  editAllBtn:     { flex: 1, borderWidth: 1.5, borderColor: 'rgba(249,115,22,0.5)', backgroundColor: '#fff',
                    borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  editAllText:    { color: '#C2410C', fontWeight: 'bold', fontSize: 13 },
  editAllEmpty:   { color: '#94A3B8', fontSize: 13, textAlign: 'center', paddingVertical: 24 },
  editAllCard:    { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 11, overflow: 'hidden', marginBottom: 9 },
  editAllHead:    { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 11, backgroundColor: '#F8FAFC' },
  editAllHeadOn:  { backgroundColor: '#FFF7ED' },
  editAllName:    { color: '#0F172A', fontSize: 13.5, fontWeight: '700' },
  editAllCode:    { color: '#C2410C', fontWeight: '700' },
  editAllMeta:    { color: '#94A3B8', fontSize: 11, marginTop: 2 },
  editAllChevron: { color: '#94A3B8', fontSize: 12 },
  editAllBody:    { padding: 11, borderTopWidth: 1, borderTopColor: '#E2E8F0', backgroundColor: '#fff' },
  container:      { flex: 1, backgroundColor: '#F8FAFC' },
  searchWrap:     { padding: 12 },
  moreBtn:        { marginTop: 8, paddingVertical: 6 },
  moreText:       { color: '#0E7D6B', fontSize: 12.5, fontWeight: '700' },
  filterBox:      { backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', padding: 10, gap: 8 },
  fRow:           { flexDirection: 'row', gap: 8, alignItems: 'center' },
  fInput:         { backgroundColor: '#F8FAFC', color: '#0F172A', paddingHorizontal: 10, paddingVertical: 10, borderRadius: 9, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0', justifyContent: 'center' },
  clearBtn:       { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 9, borderWidth: 1, borderColor: '#E2E8F0' },
  clearText:      { color: '#EF4444', fontWeight: '700', fontSize: 12.5 },
  zipBtn:         { flex: 1, paddingVertical: 10, borderRadius: 9, borderWidth: 1.5, borderColor: '#0E7D6B', alignItems: 'center' },
  zipText:        { color: '#0E7D6B', fontWeight: '700', fontSize: 13 },
  fHint:          { color: '#94A3B8', fontSize: 10.5 },
  pOverlay:       { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  pBox:           { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
  pTitle:         { color: '#0F172A', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  pItem:          { padding: 13, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E2E8F0' },
  pItemOn:        { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  pText:          { color: '#0F172A', fontSize: 14 },
  pCancel:        { marginTop: 8, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  pCancelText:    { color: '#EF4444', fontWeight: '700' },
  search:         { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  card:           { backgroundColor: '#FFFFFF', marginHorizontal: 12, marginBottom: 10, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', overflow: 'hidden' },
  gHead:          { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: '#FFFAF5', borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  avatar:         { width: 38, height: 38, borderRadius: 11, backgroundColor: '#F97316', alignItems: 'center', justifyContent: 'center' },
  avatarSm:       { width: 32, height: 32, borderRadius: 10, backgroundColor: '#F97316', alignItems: 'center', justifyContent: 'center' },
  avatarText:     { color: '#fff', fontWeight: '800', fontSize: 12 },
  gCode:          { color: '#F97316', fontWeight: '700', fontSize: 12, marginTop: 1 },
  gTime:          { color: '#94A3B8', fontSize: 10.5 },
  gCount:         { color: '#475569', fontSize: 10, fontWeight: '800', marginTop: 2 },
  tRow:           { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11,
                    borderLeftWidth: 4, borderLeftColor: 'transparent' },
  tRowDone:       { backgroundColor: 'rgba(99,102,241,0.09)', borderLeftColor: '#6366F1' },
  doneTag:        { color: '#4338CA', fontSize: 10, fontWeight: '800', marginTop: 2 },
  tRowOn:         { backgroundColor: 'rgba(249,115,22,0.13)', borderLeftColor: '#F97316' },
  tName:          { color: '#0F172A', fontSize: 13.5, fontWeight: '700' },
  tNameOn:        { color: '#9A3412', fontWeight: '800' },
  viewingPill:    { backgroundColor: '#F97316', borderRadius: 20, paddingHorizontal: 7, paddingVertical: 1 },
  viewingText:    { color: '#FFFFFF', fontSize: 8.5, fontWeight: '800', letterSpacing: 0.6 },
  tAcc:           { color: '#C2410C', fontSize: 11, fontWeight: '700', marginTop: 2 },
  tDept:          { color: '#0E7490', fontSize: 10.5, fontWeight: '700', marginTop: 2 },
  panelTitle:     { color: '#0F172A', fontSize: 12, fontWeight: '800', textTransform: 'uppercase', borderBottomWidth: 2, borderBottomColor: '#0F172A', paddingBottom: 3, marginBottom: 2, marginTop: 6 },
  panelHeading:   { color: '#0F172A', fontSize: 11.5, fontWeight: '800', textDecorationLine: 'underline', marginTop: 8, marginBottom: 2 },
  paramRow2:      { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  paramName2:     { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  paramRef2:      { color: '#94A3B8', fontSize: 10.5, marginTop: 1 },
  cardRow:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  barcode:        { color: '#64748B', fontSize: 12 },
  accessionInline:{ color: '#F97316', fontSize: 12, fontWeight: '700' },
  badge:          { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1 },
  badgeText:      { fontSize: 11, fontWeight: '700' },
  name:           { color: '#0F172A', fontSize: 15, fontWeight: 'bold' },
  testName:       { color: '#60A5FA', fontSize: 13, marginBottom: 4 },
  date:           { color: '#475569', fontSize: 11 },
  editedLine:     { color: '#7C3AED', fontSize: 11, fontWeight: '600', marginTop: 2 },
  tapHint:        { color: '#475569', fontSize: 11, marginTop: 8 },
  empty:          { alignItems: 'center', marginTop: 60 },
  emptyIcon:      { fontSize: 48 },
  emptyText:      { color: '#475569', fontSize: 16, marginTop: 12 },
  overlay:        { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:       { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 28 },
  modalHeader:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 },
  modalTitle:     { color: '#0F172A', fontSize: 18, fontWeight: 'bold' },
  modalSub:       { color: '#64748B', fontSize: 12, marginTop: 2 },
  editLink:       { color: '#17B9A1', fontSize: 13, fontWeight: '700' },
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
  addParamBtn:    { alignSelf: 'flex-start', borderWidth: 1, borderStyle: 'dashed', borderColor: '#3B82F680', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: '#FFFFFF' },
  addParamBtnText:{ color: '#1D4ED8', fontSize: 12, fontWeight: '700' },
  addParamChip:   { borderWidth: 1, borderColor: '#BFDBFE', backgroundColor: '#EFF6FF', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  addParamChipText:{ color: '#1D4ED8', fontSize: 12, fontWeight: '600' },
  calcRow:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginBottom: 8, flexWrap: 'wrap' },
  calcHint:       { color: '#C2410C', fontSize: 11, fontWeight: '700', flexShrink: 1 },
  calcBtn:        { borderWidth: 1, borderColor: '#F9731666', backgroundColor: '#FFFFFF', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  calcBtnOn:      { backgroundColor: '#F97316', borderColor: '#F97316' },
  calcBtnText:    { color: '#C2410C', fontWeight: '700', fontSize: 12.5 },
  calcTag:        { color: '#C2410C', fontSize: 10, fontWeight: '700' },
  editParamRow:   { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  editParamName:  { color: '#0F172A', fontSize: 13, fontWeight: '700', marginBottom: 6 },
  editParamInput: { backgroundColor: '#F8FAFC', color: '#0F172A', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, fontSize: 13, fontWeight: '700', borderWidth: 1.5, borderColor: '#17B9A1', marginBottom: 6 },
  flagPicker:     { flexDirection: 'row', gap: 6, marginBottom: 6 },
  flagOpt:        { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0' },
  flagOptSel:     { backgroundColor: '#EF444415', borderColor: '#EF4444' },
  flagOptText:    { color: '#64748B', fontSize: 11, fontWeight: '600' },
  flagOptTextSel: { color: '#EF4444' },
  editParamRef:   { color: '#94A3B8', fontSize: 11 },
  noteLabel:      { color: '#475569', fontSize: 11, fontWeight: '700', marginTop: 14, marginBottom: 6, textTransform: 'uppercase' },
  noteInput:      { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0', minHeight: 70, textAlignVertical: 'top' },
  saveBtn:        { backgroundColor: '#10B981', padding: 13, borderRadius: 10, alignItems: 'center' },
  saveBtnText:    { color: '#fff', fontSize: 13, fontWeight: '700' },
  cancelEditBtn:  { paddingHorizontal: 18, justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  cancelEditBtnText: { color: '#64748B', fontSize: 13, fontWeight: '600' },
  pdfBtn:         { backgroundColor: '#F97316', padding: 13, borderRadius: 10, alignItems: 'center', marginTop: 16 },
  pdfBtnText:     { color: '#fff', fontSize: 13, fontWeight: '700' },
  combineBtn:     { backgroundColor: '#6366F115', borderWidth: 1, borderColor: '#6366f1' },
  combineBtnText: { color: '#6366f1', fontSize: 13, fontWeight: '700' },
  pdfBtnDisabled: { backgroundColor: '#CBD5E1' },
  attEmpty:       { color: '#94A3B8', fontSize: 12, marginBottom: 8 },
  attRow:         { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8, borderWidth: 1, borderColor: '#E2E8F0' },
  attName:        { color: '#3B82F6', fontSize: 13, fontWeight: '600' },
  attRemoveBtn:   { paddingHorizontal: 8 },
  attRemoveText:  { color: '#EF4444', fontSize: 14, fontWeight: '700' },
  attAddBtn:      { backgroundColor: '#8B5CF615', borderWidth: 1, borderColor: '#8B5CF644', borderStyle: 'dashed', borderRadius: 8, padding: 12, alignItems: 'center', marginBottom: 4 },
  attAddBtnText:  { color: '#8B5CF6', fontSize: 12, fontWeight: '600' },
});
