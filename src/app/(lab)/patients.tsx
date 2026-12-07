import { authHeader, API_BASE, getUser, getToken } from '../../../src/utils/auth';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { router } from 'expo-router';
import { AGE_UNITS, ageText } from '../../components/labelText';
import React, { useState, useCallback, useEffect } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, FlatList,
  StyleSheet, ActivityIndicator, RefreshControl, Modal,
  Alert, Switch, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';

// With / Without Header choice for a report PDF (Without = for letterhead paper)
const askHeader = (go: (withHeader: boolean) => void) => Alert.alert('Report layout', 'Choose a layout for the report.', [
  { text: 'With Header', onPress: () => go(true) },
  { text: 'Without Header (for letterhead paper)', onPress: () => go(false) },
  { text: 'Cancel', style: 'cancel' },
]);


const STATUS_CONFIG: Record<string, { color: string; label: string }> = {
  pending:         { color: '#F59E0B', label: 'Pending' },
  collected:       { color: '#3B82F6', label: 'Collected' },
  received:        { color: '#06B6D4', label: 'Received' },
  tested:          { color: '#F97316', label: 'Tested' },
  validated:       { color: '#A855F7', label: 'Validated' },
  reported:        { color: '#10B981', label: 'Reported' },
  dispatched:      { color: '#8B5CF6', label: 'Dispatched' },
  sample_rejected: { color: '#EF4444', label: 'Rejected' },
};

const STATUS_FLOW = [
  { key: 'collected',  label: '🧪 Collected',  color: '#3B82F6' },
  { key: 'received',   label: '📥 Received',   color: '#06B6D4' },
  { key: 'tested',     label: '🔬 Tested',     color: '#F97316' },
  { key: 'validated',  label: '✅ Validated',  color: '#A855F7' },
  { key: 'reported',   label: '📄 Reported',   color: '#10B981' },
];

interface Patient {
  id: number; barcode: string; patient_name: string;
  age: number; age_unit?: string | null; gender: string; doctor_name: string;
  abha_number: string | null; status: string;
  collected_by_name?: string | null; branch_name?: string | null; franchise_name?: string | null;
  created_at: string; tests_summary: string[]; phone: string | null;
  referral_doctor_id?: number | null;
  registered_franchise_id?: number | null;
  organization_id?: number | null;
  branch_id?: number | null;
  clinical_history?: string | null;
  history_checklist?: Record<string, boolean> | null;
}
interface Doctor { id: number; name: string; }

const todayStr = new Date().toISOString().split('T')[0];

function formatDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function isInRange(iso: string, from: string, to: string) {
  const date = iso.split('T')[0];
  return date >= from && date <= to;
}

// ────────────────────────────────────────────────────────────
export default function Patients() {
  // List state
  const [allPatients, setAllPatients] = useState<Patient[]>([]);
  const [loading, setLoading]         = useState(false);
  const [refreshing, setRefreshing]   = useState(false);
  const [search, setSearch]           = useState('');
  const [fromDate, setFromDate]       = useState(todayStr);
  const [toDate, setToDate]           = useState(todayStr);
  const [showDateModal, setShowDateModal] = useState(false);
  const [tempFrom, setTempFrom]       = useState(todayStr);
  const [tempTo, setTempTo]           = useState(todayStr);

  // Actions / Change status
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [showActions, setShowActions]         = useState(false);
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [statusLoading, setStatusLoading]     = useState(false);

  // Add / Edit Patient
  const [showAddModal, setShowAddModal]   = useState(false);
  const [editingId, setEditingId]         = useState<number | null>(null);
  const [deleting, setDeleting]           = useState(false);
  const [doctors, setDoctors]             = useState<Doctor[]>([]);
  const [doctorSearch, setDoctorSearch]   = useState('');
  const [showDoctorPicker, setShowDoctorPicker] = useState(false);
  const [showAddDoctor, setShowAddDoctor] = useState(false);
  const [newDoctorName, setNewDoctorName] = useState('');
  const [savingDoctor, setSavingDoctor]   = useState(false);
  const [submittingPatient, setSubmittingPatient] = useState(false);

  // New patient form
  const BLANK_FORM = {
    patient_name: '', age: '', age_unit: 'Y' as 'Y' | 'M' | 'D', gender: 'Male',
    referral_doctor_id: null as number | null,
    // same default as the web form, so a walk-in registered from either side
    // lands on the same doctor name instead of one being blank
    doctor_name: 'Self',
    phone: '', abha_number: '', barcode: '', note: '',
    branch_id: null as number | null,
    franchise_id: null as number | null,
    organization_id: null as number | null,
    checklist: { diabetic: false, on_medication: false, hypertension: false, fasting_sample: false, pregnant: false },
  };
  const [form, setForm] = useState(BLANK_FORM);
  // Inline validation message (age / branch-or-franchise) shown in the form
  // itself, per the web app's behavior — not just a generic Alert popup.
  const [formError, setFormError] = useState<string | null>(null);
  // typing a name in the form offers the patients already registered, so a
  // returning patient is opened for editing instead of being entered twice
  const [nameOpen, setNameOpen] = useState(false);

  // Branch & Franchise
  const [branches, setBranches]     = useState<{id:number;name:string}[]>([]);
  const [franchises, setFranchises] = useState<{id:number;name:string;code?:string|null}[]>([]);
  const [franchiseSearch, setFranchiseSearch] = useState('');
  // "CODE - NAME" (code left off when the name already starts with it), A-Z, searchable by either.
  const frLabel = (f: {name:string;code?:string|null}) =>
    (f.code && !String(f.name || '').toUpperCase().startsWith(String(f.code).trim().toUpperCase())) ? `${f.code} - ${f.name}` : f.name;
  const [showBranchPicker, setShowBranchPicker]       = useState(false);
  const [showFranchisePicker, setShowFranchisePicker] = useState(false);

  // Current user role
  const currentUser = getUser();
  const isLabAdmin  = !currentUser || ['lab_admin','lab_staff'].includes(currentUser?.role ?? '');
  const isFranchise = currentUser?.role === 'franchise';
  // A phlebotomist registers against his own branch only: Branch is pre-filled
  // and read-only, and Franchise (B2B) is not his to choose.
  const isPhlebotomist = currentUser?.role === 'phlebotomist';
  // A receptionist works at one branch too: Branch is pre-filled for her as well,
  // but unlike a phlebotomist she still chooses the Franchise.
  const isBranchStaff = isPhlebotomist || currentUser?.role === 'receptionist';
  const lockedBranchId: number | null = (isBranchStaff && currentUser?.branch_id) ? Number(currentUser.branch_id) : null;
  const isBranchLocked = lockedBranchId != null;

  // ── Fetch patients
  const fetchPatients = useCallback(async () => {
    setLoading(true);
    try {
      const res  = await fetch(`${API_BASE}/api/patients/`, { headers: authHeader() });
      const data = await res.json();
      setAllPatients(Array.isArray(data) ? data : []);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setLoading(false); }
  }, []);

  // ── Fetch doctors
  const fetchDoctors = useCallback(async () => {
    try {
      const res  = await fetch(`${API_BASE}/api/b2b/referral-doctors`, { headers: authHeader() });
      const data = await res.json();
      setDoctors(Array.isArray(data) ? data : []);
    } catch {}
  }, []);

  useEffect(() => {
    fetchPatients();
    // Load master data on mount (same as web)
    fetchDoctors();
    fetchBranchesAndFranchises();
  }, [fetchPatients]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchPatients();
    setRefreshing(false);
  }, [fetchPatients]);

  // ── Change Status
  const changeStatus = async (newStatus: string) => {
    if (!selectedPatient) return;
    setStatusLoading(true);
    try {
      const res  = await fetch(`${API_BASE}/api/sample-status/advance`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ patient_ids: [selectedPatient.id], status: newStatus }),
      });
      const data = await res.json();
      if (res.ok && data.updated > 0) {
        setAllPatients(prev => prev.map(p => p.id === selectedPatient.id ? { ...p, status: newStatus } : p));
        setShowStatusModal(false); setShowActions(false);
        Alert.alert('✅ Done', `Status → ${STATUS_CONFIG[newStatus]?.label ?? newStatus}`);
      } else { Alert.alert('Error', 'Status change failed'); }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setStatusLoading(false); }
  };

  const rejectSample = () => Alert.alert('⚠️ Reject Sample', `Reject ${selectedPatient?.patient_name}?`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Reject', style: 'destructive', onPress: () => changeStatus('sample_rejected') }]
  );

  const [reportLoading, setReportLoading] = useState(false);

  // View/Share Report — find result by barcode, download PDF, open share sheet
  const viewReport = async (p: Patient, withHeader: boolean = true) => {
    setReportLoading(true);
    try {
      const tok = getToken();
      const res = await fetch(`${API_BASE}/api/results/?barcode=${encodeURIComponent(p.barcode)}`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const results = await res.json();
      const list = Array.isArray(results) ? results : [];
      if (list.length === 0) { Alert.alert('No Report', 'No report found for this patient yet.'); return; }
      const reported = list.find((r: any) => r.lifecycle_status === 'reported') ?? list[0];
      const fileUri = FileSystem.cacheDirectory + `Report_${p.barcode}${withHeader ? '' : '_noheader'}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/results/${reported.id}/pdf?with_header=${withHeader}`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Report not ready or not accessible.'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Report ${p.barcode}` });
      } else { Alert.alert('Saved', dl.uri); }
    } catch (e: any) {
      Alert.alert('Error', 'Report failed: ' + e.message);
    } finally { setReportLoading(false); setShowActions(false); }
  };

  // View Bill — download bill receipt PDF
  const viewBill = async (p: Patient) => {
    setReportLoading(true);
    try {
      const tok = getToken();
      const res = await fetch(`${API_BASE}/api/billing/bills?barcode=${encodeURIComponent(p.barcode)}`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const bills = await res.json();
      const list = Array.isArray(bills) ? bills : (bills.items ?? []);
      if (list.length === 0) { Alert.alert('No Bill', 'No bill found for this patient.'); return; }
      const bill = list[0];
      const fileUri = FileSystem.cacheDirectory + `Receipt_${bill.bill_no}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/billing/bills/${bill.id}/receipt`, fileUri,
        { headers: { Authorization: `Bearer ${tok}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Receipt not accessible.'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Bill ${bill.bill_no}` });
      }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally { setReportLoading(false); setShowActions(false); }
  };

  // ── Add Doctor
  const saveNewDoctor = async () => {
    if (!newDoctorName.trim()) return;
    setSavingDoctor(true);
    try {
      const res  = await fetch(`${API_BASE}/api/b2b/referral-doctors`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newDoctorName.trim(), phone: '', commission_percent: 0 }),
      });
      const data = await res.json();
      if (res.ok) {
        setDoctors(prev => [...prev, data]);
        setForm(f => ({ ...f, referral_doctor_id: data.id, doctor_name: data.name }));
        setNewDoctorName(''); setShowAddDoctor(false);
      } else { Alert.alert('Error', 'Could not add doctor'); }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSavingDoctor(false); }
  };

  // ── Register / Update Patient
  const registerPatient = async (andBill = false) => {
    setFormError(null);
    if (!form.patient_name.trim()) { Alert.alert('Error', 'Patient name is required'); return; }
    if (!form.age.trim()) { setFormError('Age is required.'); return; }
    // Branch-or-Franchise is only user-editable for lab-side staff — franchise
    // logins have these locked/auto-set already, so the check doesn't apply
    // to them. Client-side only, mirroring web (the API itself still accepts
    // a patient with neither set).
    if (!isFranchise && !isBranchLocked && !form.branch_id && !form.franchise_id) {
      setFormError('Select a Branch or a Franchise — at least one is required.');
      return;
    }
    setSubmittingPatient(true);
    const isEdit = editingId != null;
    try {
      const payload: any = {
        patient_name: form.patient_name.trim(),
        age: form.age ? parseInt(form.age) : null,
        age_unit: form.age_unit || 'Y',
        gender: form.gender,
        doctor_name: form.doctor_name || null,
        referral_doctor_id: form.referral_doctor_id,
        phone: form.phone || null,
        abha_number: form.abha_number || null,
        clinical_history: form.note || null,
        branch_id: isBranchLocked ? lockedBranchId : form.branch_id,
        registered_franchise_id: form.franchise_id,
        organization_id: form.organization_id,
        history_checklist: form.checklist,
      };
      if (!isEdit) payload.barcode = form.barcode || undefined;

      const url    = isEdit ? `${API_BASE}/api/patients/${editingId}` : `${API_BASE}/api/patients/`;
      const method = isEdit ? 'PUT' : 'POST';
      const res  = await fetch(url, {
        method,
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        setShowAddModal(false);
        setEditingId(null);
        setForm(BLANK_FORM);
        fetchPatients();
        if (!isEdit && andBill) {
          // Navigate to New Bill with patient pre-selected
          router.navigate({ pathname: '/(lab)/new-bill', params: { patient_id: String(data.id) } } as any);
        } else {
          Alert.alert(isEdit ? '✅ Updated' : '✅ Registered', `${data.patient_name}${!isEdit ? `\nBarcode: ${data.barcode}` : ''}`);
        }
      } else { Alert.alert('Error', JSON.stringify(data)); }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSubmittingPatient(false); }
  };

  const fetchBranchesAndFranchises = useCallback(async () => {
    try {
      const [bRes, fRes] = await Promise.all([
        fetch(`${API_BASE}/api/admin/branches`, { headers: authHeader() }),
        fetch(`${API_BASE}/api/admin/franchises`, { headers: authHeader() }),
      ]);
      const [bData, fData] = await Promise.all([bRes.json(), fRes.json()]);
      setBranches(Array.isArray(bData) ? bData : []);
      setFranchises(Array.isArray(fData) ? fData : []);
    } catch {}
  }, []);

  const openAddPatient = () => {
    const user = getUser();
    const blank = { ...BLANK_FORM };
    // Pre-fill for franchise role (mirrors web logic)
    if (user?.role === 'franchise' && user?.franchise_id) {
      blank.franchise_id     = user.franchise_id;
      blank.organization_id  = user.franchise_id;
    }
    setEditingId(null);
    setForm(blank);
    setFormError(null);
    setShowAddModal(true);
  };

  // Create Bill — jump straight to New Bill with this patient pre-selected
  const createBill = (p: Patient) => {
    setShowActions(false);
    router.navigate({ pathname: '/(lab)/new-bill', params: { patient_id: String(p.id) } } as any);
  };

  const nameMatches = (() => {
    const q = (form.patient_name || '').trim().toLowerCase();
    if (editingId != null || q.length < 2) return [];
    return allPatients
      .filter(p => (p.patient_name || '').toLowerCase().includes(q)
                || (p.phone || '').includes(q)
                || (p.barcode || '').toLowerCase().includes(q))
      .slice(0, 6);
  })();

  // Edit — reopen the Add-Patient form pre-filled, in update mode
  const openEditPatient = (p: Patient) => {
    setEditingId(p.id);
    setForm({
      patient_name: p.patient_name ?? '',
      age: p.age != null ? String(p.age) : '',
      age_unit: ((p.age_unit as 'Y' | 'M' | 'D') || 'Y'),
      gender: p.gender || 'Male',
      referral_doctor_id: p.referral_doctor_id ?? null,
      doctor_name: p.doctor_name || '',
      phone: p.phone || '',
      abha_number: p.abha_number || '',
      barcode: p.barcode || '',
      note: p.clinical_history || '',
      branch_id: p.branch_id ?? null,
      franchise_id: p.registered_franchise_id ?? null,
      organization_id: p.organization_id ?? null,
      checklist: {
        diabetic:       p.history_checklist?.diabetic ?? false,
        on_medication:  p.history_checklist?.on_medication ?? false,
        hypertension:   p.history_checklist?.hypertension ?? false,
        fasting_sample: p.history_checklist?.fasting_sample ?? false,
        pregnant:       p.history_checklist?.pregnant ?? false,
      },
    });
    setShowActions(false);
    setFormError(null);
    setNameOpen(false);
    setShowAddModal(true);
  };

  // Delete (archive) patient
  const deletePatient = (p: Patient) => {
    Alert.alert('Delete Patient', `Archive ${p.patient_name}? This can't be undone from here.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          setDeleting(true);
          try {
            const res  = await fetch(`${API_BASE}/api/patients/${p.id}`, { method: 'DELETE', headers: authHeader() });
            const data = await res.json();
            if (res.ok) {
              setAllPatients(prev => prev.filter(x => x.id !== p.id));
              setShowActions(false);
              Alert.alert('✅ Archived', data.message ?? 'Patient archived');
            } else { Alert.alert('Error', 'Could not delete patient'); }
          } catch (e: any) { Alert.alert('Error', e.message); }
          finally { setDeleting(false); }
        },
      },
    ]);
  };

  // ── Filtered list
  const filtered = allPatients
    .filter(p => isInRange(p.created_at, fromDate, toDate))
    .filter(p =>
      p.patient_name.toLowerCase().includes(search.toLowerCase()) ||
      p.barcode.toLowerCase().includes(search.toLowerCase())
    );

  const filteredDoctors = doctors.filter(d => d.name.toLowerCase().includes(doctorSearch.toLowerCase()));

  const renderPatient = ({ item: p }: { item: Patient }) => {
    const cfg = STATUS_CONFIG[p.status] ?? { color: '#64748B', label: p.status };
    return (
      <View style={styles.card}>
        <View style={styles.cardRow}>
          <Text style={styles.barcode}>📋 {p.barcode}</Text>
          <View style={[styles.statusBadge, { borderColor: cfg.color }]}>
            <Text style={[styles.statusText, { color: cfg.color }]}>● {cfg.label}</Text>
          </View>
        </View>
        <Text style={styles.patientName}>{p.patient_name}</Text>
        <View style={styles.metaRow}>
          <Text style={styles.meta}>👤 {ageText(p.age, p.age_unit)} / {p.gender}</Text>
          <Text style={styles.dot}>·</Text>
          <Text style={styles.meta}>🩺 {p.doctor_name}</Text>
        </View>
        {/* who this patient belongs to and who collected the sample */}
        <View style={styles.metaRow}>
          <Text style={styles.meta}>🏢 {p.franchise_name || 'Direct / Walk-in'}</Text>
          {!!p.branch_name && <><Text style={styles.dot}>·</Text><Text style={styles.meta}>{p.branch_name}</Text></>}
          {!!p.collected_by_name && <><Text style={styles.dot}>·</Text><Text style={[styles.meta, { color: '#0D9488' }]}>🧑‍🔬 {p.collected_by_name}</Text></>}
        </View>
        <View style={styles.testsRow}>
          {p.tests_summary.map((t, i) => <View key={i} style={styles.testChip}><Text style={styles.testChipText}>{t}</Text></View>)}
        </View>
        <View style={styles.cardFooter}>
          <Text style={styles.registered}>🕐 {formatDate(p.created_at)}</Text>
          <TouchableOpacity style={styles.actionBtn} onPress={() => { setSelectedPatient(p); setShowActions(true); }}>
            <Text style={styles.actionBtnText}>Actions ▾</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  // ════════════════════════════════════════════════════
  return (
    <View style={styles.container}>
      {/* Search */}
      <View style={styles.searchWrap}>
        <TextInput style={styles.searchInput} value={search} onChangeText={setSearch}
          placeholder="🔍  Search by name or barcode..." placeholderTextColor="#475569" />
      </View>

      {/* Date bar */}
      <View style={styles.dateBar}>
        <Text style={styles.dateText} numberOfLines={1}>
          📅 {fromDate === todayStr && toDate === todayStr ? 'Today'
            : fromDate === '2020-01-01' ? 'All Patients' : `${fromDate} → ${toDate}`}
        </Text>
        <TouchableOpacity style={styles.pill} onPress={() => { setTempFrom(fromDate); setTempTo(toDate); setShowDateModal(true); }}>
          <Text style={styles.pillText}>Range</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.pill, styles.pillActive]} onPress={() => { setFromDate(todayStr); setToDate(todayStr); }}>
          <Text style={[styles.pillText, { color: '#fff' }]}>Today</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.pill, { borderColor: '#8B5CF6' }]} onPress={() => { setFromDate('2020-01-01'); setToDate(todayStr); }}>
          <Text style={[styles.pillText, { color: '#8B5CF6' }]}>All</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.countText}>{filtered.length} patient{filtered.length !== 1 ? 's' : ''}</Text>

      {/* List */}
      {loading ? <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} /> : (
        <FlatList data={filtered} keyExtractor={p => p.id.toString()} renderItem={renderPatient}
          contentContainerStyle={{ paddingBottom: 100 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" colors={['#17B9A1']} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyIcon}>🔍</Text>
              <Text style={styles.emptyText}>No patients found</Text>
              <Text style={styles.emptySubText}>Tap "All" to see all patients</Text>
            </View>
          }
        />
      )}

      {/* FAB — Add Patient */}
      <TouchableOpacity style={styles.fab} onPress={openAddPatient}>
        <Text style={styles.fabText}>+ Add Patient</Text>
      </TouchableOpacity>

      {/* ── Date range modal ── */}
      <Modal visible={showDateModal} transparent animationType="slide" onRequestClose={() => setShowDateModal(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>📅 Date Range</Text>
            <Text style={styles.modalLabel}>From (YYYY-MM-DD)</Text>
            <TextInput style={styles.modalInput} value={tempFrom} onChangeText={setTempFrom} placeholderTextColor="#475569" />
            <Text style={styles.modalLabel}>To (YYYY-MM-DD)</Text>
            <TextInput style={styles.modalInput} value={tempTo} onChangeText={setTempTo} placeholderTextColor="#475569" />
            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setShowDateModal(false)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.applyBtn} onPress={() => { setFromDate(tempFrom); setToDate(tempTo); setShowDateModal(false); }}>
                <Text style={styles.applyText}>Apply</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── Actions bottom sheet ── */}
      <Modal visible={showActions} transparent animationType="slide" onRequestClose={() => setShowActions(false)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setShowActions(false)}>
          <View style={styles.actionsSheet}>
            <Text style={styles.actionsName}>{selectedPatient?.patient_name}</Text>
            <View style={styles.actionsMetaRow}>
              <Text style={styles.actionsBarcode}>{selectedPatient?.barcode}</Text>
              {selectedPatient && (
                <View style={[styles.statusBadge, { borderColor: STATUS_CONFIG[selectedPatient.status]?.color ?? '#64748B' }]}>
                  <Text style={[styles.statusText, { color: STATUS_CONFIG[selectedPatient.status]?.color ?? '#64748B' }]}>
                    ● {STATUS_CONFIG[selectedPatient.status]?.label ?? selectedPatient.status}
                  </Text>
                </View>
              )}
            </View>
            {/* View Report — opens PDF; print & share available from the share sheet */}
            <TouchableOpacity style={styles.actionItem}
              onPress={() => selectedPatient && askHeader(h => viewReport(selectedPatient, h))} disabled={reportLoading}>
              <Text style={styles.actionIcon}>📄</Text>
              <Text style={styles.actionLabel}>View / Share Report</Text>
              {reportLoading ? <ActivityIndicator color="#17B9A1" size="small" /> : <Text style={styles.actionArrow}>›</Text>}
            </TouchableOpacity>

            {/* View Bill */}
            <TouchableOpacity style={styles.actionItem}
              onPress={() => selectedPatient && viewBill(selectedPatient)} disabled={reportLoading}>
              <Text style={styles.actionIcon}>💳</Text>
              <Text style={styles.actionLabel}>View / Share Bill</Text>
              <Text style={styles.actionArrow}>›</Text>
            </TouchableOpacity>

            {/* Create Bill */}
            <TouchableOpacity style={styles.actionItem}
              onPress={() => selectedPatient && createBill(selectedPatient)}>
              <Text style={styles.actionIcon}>🧾</Text>
              <Text style={[styles.actionLabel, { color: '#F97316' }]}>Create Bill</Text>
              <Text style={styles.actionArrow}>›</Text>
            </TouchableOpacity>

            {/* Edit */}
            <TouchableOpacity style={styles.actionItem}
              onPress={() => selectedPatient && openEditPatient(selectedPatient)}>
              <Text style={styles.actionIcon}>✏️</Text>
              <Text style={[styles.actionLabel, { color: '#17B9A1' }]}>Edit</Text>
              <Text style={styles.actionArrow}>›</Text>
            </TouchableOpacity>

            {/* Change Status */}
            <TouchableOpacity style={[styles.actionItem, { borderBottomWidth: 0 }]}
              onPress={() => { setShowActions(false); setTimeout(() => setShowStatusModal(true), 300); }}>
              <Text style={styles.actionIcon}>🔄</Text>
              <Text style={[styles.actionLabel, { color: '#17B9A1' }]}>Change Status</Text>
              <Text style={styles.actionArrow}>›</Text>
            </TouchableOpacity>

            {/* Delete Patient */}
            <TouchableOpacity style={styles.deleteItem}
              onPress={() => selectedPatient && deletePatient(selectedPatient)} disabled={deleting}>
              {deleting ? <ActivityIndicator color="#EF4444" size="small" /> : <Text style={styles.deleteItemText}>🗑  Delete Patient</Text>}
            </TouchableOpacity>

            <TouchableOpacity style={styles.sheetCancel} onPress={() => setShowActions(false)}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ── Change Status modal ── */}
      <Modal visible={showStatusModal} transparent animationType="slide" onRequestClose={() => setShowStatusModal(false)}>
        <View style={styles.overlay}>
          <View style={styles.statusSheet}>
            <Text style={styles.modalTitle}>🔄 Change Status</Text>
            <Text style={styles.actionsName}>{selectedPatient?.patient_name}</Text>
            <Text style={styles.actionsBarcode}>{selectedPatient?.barcode}</Text>
            <Text style={[styles.modalLabel, { marginTop: 12 }]}>Current:</Text>
            {selectedPatient && (
              <View style={[styles.statusBadge, { alignSelf: 'flex-start', marginBottom: 16, borderColor: STATUS_CONFIG[selectedPatient.status]?.color ?? '#64748B' }]}>
                <Text style={[styles.statusText, { color: STATUS_CONFIG[selectedPatient.status]?.color ?? '#64748B' }]}>
                  ● {STATUS_CONFIG[selectedPatient.status]?.label ?? selectedPatient.status}
                </Text>
              </View>
            )}
            <Text style={styles.modalLabel}>Advance to:</Text>
            <View style={{ gap: 8 }}>
              {STATUS_FLOW.map(s => (
                <TouchableOpacity key={s.key} style={[styles.statusOption, { borderColor: s.color }]}
                  onPress={() => changeStatus(s.key)} disabled={statusLoading}>
                  <Text style={[styles.statusOptionText, { color: s.color }]}>{s.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {statusLoading && <ActivityIndicator color="#17B9A1" style={{ marginVertical: 12 }} />}
            <TouchableOpacity style={styles.rejectBtn} onPress={rejectSample} disabled={statusLoading}>
              <Text style={styles.rejectBtnText}>⚠️  Reject Sample</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.sheetCancel} onPress={() => setShowStatusModal(false)}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── ADD PATIENT full-screen modal ── */}
      <Modal visible={showAddModal} animationType="slide" onRequestClose={() => setShowAddModal(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.addModalHeader}>
            <TouchableOpacity onPress={() => setShowAddModal(false)}>
              <Text style={styles.addModalClose}>✕</Text>
            </TouchableOpacity>
            <Text style={styles.addModalTitle}>{editingId != null ? 'Edit Patient' : 'Register New Patient'}</Text>
            <View style={{ width: 32 }} />
          </View>

          <ScrollView style={styles.addModalBody} keyboardShouldPersistTaps="handled">

            {/* Name — offers patients already registered */}
            <Text style={styles.fieldLabel}>Patient Name *</Text>
            <TextInput style={styles.fieldInput} value={form.patient_name}
              onChangeText={v => { setForm(f => ({ ...f, patient_name: v })); setNameOpen(true); }}
              placeholder="Full name" placeholderTextColor="#475569" autoCorrect={false} />
            {nameOpen && nameMatches.length > 0 && (
              <View style={styles.lookupBox}>
                <Text style={styles.lookupHead}>Already registered — tap to open for editing</Text>
                {nameMatches.map(p => (
                  <TouchableOpacity key={p.id} style={styles.lookupRow}
                    onPress={() => { setNameOpen(false); openEditPatient(p); }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <Text style={styles.lookupName}>{p.patient_name}</Text>
                      <Text style={styles.lookupMeta}>{p.age ?? '—'} / {p.gender || '—'}</Text>
                      <Text style={styles.lookupCode}>{p.barcode || '—'}</Text>
                    </View>
                    <Text style={styles.lookupMeta}>
                      📞 {p.phone || '—'}   ·   Registered {p.created_at ? formatDate(p.created_at) : '—'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {/* Age + Gender row */}
            <View style={styles.rowFields}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Age *</Text>
                <TextInput style={styles.fieldInput} value={form.age}
                  onChangeText={v => { setForm(f => ({ ...f, age: v })); if (formError) setFormError(null); }}
                  placeholder="35" placeholderTextColor="#475569" keyboardType="numeric" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Gender</Text>
                <View style={styles.genderRow}>
                  {['Male', 'Female', 'Other'].map(g => (
                    <TouchableOpacity key={g} style={[styles.genderBtn, form.gender === g && styles.genderBtnActive]}
                      onPress={() => setForm(f => ({ ...f, gender: g }))}>
                      <Text style={[styles.genderText, form.gender === g && { color: '#fff' }]}>{g[0]}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>

            {/* What the age counts. A baby is 20 days old, not 0 years old, and
                the report and the reference ranges both read this. */}
            <Text style={styles.fieldLabel}>Age in</Text>
            <View style={styles.genderRow}>
              {AGE_UNITS.map(u => (
                <TouchableOpacity key={u.key} style={[styles.genderBtn, form.age_unit === u.key && styles.genderBtnActive]}
                  onPress={() => setForm(f => ({ ...f, age_unit: u.key }))}>
                  <Text style={[styles.genderText, form.age_unit === u.key && { color: '#fff' }]}>{u.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Doctor */}
            <Text style={styles.fieldLabel}>Referral Doctor</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity style={[styles.fieldInput, { flex: 1, justifyContent: 'center' }]}
                onPress={() => { setDoctorSearch(''); setShowDoctorPicker(true); }}>
                <Text style={form.doctor_name ? styles.fieldInputText : { color: '#475569' }}>
                  {form.doctor_name || '-- Select doctor --'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.addDoctorBtn} onPress={() => setShowAddDoctor(true)}>
                <Text style={styles.addDoctorBtnText}>+</Text>
              </TouchableOpacity>
            </View>

            {/* Phone */}
            <Text style={styles.fieldLabel}>Phone</Text>
            <TextInput style={styles.fieldInput} value={form.phone}
              onChangeText={v => setForm(f => ({ ...f, phone: v }))}
              placeholder="10-digit mobile" placeholderTextColor="#475569" keyboardType="phone-pad" />

            {/* ABHA */}
            <Text style={styles.fieldLabel}>ABHA Number (14-digit health ID)</Text>
            <TextInput style={styles.fieldInput} value={form.abha_number}
              onChangeText={v => setForm(f => ({ ...f, abha_number: v }))}
              placeholder="91-1234-5678-9012" placeholderTextColor="#475569" />

            {/* Branch — shown for all, locked for franchise */}
            <Text style={styles.fieldLabel}>Branch{isFranchise ? ' (locked — set by franchise)' : (isBranchLocked ? ' (locked — your branch)' : '')}</Text>
            <TouchableOpacity
              style={[styles.fieldInput, (isFranchise || isBranchLocked) && { opacity: 0.5 }]}
              onPress={() => !isFranchise && !isBranchLocked && setShowBranchPicker(true)}
              disabled={isFranchise || isBranchLocked}
            >
              <Text style={(isBranchLocked || form.branch_id) ? styles.fieldInputText : { color: '#475569' }}>
                {branches.find(b => b.id === (isBranchLocked ? lockedBranchId : form.branch_id))?.name ?? '-- Select branch --'}
              </Text>
            </TouchableOpacity>

            {/* Franchise — shown for all, locked for franchise users */}
            <Text style={styles.fieldLabel}>Franchise {isFranchise ? '(auto-set)' : '(also used for B2B billing)'}</Text>
            <TouchableOpacity
              style={[styles.fieldInput, (isFranchise || isPhlebotomist) && { opacity: 0.5 }]}
              onPress={() => !isFranchise && !isPhlebotomist && setShowFranchisePicker(true)}
              disabled={isFranchise || isPhlebotomist}
            >
              <Text style={form.franchise_id ? styles.fieldInputText : { color: '#475569' }}>
                {(() => { const f = franchises.find(x => x.id === form.franchise_id); return f ? frLabel(f) : '-- Direct / Walk-in --'; })()}
              </Text>
            </TouchableOpacity>

            {formError && (
              <View style={styles.formErrorBox}>
                <Text style={styles.formErrorText}>⚠️ {formError}</Text>
              </View>
            )}

            {/* Barcode — auto-generated only, matches web (HC + 5 digits) */}
            <Text style={styles.fieldLabel}>
              Barcode {editingId != null ? '(locked after registration)' : '(auto-generated · HC + 5 digits)'}
            </Text>
            {editingId != null ? (
              <View style={[styles.fieldInput, { justifyContent: 'center', opacity: 0.5 }]}>
                <Text style={{ color: '#0F172A', fontSize: 14 }}>{form.barcode}</Text>
              </View>
            ) : (
              <View style={[styles.fieldInput, { justifyContent: 'center', opacity: 0.6 }]}>
                <Text style={{ color: '#64748B', fontSize: 14 }}>Assigned automatically on save</Text>
              </View>
            )}

            {/* Patient History */}
            <Text style={[styles.fieldLabel, { color: '#F59E0B', marginTop: 8 }]}>Patient History</Text>
            <View style={styles.checklistCard}>
              {([
                ['diabetic',      'Diabetic?'],
                ['on_medication', 'On medication?'],
                ['hypertension',  'Hypertension?'],
                ['fasting_sample','Fasting sample?'],
                ['pregnant',      'Pregnant?'],
              ] as [keyof typeof form.checklist, string][]).map(([key, label]) => (
                <View key={key} style={styles.checkRow}>
                  <Text style={styles.checkLabel}>{label}</Text>
                  <Switch value={form.checklist[key]}
                    onValueChange={v => setForm(f => ({ ...f, checklist: { ...f.checklist, [key]: v } }))}
                    trackColor={{ false: '#E2E8F0', true: '#F59E0B' }} thumbColor="#fff" />
                </View>
              ))}
            </View>

            {/* Note */}
            <Text style={styles.fieldLabel}>Note (optional)</Text>
            <TextInput style={[styles.fieldInput, { height: 80, textAlignVertical: 'top' }]}
              value={form.note} onChangeText={v => setForm(f => ({ ...f, note: v }))}
              placeholder="e.g. Confirm last meal time..." placeholderTextColor="#475569" multiline />

            {/* Buttons */}
            <View style={styles.regBtns}>
              {editingId != null ? (
                <TouchableOpacity style={[styles.regBtn, { backgroundColor: '#17B9A1', flex: 1 }]}
                  onPress={() => registerPatient(false)} disabled={submittingPatient}>
                  {submittingPatient ? <ActivityIndicator color="#fff" /> : <Text style={styles.regBtnText}>Save Changes</Text>}
                </TouchableOpacity>
              ) : (
                <>
                  <TouchableOpacity style={[styles.regBtn, { backgroundColor: '#F59E0B' }]}
                    onPress={() => registerPatient(false)} disabled={submittingPatient}>
                    {submittingPatient ? <ActivityIndicator color="#fff" /> : <Text style={styles.regBtnText}>Register Only</Text>}
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.regBtn, { backgroundColor: '#10B981' }]}
                    onPress={() => registerPatient(true)} disabled={submittingPatient}>
                    <Text style={styles.regBtnText}>Register & Bill →</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
            {/* clears the phone's navigation bar below Register Only / Register & Bill */}
            <View style={{ height: 72 }} />
          </ScrollView>
        </KeyboardAvoidingView>

        {/* Branch picker modal */}
        <Modal visible={showBranchPicker} transparent animationType="slide" onRequestClose={() => setShowBranchPicker(false)}>
          <View style={styles.overlay}>
            <View style={styles.modalBox}>
              <Text style={styles.modalTitle}>Select Branch</Text>
              <ScrollView style={{ maxHeight: 300 }}>
                <TouchableOpacity style={styles.patItem} onPress={() => { setForm(f => ({ ...f, branch_id: null })); setShowBranchPicker(false); }}>
                  <Text style={{ color: '#475569' }}>-- Select branch --</Text>
                </TouchableOpacity>
                {branches.map(b => (
                  <TouchableOpacity key={b.id} style={[styles.patItem, form.branch_id === b.id && styles.patItemSel]}
                    onPress={() => { setForm(f => ({ ...f, branch_id: b.id })); setFormError(null); setShowBranchPicker(false); }}>
                    <Text style={styles.patName}>{b.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setShowBranchPicker(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Franchise picker modal */}
        <Modal visible={showFranchisePicker} transparent animationType="slide" onRequestClose={() => setShowFranchisePicker(false)}>
          <View style={styles.overlay}>
            <View style={styles.modalBox}>
              <Text style={styles.modalTitle}>Select Franchise</Text>
              <TextInput style={styles.modalInput} value={franchiseSearch} onChangeText={setFranchiseSearch}
                placeholder="Search by name or code..." placeholderTextColor="#475569" autoFocus />
              <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
                {!franchiseSearch.trim() && (
                  <TouchableOpacity style={styles.patItem} onPress={() => { setForm(f => ({ ...f, franchise_id: null, organization_id: null })); setShowFranchisePicker(false); setFranchiseSearch(''); }}>
                    <Text style={{ color: '#475569' }}>-- Direct / Walk-in --</Text>
                  </TouchableOpacity>
                )}
                {[...franchises]
                  .filter(fr => frLabel(fr).toLowerCase().includes(franchiseSearch.trim().toLowerCase()))
                  .sort((a, b) => frLabel(a).localeCompare(frLabel(b)))
                  .map(fr => (
                  <TouchableOpacity key={fr.id} style={[styles.patItem, form.franchise_id === fr.id && styles.patItemSel]}
                    onPress={() => { setForm(f => ({ ...f, franchise_id: fr.id, organization_id: fr.id })); setFormError(null); setShowFranchisePicker(false); setFranchiseSearch(''); }}>
                    <Text style={styles.patName}>{frLabel(fr)}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TouchableOpacity style={styles.modalCancel} onPress={() => { setShowFranchisePicker(false); setFranchiseSearch(''); }}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Doctor picker modal */}
        <Modal visible={showDoctorPicker} transparent animationType="slide" onRequestClose={() => setShowDoctorPicker(false)}>
          <View style={styles.overlay}>
            <View style={styles.modalBox}>
              <Text style={styles.modalTitle}>Select Doctor</Text>
              <TextInput style={styles.modalInput} value={doctorSearch} onChangeText={setDoctorSearch}
                placeholder="Search doctors..." placeholderTextColor="#475569" autoFocus />
              <ScrollView style={{ maxHeight: 340 }}>
                <TouchableOpacity style={styles.patItem}
                  onPress={() => { setForm(f => ({ ...f, referral_doctor_id: null, doctor_name: '' })); setShowDoctorPicker(false); }}>
                  <Text style={{ color: '#475569', fontSize: 14 }}>-- None --</Text>
                </TouchableOpacity>
                {/* the commonest choice, and the same word the web form uses */}
                {(!doctorSearch.trim() || 'self'.includes(doctorSearch.trim().toLowerCase())) && (
                  <TouchableOpacity style={[styles.patItem, form.doctor_name === 'Self' && styles.patItemSel]}
                    onPress={() => { setForm(f => ({ ...f, referral_doctor_id: null, doctor_name: 'Self' })); setShowDoctorPicker(false); }}>
                    <Text style={styles.patName}>Self</Text>
                  </TouchableOpacity>
                )}
                {filteredDoctors.map(d => (
                  <TouchableOpacity key={d.id} style={[styles.patItem, form.referral_doctor_id === d.id && styles.patItemSel]}
                    onPress={() => { setForm(f => ({ ...f, referral_doctor_id: d.id, doctor_name: d.name })); setShowDoctorPicker(false); }}>
                    <Text style={styles.patName}>{d.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setShowDoctorPicker(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Add Doctor modal */}
        <Modal visible={showAddDoctor} transparent animationType="slide" onRequestClose={() => setShowAddDoctor(false)}>
          <View style={styles.overlay}>
            <View style={styles.modalBox}>
              <Text style={styles.modalTitle}>➕ Add Referral Doctor</Text>
              <Text style={[styles.modalLabel, { marginBottom: 12 }]}>
                Just a name — no login needed. Set commission % later in Doctors master.
              </Text>
              <Text style={styles.fieldLabel}>Doctor Name *</Text>
              <TextInput style={styles.modalInput} value={newDoctorName} onChangeText={setNewDoctorName}
                placeholder="Dr. Name" placeholderTextColor="#475569" autoFocus />
              <View style={styles.modalBtns}>
                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setShowAddDoctor(false); setNewDoctorName(''); }}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.applyBtn} onPress={saveNewDoctor} disabled={savingDoctor}>
                  {savingDoctor ? <ActivityIndicator color="#fff" /> : <Text style={styles.applyText}>Add Doctor</Text>}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </Modal>
    </View>
  );
}

// ────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  container:        { flex: 1, backgroundColor: '#F8FAFC' },
  searchWrap:       { padding: 12, paddingBottom: 8 },
  searchInput:      { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  dateBar:          { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 8, gap: 6 },
  dateText:         { flex: 1, color: '#94A3B8', fontSize: 12 },
  pill:             { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' },
  pillActive:       { backgroundColor: '#17B9A1', borderColor: '#17B9A1' },
  pillText:         { color: '#94A3B8', fontSize: 11, fontWeight: '600' },
  countText:        { color: '#475569', fontSize: 12, paddingHorizontal: 12, marginBottom: 4 },
  card:             { backgroundColor: '#FFFFFF', marginHorizontal: 12, marginBottom: 10, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  cardRow:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  barcode:          { color: '#64748B', fontSize: 12 },
  statusBadge:      { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1 },
  statusText:       { fontSize: 11, fontWeight: '700' },
  patientName:      { color: '#0F172A', fontSize: 16, fontWeight: 'bold', marginBottom: 6 },
  metaRow:          { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4, marginBottom: 8 },
  meta:             { color: '#64748B', fontSize: 12 },
  dot:              { color: '#E2E8F0', fontSize: 12 },
  testsRow:         { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  testChip:         { backgroundColor: '#F8FAFC', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: '#1E40AF' },
  testChipText:     { color: '#60A5FA', fontSize: 11 },
  cardFooter:       { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  registered:       { color: '#475569', fontSize: 11 },
  actionBtn:        { backgroundColor: '#17B9A1', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  actionBtnText:    { color: '#fff', fontSize: 12, fontWeight: '700' },
  fab:              { position: 'absolute', bottom: 20, right: 20, backgroundColor: '#17B9A1', paddingHorizontal: 20, paddingVertical: 14, borderRadius: 30, elevation: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.3, shadowRadius: 6 },
  fabText:          { color: '#fff', fontWeight: 'bold', fontSize: 15 },
  empty:            { alignItems: 'center', marginTop: 60 },
  emptyIcon:        { fontSize: 48 },
  emptyText:        { color: '#475569', fontSize: 16, marginTop: 12 },
  emptySubText:     { color: '#E2E8F0', fontSize: 13, marginTop: 6 },
  overlay:          { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:         { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24 },
  modalTitle:       { color: '#0F172A', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  modalLabel:       { color: '#94A3B8', fontSize: 13, marginBottom: 6 },
  modalInput:       { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 },
  modalBtns:        { flexDirection: 'row', gap: 12, marginTop: 4 },
  cancelBtn:        { flex: 1, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  cancelText:       { color: '#94A3B8', fontWeight: '600' },
  applyBtn:         { flex: 1, padding: 14, borderRadius: 10, backgroundColor: '#17B9A1', alignItems: 'center' },
  applyText:        { color: '#fff', fontWeight: '700' },
  actionsSheet:     { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32 },
  actionsMetaRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  actionsName:      { color: '#0F172A', fontSize: 16, fontWeight: 'bold' },
  actionsBarcode:   { color: '#64748B', fontSize: 12, marginBottom: 4 },
  actionItem:       { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  actionIcon:       { fontSize: 20, marginRight: 14, width: 28 },
  actionLabel:      { flex: 1, color: '#0F172A', fontSize: 15 },
  actionArrow:      { color: '#475569', fontSize: 20 },
  deleteItem:       { paddingVertical: 14, alignItems: 'center' },
  deleteItemText:   { color: '#EF4444', fontSize: 14, fontWeight: '700' },
  sheetCancel:      { marginTop: 4, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  sheetCancelText:  { color: '#EF4444', fontWeight: '700' },
  statusSheet:      { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32 },
  statusOption:     { padding: 14, borderRadius: 10, borderWidth: 1.5, alignItems: 'center' },
  statusOptionText: { fontSize: 15, fontWeight: '600' },
  rejectBtn:        { marginTop: 14, padding: 14, borderRadius: 10, backgroundColor: '#7F1D1D', borderWidth: 1, borderColor: '#EF4444', alignItems: 'center' },
  rejectBtnText:    { color: '#EF4444', fontWeight: '700', fontSize: 14 },
  // Add Patient modal
  addModalHeader:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: '#E2E8F0', paddingTop: 50 },
  addModalClose:    { color: '#94A3B8', fontSize: 20, padding: 4 },
  addModalTitle:    { color: '#0F172A', fontSize: 16, fontWeight: 'bold' },
  addModalBody:     { flex: 1, backgroundColor: '#F8FAFC', padding: 16 },
  fieldLabel:       { color: '#94A3B8', fontSize: 12, fontWeight: '600', marginBottom: 6, marginTop: 14 },
  formErrorBox:     { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', borderRadius: 8, padding: 10, marginTop: 14 },
  formErrorText:    { color: '#DC2626', fontSize: 12, fontWeight: '600' },
  lookupBox:        { marginTop: 6, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, overflow: 'hidden' },
  lookupHead:       { fontSize: 10, fontWeight: 'bold', letterSpacing: 0.7, color: '#64748B', backgroundColor: '#F8FAFC', paddingVertical: 6, paddingHorizontal: 10 },
  lookupRow:        { paddingVertical: 8, paddingHorizontal: 10, borderTopWidth: 1, borderTopColor: '#F1F5F9' },
  lookupName:       { fontSize: 14, fontWeight: 'bold', color: '#0F172A' },
  lookupMeta:       { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  lookupCode:       { fontSize: 12, fontWeight: 'bold', color: '#C2410C' },
  fieldInput:       { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  fieldInputText:   { color: '#0F172A', fontSize: 14 },
  rowFields:        { flexDirection: 'row', gap: 12 },
  genderRow:        { flexDirection: 'row', gap: 6 },
  genderBtn:        { flex: 1, padding: 11, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF', alignItems: 'center' },
  genderBtnActive:  { backgroundColor: '#17B9A1', borderColor: '#17B9A1' },
  genderText:       { color: '#94A3B8', fontWeight: '600' },
  addDoctorBtn:     { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, width: 46, alignItems: 'center', justifyContent: 'center' },
  addDoctorBtnText: { color: '#17B9A1', fontSize: 22, fontWeight: 'bold' },
  checklistCard:    { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0' },
  checkRow:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  checkLabel:       { color: '#0F172A', fontSize: 14 },
  regBtns:          { flexDirection: 'row', gap: 12, marginTop: 24 },
  regBtn:           { flex: 1, padding: 14, borderRadius: 12, alignItems: 'center' },
  regBtnText:       { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  // Shared
  patItem:          { padding: 14, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E2E8F0' },
  patItemSel:       { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  patName:          { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  modalCancel:      { marginTop: 12, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  modalCancelText:  { color: '#EF4444', fontWeight: '700' },
});
