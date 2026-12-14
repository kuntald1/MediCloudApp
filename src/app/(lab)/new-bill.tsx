import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, ActivityIndicator, Modal, Alert, Switch, Linking,
} from 'react-native';
import { useLocalSearchParams, router, useFocusEffect } from 'expo-router';
import { authHeader, API_BASE, getUser, getToken } from '../../../src/utils/auth';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as WebBrowser from 'expo-web-browser';
import * as Print from 'expo-print';
import { ageSexText } from '../../components/labelText';
import { scanBridge } from '../../scanBridge';
import bwipjs from '@bwip-js/react-native';

const inr = (n: number) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

interface Patient   { id: number; barcode: string; patient_name: string; organization_id: number | null; phone: string | null; age?: number | null; gender?: string | null; }
interface Test      { id: number; name: string; price: number; mrp: number; sample_type: string; sample_tube_id?: number | null; }
interface TestGroup { id: number; name: string; price: number; tests: { id: number; name: string }[]; test_ids?: number[]; }
interface Org       { id: number; name: string; }
interface Tube      { id: number; name: string; color: string; }

const TUBE_COLOR_MAP: Record<string, string> = {
  lavender: '#C4B5FD', yellow: '#FDE047', red: '#EF4444', blue: '#3B82F6',
  green: '#22C55E', purple: '#A855F7', gray: '#9CA3AF', grey: '#9CA3AF',
  pink: '#F472B6', orange: '#FB923C', black: '#1F2937',
};
const tubeDotColor = (name?: string) => {
  if (!name) return '#64748B';
  const trimmed = name.trim();
  if (trimmed.startsWith('#')) return trimmed; // backend already gave a hex color
  return TUBE_COLOR_MAP[trimmed.toLowerCase()] ?? '#64748B';
};

// ── Sample-label printing (client-side, no backend endpoint needed — the
// patient name, test name, and accession code are all already in app state).
// Each barcode is pre-rendered to a PNG data URL via @bwip-js/react-native
// (runs in the RN JS engine, no DOM needed) and embedded as a plain <img>,
// so the static HTML handed to expo-print needs no script execution at all
// — the native print renderer only paints static markup, it doesn't run JS.
interface LabelItem { patientName: string; testName: string; accession: string; ageSex?: string; }

async function renderBarcodeDataUri(text: string): Promise<string> {
  const result = await bwipjs.toDataURL({
    bcid: 'code128',
    text,
    scale: 3,
    height: 10,
    includetext: false,
  });
  return result.uri;
}

async function buildLabelsHtml(items: LabelItem[]): Promise<string> {
  const withBarcodes = await Promise.all(items.map(async (it) => ({
    ...it,
    barcodeUri: await renderBarcodeDataUri(it.accession),
  })));

  const labelBlocks = withBarcodes.map((it) => `
    <div class="label">
      <div class="test">${escapeHtml(it.testName)}</div>
      <div class="agesex">${it.patientName ? `<span class="pn">${escapeHtml(it.patientName)}</span>` : ''}${it.ageSex ? `<span class="ag">${escapeHtml(it.ageSex)}</span>` : ''}</div>
      <img class="barcode" src="${it.barcodeUri}" />
      <div class="code">${escapeHtml(it.accession)}</div>
    </div>
  `).join('');

  return `
  <!DOCTYPE html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: -apple-system, Helvetica, Arial, sans-serif; margin: 0; padding: 16px; }
        .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 0; }
        .label {
          text-align: center; padding: 20px 12px; border: 1px dashed #E2E8F0;
          break-inside: avoid; page-break-inside: avoid;
        }
        .patient { font-size: 15px; font-weight: 700; color: #0F172A; margin-bottom: 2px; }
        .test { font-size: 12px; font-weight: 800; color: #000; margin-bottom: 1px; }
        .agesex { font-size: 12px; font-weight: 800; color: #000; margin-bottom: 8px;
                  display: flex; flex-wrap: wrap; justify-content: center; align-items: baseline; gap: 0 8px; }
        .pn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
        .ag { white-space: nowrap; }
        .barcode { display: block; margin: 0 auto; width: 100%; height: 68px; }
        .code { font-size: 15px; font-weight: 800; color: #000; margin-top: 4px; letter-spacing: 0.5px; }
      </style>
    </head>
    <body>
      <div class="grid">
        ${labelBlocks}
      </div>
    </body>
  </html>`;
}

function escapeHtml(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
  ));
}

export default function NewBill() {
  const currentUser   = getUser();
  const isFranchise   = currentUser?.role === 'franchise';
  const allowDiscount = !isFranchise;
  const rawParams     = useLocalSearchParams();
  const patientIdParam = rawParams?.patient_id ? String(rawParams.patient_id) : null;
  // Bills → ✎ Edit opens this same screen on an existing bill: the picks are
  // ADDED to it instead of starting a new one, and its own lines can be removed.
  const editBillIdParam = rawParams?.edit_bill_id ? String(rawParams.edit_bill_id) : null;
  const pollRef       = useRef<ReturnType<typeof setInterval> | null>(null);

  const [patients, setPatients]   = useState<Patient[]>([]);
  const [tests, setTests]         = useState<Test[]>([]);
  const [groups, setGroups]       = useState<TestGroup[]>([]);
  const [orgs, setOrgs]           = useState<Org[]>([]);
  const [tubes, setTubes]         = useState<Tube[]>([]);
  const [loading, setLoading]     = useState(true);

  // Effective per-org pricing (Group/Org Pricing overrides) — keyed by test_id
  const [effectivePrices, setEffectivePrices] = useState<Record<number, { price: number; mrp: number; source: string }>>({});
  const [effectiveGroupPrices, setEffectiveGroupPrices] = useState<Record<number, { price: number; mrp: number; source: string }>>({});
  // Accession numbers keyed by TUBE, not by test: one physical tube carries one
  // barcode, so every test drawn into it shares a single number. Editable.
  const [accessions, setAccessions] = useState<Record<string, string>>({});
  const [touchedAccessionIds, setTouchedAccessionIds] = useState<Set<string>>(new Set());
  const [accessionsLoading, setAccessionsLoading] = useState(false);
  const [printing, setPrinting] = useState(false);

  const [patientId, setPatientId]       = useState<number | null>(null);
  const [pickedTests, setPickedTests]   = useState<Record<number,{name:string;price:number}>>({});
  const [pickedGroups, setPickedGroups] = useState<Record<number,TestGroup>>({});
  const [discType, setDiscType]         = useState<''|'flat'|'percent'>('');
  const [discVal, setDiscVal]           = useState('');
  const [onCredit, setOnCredit]         = useState(isFranchise);
  const [saving, setSaving]             = useState(false);
  const [lastBill, setLastBill]         = useState<any>(null);
  const [editBill, setEditBill]         = useState<any>(null);
  const [editBusy, setEditBusy]         = useState(false);
  const [waPhone, setWaPhone]           = useState('');
  const [waBusy, setWaBusy]             = useState(false);
  const [payingMethod, setPayingMethod] = useState<string|null>(null);
  const [payAmt, setPayAmt] = useState('');   // how much to collect now — full due by default, editable for part payment
  const [waiting, setWaiting]           = useState(false); // polling for payment

  const [showPatientModal, setShowPatientModal] = useState(false);
  const [showDiscPicker, setShowDiscPicker]     = useState(false);
  const [patientSearch, setPatientSearch]       = useState('');
  const [testSearch, setTestSearch]             = useState('');
  // collapsible sections of the test picker; typing a search opens both
  const [openSec, setOpenSec]                   = useState<{ groups: boolean; tests: boolean }>({ groups: true, tests: false });
  useEffect(() => { if (testSearch.trim()) setOpenSec({ groups: true, tests: true }); }, [testSearch]);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  // Load master data — runs on every focus, not just first mount, so a
  // patient registered on another screen (e.g. via Register & Bill) shows up
  // immediately instead of requiring an app restart. Subsequent refetches are
  // silent (loading stays false) so the screen doesn't flash a spinner every
  // time the user navigates back to it.
  const loadData = useCallback(async () => {
    try {
      const h = authHeader();
      const [p, t, g, o, tb] = await Promise.all([
        fetch(`${API_BASE}/api/patients/`,         { headers: h }).then(r => r.ok ? r.json() : []),
        fetch(`${API_BASE}/api/b2b/tests`,          { headers: h }).then(r => r.ok ? r.json() : []),
        fetch(`${API_BASE}/api/b2b/test-groups`,    { headers: h }).then(r => r.ok ? r.json() : []),
        fetch(`${API_BASE}/api/b2b/organizations`,  { headers: h }).then(r => r.ok ? r.json() : []),
        fetch(`${API_BASE}/api/b2b/tubes`,          { headers: h }).then(r => r.ok ? r.json() : []),
      ]);
      setPatients(Array.isArray(p) ? p : []);
      setTests(Array.isArray(t) ? t : []);
      setGroups(Array.isArray(g) ? g : []);
      setOrgs(Array.isArray(o) ? o : []);
      setTubes(Array.isArray(tb) ? tb : []);
    } catch {
      // silent — keep whatever was already loaded
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  // Apply patient_id from the route params whenever it's present — covers
  // navigating here again with a different pre-selected patient (e.g. after
  // registering a new patient and tapping "Register & Bill" a second time).
  useEffect(() => {
    if (patientIdParam) {
      const pid = parseInt(patientIdParam);
      if (!isNaN(pid)) setPatientId(pid);
    }
  }, [patientIdParam]);

  const loadEditBill = useCallback(async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/billing/bills/${id}`, { headers: authHeader() });
      if (!res.ok) return;
      const b = await res.json();
      setEditBill(b);
      setPatientId(b.patient_id);
    } catch { /* leave the screen in new-bill mode */ }
  }, []);

  useEffect(() => {
    if (!editBillIdParam) { setEditBill(null); return; }
    setPickedTests({}); setPickedGroups({}); setAccessions({}); setLastBill(null);
    loadEditBill(editBillIdParam);
  }, [editBillIdParam, loadEditBill]);

  const onBillTestIds = new Set<number>(
    ((editBill?.items ?? []) as any[]).map(i => i.test_id).filter((x: any) => x != null));

  const patient  = patients.find(p => p.id === patientId) ?? null;
  const orgId    = patient?.organization_id ?? null;
  const orgName  = orgs.find(o => o.id === orgId)?.name ?? 'Direct / Walk-in';
  const tubeMap  = new Map(tubes.map(tb => [tb.id, tb]));
  const testById = new Map(tests.map(t => [t.id, t]));

  // Which key a test's accession number is allocated against. Must mirror the
  // backend's own grouping (routers/billing.py _tube_key_map) or the preview
  // won't match what gets saved. A test with no tube set can't be grouped.
  const tubeKeyForTest = (id: number) => {
    const t = testById.get(id);
    return t?.sample_tube_id != null ? `tube:${t.sample_tube_id}` : `test:${id}`;
  };
  const accForTest = (id: number) => accessions[tubeKeyForTest(id)] ?? '';

  // Which tests each accession number on the bill already covers — so typing one
  // of those numbers against a new test can say, in plain words, what tube it joins.
  const billAccNames: Record<string, string[]> = (() => {
    const m: Record<string, string[]> = {};
    ((editBill?.items ?? []) as any[]).forEach(it => {
      if (!it.accession_number) return;
      (m[it.accession_number] = m[it.accession_number] ?? []).push(it.test_name);
    });
    return m;
  })();

  const groupMemberIds = new Set(
    Object.values(pickedGroups).flatMap(g => (g.test_ids ?? g.tests.map(t => t.id)))
  );
  const groupSubtotal = Object.values(pickedGroups).reduce((s, g) => s + (effectiveGroupPrices[g.id]?.price ?? g.price ?? 0), 0);
  // Standalone tests use the org-resolved effective price when available (Group/Org Pricing
  // override), falling back to the base catalog price for walk-in patients or before resolve returns.
  const testSubtotal  = Object.entries(pickedTests).reduce(
    (s, [tid, t]) => s + (effectivePrices[Number(tid)]?.price ?? t.price ?? 0), 0
  );
  const subtotal      = groupSubtotal + testSubtotal;

  const discAmount = (() => {
    if (!allowDiscount || !discType || !discVal) return 0;
    const v = Number(discVal) || 0;
    if (discType === 'flat')    return Math.min(v, subtotal);
    if (discType === 'percent') return Math.round(subtotal * (v / 100) * 100) / 100;
    return 0;
  })();
  const total = Math.max(0, subtotal - discAmount);

  const toggleGroup = (g: TestGroup) => {
    if (pickedGroups[g.id]) {
      setPickedGroups(prev => { const n = {...prev}; delete n[g.id]; return n; });
    } else {
      setPickedGroups(prev => ({ ...prev, [g.id]: g }));
      const ids = g.test_ids ?? g.tests.map(t => t.id);
      setPickedTests(prev => { const n = {...prev}; ids.forEach(id => delete n[id]); return n; });
    }
  };

  const toggleTest = (t: Test) => {
    if (groupMemberIds.has(t.id)) { Alert.alert('In group', `${t.name} is already in a selected group`); return; }
    if (onBillTestIds.has(t.id)) { Alert.alert('Already billed', `${t.name} is already on this bill`); return; }
    if (pickedTests[t.id]) {
      setPickedTests(prev => { const n = {...prev}; delete n[t.id]; return n; });
    } else {
      setPickedTests(prev => ({ ...prev, [t.id]: { name: t.name, price: t.price } }));
    }
  };

  // ── Resolve effective pricing for the whole test catalog as soon as the
  // patient's org is known — matches web: the New Bill page loads that
  // organization's pricing immediately on patient selection. Direct/Walk-in
  // patients (no org) simply fall back to base price everywhere below.
  const catalogIdsKey = tests.map(t => t.id).sort((a, b) => a - b).join(',');
  useEffect(() => {
    const ids = tests.map(t => t.id);
    if (!orgId || ids.length === 0) { setEffectivePrices({}); return; }
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams();
        params.set('organization_id', String(orgId));
        params.set('test_ids', ids.join(','));
        const res = await fetch(`${API_BASE}/api/billing/resolve?${params.toString()}`, { headers: authHeader() });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data)) return;
        const map: Record<number, { price: number; mrp: number; source: string }> = {};
        data.forEach((r: any) => { map[r.test_id] = { price: r.price, mrp: r.mrp, source: r.source }; });
        setEffectivePrices(map);
      } catch { /* keep base prices on failure */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, catalogIdsKey]);

  // ── Resolve effective pricing for the whole TEST GROUP (panel) catalog as
  // soon as the patient's org is known — same "load on patient selection"
  // behavior as individual tests above.
  const groupCatalogIdsKey = groups.map(g => g.id).sort((a, b) => a - b).join(',');
  useEffect(() => {
    const ids = groups.map(g => g.id);
    if (!orgId || ids.length === 0) { setEffectiveGroupPrices({}); return; }
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams();
        params.set('organization_id', String(orgId));
        params.set('group_ids', ids.join(','));
        const res = await fetch(`${API_BASE}/api/billing/resolve-groups?${params.toString()}`, { headers: authHeader() });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data)) return;
        const map: Record<number, { price: number; mrp: number; source: string }> = {};
        data.forEach((r: any) => { map[r.group_id] = { price: r.price, mrp: r.mrp, source: r.source }; });
        setEffectiveGroupPrices(map);
      } catch { /* keep base prices on failure */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, groupCatalogIdsKey]);


  // ── Auto-generate per-test accession numbers (barcode + suffix letter) for
  // every individual test in the bill — standalone tests and every group
  // member. Always re-fetches ONE fresh, fully-sequential batch sized to the
  // current total test count (next-accessions has no memory of earlier
  // suggestions until a bill is actually saved, so incremental per-test calls
  // would each restart at "A" — this is why it must be a single combined call).
  // Values the person has manually typed are tracked separately and never
  // overwritten by a re-fetch.
  const orderedIndividualIds = [
    ...Object.values(pickedGroups).flatMap(g => g.test_ids ?? g.tests.map(mt => mt.id)),
    ...Object.keys(pickedTests).map(Number),
  ];

  const nameForTest = (id: number) =>
    testById.get(id)?.name
    ?? Object.values(pickedGroups).flatMap(g => g.tests ?? []).find(mt => mt.id === id)?.name
    ?? `Test #${id}`;

  // One row per physical tube — the unit an accession number, a label and a barcode belong to.
  const sampleGroups = (() => {
    const byKey = new Map<string, { key: string; tube: Tube | null; testIds: number[]; names: string[] }>();
    orderedIndividualIds.forEach(id => {
      const k = tubeKeyForTest(id);
      if (!byKey.has(k)) {
        const t = testById.get(id);
        const tb = t?.sample_tube_id != null ? tubeMap.get(t.sample_tube_id) ?? null : null;
        byKey.set(k, { key: k, tube: tb, testIds: [], names: [] });
      }
      const g = byKey.get(k)!;
      g.testIds.push(id);
      g.names.push(nameForTest(id));
    });
    return Array.from(byKey.values());
  })();
  // Two tubes on one bill cannot share an accession number. Edit Bill already
  // says so in red while you type; New Bill used to stay quiet until Save, so
  // the clash was only found after filling the whole form.
  const dupAccKeys = (() => {
    const count: Record<string, number> = {};
    sampleGroups.forEach(g => {
      const c = (accessions[g.key] ?? '').trim().toUpperCase();
      if (c) count[c] = (count[c] ?? 0) + 1;
    });
    const out = new Set<string>();
    sampleGroups.forEach(g => {
      const c = (accessions[g.key] ?? '').trim().toUpperCase();
      if (c && count[c] > 1) out.add(g.key);
    });
    return out;
  })();
  const sampleKeys = sampleGroups.map(g => g.key);
  const sampleKeysKey = sampleKeys.join(',');
  useEffect(() => {
    if (editBill) return;   // edit mode: the server assigns, joining an existing tube where it can
    if (!patient?.barcode || sampleKeys.length === 0) {
      if (sampleKeys.length === 0) { setAccessions({}); setTouchedAccessionIds(new Set()); }
      return;
    }
    let cancelled = false;
    (async () => {
      setAccessionsLoading(true);
      try {
        const res = await fetch(
          `${API_BASE}/api/billing/next-accessions?barcode=${encodeURIComponent(patient.barcode)}&count=${sampleKeys.length}`,
          { headers: authHeader() }
        );
        if (!res.ok) return;
        const data = await res.json();
        const codes: string[] = Array.isArray(data?.accessions) ? data.accessions : [];
        if (cancelled) return;
        setAccessions(prev => {
          const next: Record<string, string> = {};
          let codeIdx = 0;
          sampleKeys.forEach(k => {
            if (touchedAccessionIds.has(k) && prev[k]) {
              next[k] = prev[k]; // keep the person's manual edit as-is
            } else if (codes[codeIdx]) {
              next[k] = codes[codeIdx];
              codeIdx += 1;
            }
          });
          return next;
        });
      } catch { /* leave those tests without a suggested code — still editable manually */ }
      finally { if (!cancelled) setAccessionsLoading(false); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient?.barcode, sampleKeysKey]);

  // Edit mode: every tube being added gets its own new number. To draw a test into
  // a tube already on the bill, type that tube's number over it — allowed on purpose.
  useEffect(() => {
    if (!editBill || !patient?.barcode || sampleKeys.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/billing/next-accessions?barcode=${encodeURIComponent(patient.barcode)}&count=${sampleKeys.length}`,
          { headers: authHeader() });
        if (!res.ok) return;
        const data = await res.json();
        const codes: string[] = Array.isArray(data?.accessions) ? data.accessions : [];
        if (cancelled) return;
        setAccessions(prev => {
          const next = { ...prev }; let i = 0;
          sampleKeys.forEach(k => {
            if (touchedAccessionIds.has(k) && prev[k]) return;   // keep a manual edit
            if (codes[i]) { next[k] = codes[i]; i += 1; }
          });
          return next;
        });
      } catch { /* the boxes stay editable by hand */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editBill?.id, patient?.barcode, sampleKeysKey]);

  // Refresh bill from API
  const refreshBill = useCallback(async (id: number) => {
    try {
      const tok = getToken();
      if (!tok) return null;
      const res = await fetch(`${API_BASE}/api/billing/bills/${id}`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (res.ok) { const b = await res.json(); setLastBill(b); return b; }
    } catch {}
    return null;
  }, []);

  // Download receipt PDF WITH auth token, then open share sheet
  const openReceipt = useCallback(async (billId: number, billNo: string) => {
    try {
      const token   = getToken();
      const fileUri = FileSystem.cacheDirectory + `Receipt_${billNo}.pdf`;
      const dl = await FileSystem.downloadAsync(
        `${API_BASE}/api/billing/bills/${billId}/receipt`,
        fileUri,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (dl.status !== 200) { Alert.alert('Error', 'Could not fetch receipt'); return; }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(dl.uri, { mimeType: 'application/pdf', dialogTitle: `Receipt ${billNo}` });
      } else {
        Alert.alert('Saved', `Receipt saved: ${dl.uri}`);
      }
    } catch (e: any) {
      Alert.alert('Error', 'Receipt failed: ' + e.message);
    }
  }, []);

  // Poll payment status
  const startPolling = useCallback((plinkId: string, billId: number) => {
    setWaiting(true);
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const tok = getToken();
        if (!tok) return; // no token yet, skip this tick
        const res = await fetch(`${API_BASE}/api/billing/payment-link/${plinkId}/status`, {
          headers: { Authorization: `Bearer ${tok}` },
        });
        if (!res.ok) return;
        const st = await res.json();
        if (st && st.paid) {
          if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
          setWaiting(false);
          const updated = await refreshBill(billId);
          Alert.alert('✅ Payment received!', updated ? `${inr(updated.total)} received` : 'Payment confirmed');
        }
      } catch (e) {
        // network hiccup — keep polling silently
      }
    }, 4000);
  }, [refreshBill]);

  const stopWaiting = () => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setWaiting(false);
  };

  // Cash / UPI
  // the amount box always starts at the full remaining due — for a new bill, and
  // again after each part payment, so the next instalment is pre-filled.
  useEffect(() => {
    if (!lastBill) { setPayAmt(''); return; }
    const d = Math.max(0, (lastBill.total || 0) - (lastBill.paid || 0));
    setPayAmt(d > 0 ? String(d) : '');
  }, [lastBill?.id, lastBill?.paid, lastBill?.total]);

  const payCashUpi = async (method: 'cash' | 'upi') => {
    if (!lastBill) return;
    const due = Math.max(0, (lastBill.total || 0) - (lastBill.paid || 0));
    if (due <= 0) return;
    // part payment: collect whatever was typed, never more than what's actually due
    const amount = Math.round(Math.min(Number(payAmt) || 0, due) * 100) / 100;
    if (amount <= 0) { Alert.alert('Enter an amount', 'Type how much you are collecting now.'); return; }
    setPayingMethod(method);
    try {
      const res = await fetch(`${API_BASE}/api/billing/bills/${lastBill.id}/payments`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, amount }),
      });
      if (!res.ok) throw new Error('Payment failed');
      const updated = await res.json();
      setLastBill(updated);
      const left = Math.max(0, (updated.total || 0) - (updated.paid || 0));
      Alert.alert('✅ Paid', left > 0
        ? `${inr(amount)} recorded (${method.toUpperCase()})\n${inr(left)} still due`
        : `${inr(amount)} recorded (${method.toUpperCase()})`);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setPayingMethod(null); }
  };

  // Razorpay — create payment link → open in browser → poll for completion
  const payRazorpay = async () => {
    if (!lastBill) return;
    setPayingMethod('razorpay');
    try {
      const tok = getToken();
      const res = await fetch(`${API_BASE}/api/billing/bills/${lastBill.id}/payment-link`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.detail ?? 'Could not create payment link');
      }
      const data = await res.json();
      // Response: { id (=plink_id), short_url, amount, bill_no }
      if (data.short_url) {
        // Start polling BEFORE opening browser so we catch the payment
        if (data.id) startPolling(data.id, lastBill.id);  // 'id' is the plink_id
        // Open in in-app browser (keeps app alive → no logout, polling continues)
        await WebBrowser.openBrowserAsync(data.short_url);
        // When user closes the in-app browser, polling is still running
      } else {
        throw new Error('No payment URL returned');
      }
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setPayingMethod(null); }
  };

  // WhatsApp — send bill link → poll
  const sendWhatsApp = async () => {
    if (!lastBill || !waPhone.trim()) { Alert.alert('Error', 'Enter WhatsApp number'); return; }
    setWaBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/billing/bills/${lastBill.id}/send-whatsapp`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_number: waPhone.trim(), include_payment_link: true, save_patient_phone: true }),
      });
      if (!res.ok) throw new Error('WhatsApp send failed');
      const out = await res.json();
      Alert.alert('✅ Sent!', `Payment link sent to ${waPhone.trim()}`);
      if (out.plink_id) startPolling(out.plink_id, lastBill.id);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setWaBusy(false); }
  };

  // Generate bill
  // Put the current picks on the bill being edited. The server prices them
  // against the bill's own organization, gives a test that joins a tube already
  // drawn for this bill that tube's accession number, and posts the difference
  // to the organization's ledger when the bill sits on its credit statement.
  const addToBill = async () => {
    if (!editBill) return;
    const hasPicks = Object.keys(pickedTests).length > 0 || Object.keys(pickedGroups).length > 0;
    if (!hasPicks) { Alert.alert('Error', 'Add at least one test'); return; }
    setEditBusy(true);
    const body = JSON.stringify({
      test_ids:  Object.keys(pickedTests).map(Number),
      group_ids: Object.keys(pickedGroups).map(Number),
      accessions: Object.fromEntries(sampleGroups.flatMap(g =>
        (accessions[g.key] ?? '').trim()
          ? g.testIds.map(id => [String(id), (accessions[g.key] ?? '').trim()])
          : [])),
    });
    try {
      const pre = await fetch(`${API_BASE}/api/billing/bills/${editBill.id}/items?dry_run=true`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body });
      const sum = await pre.json();
      if (!pre.ok) throw new Error(sum.detail ?? 'Could not price these tests');
      const lines = (sum.added ?? []).map((a: any) => `• ${a.test_name}${a.price ? '  ' + inr(a.price) : ''}`).join('\n');
      const ledger = sum.ledger_change > 0 ? `\n\n${editBill.organization_name ?? orgName}'s ledger: + ${inr(sum.ledger_change)}` : '';
      const shares = (sum.shares_tubes ?? []).length
        ? `\n\nGoing into tubes already on this bill: ${(sum.shares_tubes ?? []).join(', ')}` : '';
      Alert.alert(
        `Add to ${editBill.bill_no}?`,
        `${lines}${shares}\n\nTotal ${inr(sum.old_total)} → ${inr(sum.new_total)}\nPaid ${inr(sum.paid)} · Due ${inr(sum.new_due)}${ledger}`,
        [
          { text: 'Cancel', style: 'cancel', onPress: () => setEditBusy(false) },
          { text: 'Add', onPress: async () => {
              try {
                const res = await fetch(`${API_BASE}/api/billing/bills/${editBill.id}/items`, {
                  method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body });
                const data = await res.json();
                if (!res.ok) throw new Error(data.detail ?? 'Could not add');
                setEditBill(data);
                setPickedTests({}); setPickedGroups({}); setAccessions({}); setTouchedAccessionIds(new Set());
                Alert.alert('Added', `${editBill.bill_no} is now ${inr(data.total)}`);
              } catch (e: any) { Alert.alert('Error', e.message); }
              finally { setEditBusy(false); }
            } },
        ]);
    } catch (e: any) { Alert.alert('Error', e.message); setEditBusy(false); }
  };

  // Take one line off the bill — same endpoint and same rules the Bills screen
  // uses: admin only, collected/received only, money and ledger follow.
  const removeFromBill = async (item: any) => {
    if (!editBill) return;
    setEditBusy(true);
    try {
      const pre = await fetch(`${API_BASE}/api/billing/bills/${editBill.id}/items/${item.id}/remove?dry_run=true`, {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      const sum = await pre.json();
      if (!pre.ok) throw new Error(sum.detail ?? 'Could not remove');
      const refund = sum.refund > 0 ? `\n\nRefund to patient: ${inr(sum.refund)}` : '';
      const ledger = sum.ledger_change ? `\n${editBill.organization_name ?? orgName}'s ledger: ${sum.ledger_change > 0 ? '+ ' : '– '}${inr(Math.abs(sum.ledger_change))}` : '';
      const warn = sum.reported ? '\n\n⚠ This test already has a report.' : '';
      Alert.alert(
        `Remove ${sum.label}?`,
        `Total ${inr(sum.old_total)} → ${inr(sum.new_total)}${refund}${ledger}${warn}`,
        [
          { text: 'Cancel', style: 'cancel', onPress: () => setEditBusy(false) },
          { text: 'Remove', style: 'destructive', onPress: async () => {
              try {
                const res = await fetch(`${API_BASE}/api/billing/bills/${editBill.id}/items/${item.id}/remove`, {
                  method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
                const data = await res.json();
                if (!res.ok) throw new Error(data.detail ?? 'Could not remove');
                setEditBill(data);
                Alert.alert('Removed', sum.refund > 0
                  ? `${sum.label} removed · refund ${inr(sum.refund)}`
                  : `${sum.label} removed · now ${inr(data.total)}`);
              } catch (e: any) { Alert.alert('Error', e.message); }
              finally { setEditBusy(false); }
            } },
        ]);
    } catch (e: any) { Alert.alert('Error', e.message); setEditBusy(false); }
  };

  const generate = async () => {
    if (!patientId) { Alert.alert('Error', 'Select a patient'); return; }
    const hasItems = Object.keys(pickedTests).length > 0 || Object.keys(pickedGroups).length > 0;
    if (!hasItems) { Alert.alert('Error', 'Add at least one test'); return; }

    // Client-side duplicate-accession check — mirrors the backend's own validation
    // so the person gets the same clear message without a round trip.
    const seen = new Set<string>();
    for (const g of sampleGroups) {
      const code = (accessions[g.key] ?? '').trim();
      const label = g.tube?.name ?? g.names[0] ?? 'this sample';
      if (!code) {
        Alert.alert('Missing accession number', `Please enter an accession number for the ${label} sample.`);
        return;
      }
      if (seen.has(code)) {
        Alert.alert('Duplicate accession number', `Accession number '${code}' is already in use — please choose a different one for the ${label} sample.`);
        return;
      }
      seen.add(code);
    }

    setSaving(true);
    try {
      const payload = {
        patient_id: patientId,
        organization_id: orgId,
        test_ids:  Object.keys(pickedTests).map(Number),
        group_ids: Object.keys(pickedGroups).map(Number),
        discount_type:  allowDiscount ? (discType || null) : null,
        discount_value: allowDiscount ? (Number(discVal) || 0) : 0,
        on_credit: isFranchise ? !!orgId : (onCredit && !!orgId),
        // the API still takes {test_id: accession}; every test on a tube carries that tube's number
        accessions: Object.fromEntries(sampleGroups.flatMap(g =>
          g.testIds.map(id => [String(id), (accessions[g.key] ?? '').trim()]))),
      };
      const res = await fetch(`${API_BASE}/api/billing/bills`, {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail ?? JSON.stringify(data));
      setLastBill(data);
      setPickedTests({}); setPickedGroups({}); setDiscType(''); setDiscVal('');
      setAccessions({}); setEffectivePrices({}); setTouchedAccessionIds(new Set());
      setWaPhone(patient?.phone ?? '');
      // The money receipt is produced for every bill, paid or on credit — the
      // web does the same on Generate Bill. Opening it from the alert keeps the
      // share sheet from fighting the alert for the screen.
      Alert.alert('✅ Bill Created', `${data.bill_no}  ·  ${inr(data.total)}`,
        [{ text: 'Open Receipt', onPress: () => openReceipt(data.id, data.bill_no) }]);
    } catch (e: any) { Alert.alert('Error', e.message); }
    finally { setSaving(false); }
  };

  const resetForm = () => {
    setPatientId(null); setPickedTests({}); setPickedGroups({});
    setDiscType(''); setDiscVal(''); setOnCredit(isFranchise);
    setLastBill(null); setWaPhone(''); stopWaiting();
    setAccessions({}); setEffectivePrices({}); setTouchedAccessionIds(new Set());
  };


  // ── Scan a pre-printed tube label straight into its accession box.
  // The camera is its own full-screen route and hands the code back through
  // scanBridge once this screen is focused again, so the tube that asked for
  // the scan is remembered in a ref rather than in state (state would be stale
  // by the time the subscription fires).
  const scanTargetRef = useRef<string | null>(null);
  const [scanningFor, setScanningFor] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => scanBridge.subscribe((scanned) => {
      const key = scanTargetRef.current;
      scanTargetRef.current = null;
      setScanningFor(null);
      const code = (scanned ?? '').trim().toUpperCase();
      if (!key || !code) return;
      setAccessions(prev => ({ ...prev, [key]: code }));
      // mark it hand-set, so the auto-numbering never writes over the sticker
      // the tube is actually wearing
      setTouchedAccessionIds(prev => new Set(prev).add(key));
    }), [])
  );

  const scanIntoSample = (key: string) => {
    scanTargetRef.current = key;
    setScanningFor(key);
    scanBridge.clear();      // drop anything left from an abandoned scan
    router.push('/scan-camera' as any);
  };

  // Print a single tube's barcode label
  const printOneSample = async (g: { key: string; tube: Tube | null; names: string[] }) => {
    const code = accessions[g.key];
    const label = g.tube?.name ?? g.names[0] ?? 'this sample';
    if (!code) { Alert.alert('No accession number yet', `Enter or wait for an accession number for the ${label} sample before printing.`); return; }
    setPrinting(true);
    try {
      const html = await buildLabelsHtml([{
        patientName: patient?.patient_name ?? 'Patient',
        testName: g.names.join(', '),
        ageSex: ageSexText(patient?.age, patient?.gender, (patient as any)?.age_unit),
        accession: code,
      }]);
      await Print.printAsync({ html });
    } catch (e: any) {
      Alert.alert('Print failed', e.message ?? 'Could not generate the barcode label');
    } finally { setPrinting(false); }
  };

  // Print every tube's label in the current bill in one go — a tube carrying
  // several tests is still one sticker.
  const printAllSamples = async () => {
    const items: LabelItem[] = sampleGroups
      .filter(g => accessions[g.key])
      .map(g => ({
        patientName: patient?.patient_name ?? 'Patient',
        testName: g.names.join(', '),
        ageSex: ageSexText(patient?.age, patient?.gender, (patient as any)?.age_unit),
        accession: accessions[g.key],
      }));
    if (items.length === 0) { Alert.alert('Nothing to print', 'Add tests and wait for accession numbers to be generated first.'); return; }
    setPrinting(true);
    try {
      const html = await buildLabelsHtml(items);
      await Print.printAsync({ html });
    } catch (e: any) {
      Alert.alert('Print failed', e.message ?? 'Could not generate the barcode labels');
    } finally { setPrinting(false); }
  };

  const filteredPats   = patients.filter(p =>
    p.patient_name.toLowerCase().includes(patientSearch.toLowerCase()) ||
    p.barcode.toLowerCase().includes(patientSearch.toLowerCase())
  );
  const filteredGroups = groups.filter(g => !testSearch || g.name.toLowerCase().includes(testSearch.toLowerCase()));
  const filteredTests  = tests.filter(t => !testSearch || t.name.toLowerCase().includes(testSearch.toLowerCase()));
  const hasItems = Object.keys(pickedTests).length > 0 || Object.keys(pickedGroups).length > 0;
  const due    = lastBill ? Math.max(0, (lastBill.total || 0) - (lastBill.paid || 0)) : 0;
  const isPaid = lastBill && due <= 0;

  if (loading) return (
    <View style={styles.loading}>
      <ActivityIndicator color="#17B9A1" size="large" />
      <Text style={styles.loadingText}>Loading...</Text>
    </View>
  );

  return (
    <ScrollView style={styles.container} keyboardShouldPersistTaps="handled">

      {/* PATIENT */}
      <View style={styles.sectionCard}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeaderIcon}>🧑‍⚕️</Text>
          <Text style={styles.sLabel}>PATIENT</Text>
        </View>
        {editBill ? (
          <View style={styles.editBanner}>
            <Text style={styles.editBannerTitle}>✎ Editing {editBill.bill_no}</Text>
            <Text style={styles.editBannerSub}>
              {editBill.patient_name} · {editBill.items?.length ?? 0} test(s)
            </Text>
            <Text style={styles.editBannerSub}>
              Total {inr(editBill.total)} · Paid {inr(editBill.paid)} · Due {inr(Math.max(0, (editBill.total || 0) - (editBill.paid || 0)))}
            </Text>
            <TouchableOpacity style={styles.editDoneBtn} onPress={() => router.replace('/(lab)/bills')}>
              <Text style={styles.editDoneText}>← Done — back to Bills</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity style={styles.selector} onPress={() => setShowPatientModal(true)}>
            <Text style={patient ? styles.selVal : styles.selPh} numberOfLines={1}>
              {patient ? `${patient.patient_name}  ·  ${patient.barcode}` : 'Select patient...'}
            </Text>
            <Text style={styles.arrow}>▾</Text>
          </TouchableOpacity>
        )}
        {patient && (
          <Text style={[styles.billingTo, { color: orgId ? '#6366f1' : '#64748B' }]}>
            {orgId ? '🏥' : '🚶'} Billing to: {orgName}
          </Text>
        )}
      </View>

      {/* ALREADY ON THIS BILL — edit mode only */}
      {editBill && (
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionHeaderIcon}>🧾</Text>
            <Text style={styles.sLabel}>ALREADY ON THIS BILL ({editBill.items?.length ?? 0})</Text>
          </View>
          {(editBill.items ?? []).map((it: any) => {
            const removable = ['collected', 'received'].includes(String(it.status ?? 'collected').toLowerCase());
            return (
              <View key={it.id} style={styles.onBillRow}>
                {removable ? (
                  <TouchableOpacity style={styles.onBillRemove} disabled={editBusy} onPress={() => removeFromBill(it)}>
                    <Text style={styles.onBillRemoveText}>×</Text>
                  </TouchableOpacity>
                ) : (
                  <View style={styles.onBillLocked}><Text style={styles.onBillLockedText}>🔒</Text></View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.onBillName}>{it.test_name}</Text>
                  <Text style={styles.onBillSub}>
                    {String(it.status ?? '')}{it.accession_number ? `  ·  ${it.accession_number}` : ''}
                    {it.package_name ? `  ·  ${it.package_name}` : ''}
                  </Text>
                </View>
                <Text style={styles.onBillPrice}>{inr(it.price)}</Text>
              </View>
            );
          })}
          <Text style={styles.editHint}>
            A test that has moved past Received shows 🔒 and can no longer be removed.
          </Text>
        </View>
      )}

      {/* TESTS */}
      {patientId && (
        <>
          <View style={styles.sectionCard}>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionHeaderIcon}>🧪</Text>
              <Text style={styles.sLabel}>ADD TESTS</Text>
            </View>
            <TextInput style={styles.searchInput} value={testSearch} onChangeText={setTestSearch}
              placeholder="🔍  Search tests or groups..." placeholderTextColor="#475569" />

            {/* two collapsible sections while the search box is empty */}
            {!testSearch.trim() && (<>
            {/* TEST GROUPS — collapsible */}
            <TouchableOpacity style={[styles.secHead, openSec.groups && styles.secHeadOpen]} activeOpacity={0.8}
              onPress={() => setOpenSec(o => ({ ...o, groups: !o.groups }))}>
              <View style={[styles.secIcon, { backgroundColor: '#F973161A' }]}><Text style={styles.secIconText}>📦</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.secTitle}>Test Groups</Text>
                <Text style={styles.secSub}>{filteredGroups.length} {testSearch ? 'matching' : 'available'}</Text>
              </View>
              {Object.keys(pickedGroups).length > 0 && (
                <View style={styles.secCount}><Text style={styles.secCountText}>{Object.keys(pickedGroups).length} added</Text></View>
              )}
              <Text style={[styles.secChevron, openSec.groups && styles.secChevronOpen]}>›</Text>
            </TouchableOpacity>
            {openSec.groups && (
              <View style={styles.secBody}>
                {filteredGroups.length === 0 && <Text style={styles.pickEmpty}>No test groups found.</Text>}
                {filteredGroups.map(g => {
                  const sel = !!pickedGroups[g.id];
                  const groupListPrice = effectiveGroupPrices[g.id]?.price ?? g.price;
                  const groupListOverridden = effectiveGroupPrices[g.id]?.source === 'group' || effectiveGroupPrices[g.id]?.source === 'organization';
                  return (
                    <TouchableOpacity key={g.id} style={[styles.pickCard, sel && styles.pickCardSel]} activeOpacity={0.8} onPress={() => toggleGroup(g)}>
                      <View style={[styles.pickCheck, sel && styles.pickCheckOn]}>{sel && <Text style={styles.pickCheckMark}>✓</Text>}</View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickName}>{g.name}</Text>
                        <Text style={styles.pickSub} numberOfLines={2}>{g.tests.length} tests · {g.tests.map(t => t.name).join(' · ')}</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 3 }}>
                        <Text style={styles.pickPrice}>{inr(groupListPrice)}</Text>
                        {groupListOverridden && <Text style={styles.overriddenTag}>org price</Text>}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {/* INDIVIDUAL TESTS — collapsible */}
            <TouchableOpacity style={[styles.secHead, openSec.tests && styles.secHeadOpen, { marginTop: 10 }]} activeOpacity={0.8}
              onPress={() => setOpenSec(o => ({ ...o, tests: !o.tests }))}>
              <View style={[styles.secIcon, { backgroundColor: '#17B9A11A' }]}><Text style={styles.secIconText}>🧪</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.secTitle}>Individual Tests</Text>
                <Text style={styles.secSub}>{filteredTests.length} {testSearch ? 'matching' : 'available'}</Text>
              </View>
              {Object.keys(pickedTests).length > 0 && (
                <View style={styles.secCount}><Text style={styles.secCountText}>{Object.keys(pickedTests).length} added</Text></View>
              )}
              <Text style={[styles.secChevron, openSec.tests && styles.secChevronOpen]}>›</Text>
            </TouchableOpacity>
            {openSec.tests && (
              <View style={styles.secBody}>
                {filteredTests.length === 0 && <Text style={styles.pickEmpty}>No tests found.</Text>}
                {filteredTests.map(t => {
                  const sel = !!pickedTests[t.id]; const inGrp = groupMemberIds.has(t.id);
                  const memberOfGroups = groups.filter(g => (g.test_ids ?? g.tests.map(mt => mt.id)).includes(t.id)).map(g => g.name);
                  const listPrice = effectivePrices[t.id]?.price ?? t.price;
                  const listOverridden = effectivePrices[t.id]?.source === 'group' || effectivePrices[t.id]?.source === 'organization';
                  return (
                    <TouchableOpacity key={t.id} activeOpacity={0.8}
                      style={[styles.pickCard, sel && styles.pickCardSel, inGrp && { opacity: 0.45 }]}
                      onPress={() => toggleTest(t)} disabled={inGrp}>
                      <View style={[styles.pickCheck, (sel || inGrp) && styles.pickCheckOn]}>{(sel || inGrp) && <Text style={styles.pickCheckMark}>✓</Text>}</View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickName}>{t.name}</Text>
                        {!!t.sample_type && <Text style={styles.pickSub}>{t.sample_type}</Text>}
                        {memberOfGroups.length > 0 && (
                          <View style={styles.partOfGroupChip}>
                            <Text style={styles.partOfGroupChipText}>📦 part of: {memberOfGroups.join(', ')}</Text>
                          </View>
                        )}
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 3 }}>
                        <Text style={styles.pickPrice}>{inr(listPrice)}</Text>
                        {listOverridden && <Text style={styles.overriddenTag}>org price</Text>}
                        {inGrp && <Text style={styles.inGrpBadge}>in group</Text>}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
            </>)}

            {/* ONE SEARCH — while typing, groups and tests show together in a single list, each tagged */}
            {!!testSearch.trim() && (
              <View style={styles.mergedBody}>
                <Text style={styles.mergedCount}>
                  Found <Text style={{ color: '#C2410C', fontWeight: '800' }}>{filteredGroups.length} group{filteredGroups.length === 1 ? '' : 's'}</Text> · <Text style={{ color: '#0F766E', fontWeight: '800' }}>{filteredTests.length} test{filteredTests.length === 1 ? '' : 's'}</Text> for "{testSearch.trim()}"
                </Text>
                {filteredGroups.length + filteredTests.length === 0 && <Text style={styles.pickEmpty}>No tests or groups found.</Text>}
                {filteredGroups.map(g => {
                  const sel = !!pickedGroups[g.id];
                  const groupListPrice = effectiveGroupPrices[g.id]?.price ?? g.price;
                  const groupListOverridden = effectiveGroupPrices[g.id]?.source === 'group' || effectiveGroupPrices[g.id]?.source === 'organization';
                  return (
                    <TouchableOpacity key={'g' + g.id} style={[styles.pickCard, sel && styles.pickCardSel]} activeOpacity={0.8} onPress={() => toggleGroup(g)}>
                      <View style={[styles.pickCheck, sel && styles.pickCheckOn]}>{sel && <Text style={styles.pickCheckMark}>✓</Text>}</View>
                      <View style={{ flex: 1 }}>
                        <View style={styles.kindRow}>
                          <Text style={[styles.kindBadge, styles.kindGroup]}>📦 GROUP</Text>
                          <Text style={[styles.pickName, { flexShrink: 1 }]}>{g.name}</Text>
                        </View>
                        <Text style={styles.pickSub} numberOfLines={2}>{g.tests.length} tests · {g.tests.map(t => t.name).join(' · ')}</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 3 }}>
                        <Text style={styles.pickPrice}>{inr(groupListPrice)}</Text>
                        {groupListOverridden && <Text style={styles.overriddenTag}>org price</Text>}
                      </View>
                    </TouchableOpacity>
                  );
                })}
                {filteredTests.map(t => {
                  const sel = !!pickedTests[t.id]; const inGrp = groupMemberIds.has(t.id);
                  const memberOfGroups = groups.filter(g => (g.test_ids ?? g.tests.map(mt => mt.id)).includes(t.id)).map(g => g.name);
                  const listPrice = effectivePrices[t.id]?.price ?? t.price;
                  const listOverridden = effectivePrices[t.id]?.source === 'group' || effectivePrices[t.id]?.source === 'organization';
                  return (
                    <TouchableOpacity key={'t' + t.id} activeOpacity={0.8}
                      style={[styles.pickCard, sel && styles.pickCardSel, inGrp && { opacity: 0.45 }]}
                      onPress={() => toggleTest(t)} disabled={inGrp}>
                      <View style={[styles.pickCheck, (sel || inGrp) && styles.pickCheckOn]}>{(sel || inGrp) && <Text style={styles.pickCheckMark}>✓</Text>}</View>
                      <View style={{ flex: 1 }}>
                        <View style={styles.kindRow}>
                          <Text style={[styles.kindBadge, styles.kindTest]}>🧪 TEST</Text>
                          <Text style={[styles.pickName, { flexShrink: 1 }]}>{t.name}</Text>
                        </View>
                        {!!t.sample_type && <Text style={styles.pickSub}>{t.sample_type}</Text>}
                        {memberOfGroups.length > 0 && (
                          <View style={styles.partOfGroupChip}>
                            <Text style={styles.partOfGroupChipText}>📦 part of: {memberOfGroups.join(', ')}</Text>
                          </View>
                        )}
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 3 }}>
                        <Text style={styles.pickPrice}>{inr(listPrice)}</Text>
                        {listOverridden && <Text style={styles.overriddenTag}>org price</Text>}
                        {inGrp && <Text style={styles.inGrpBadge}>in group</Text>}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
          </View>

          {/* BILL SUMMARY */}
          {hasItems && (
            <View style={styles.section}>
              <View style={styles.billItemsHeaderRow}>
                <Text style={styles.sLabel}>BILL ITEMS</Text>
                <TouchableOpacity style={styles.printAllBtn} onPress={printAllSamples} disabled={printing}>
                  {printing ? <ActivityIndicator color="#17B9A1" size="small" /> : <Text style={styles.printAllBtnText}>🖨  Print All Samples</Text>}
                </TouchableOpacity>
              </View>
              {accessionsLoading && (
                <View style={styles.accGenRow}>
                  <ActivityIndicator color="#17B9A1" size="small" />
                  <Text style={styles.accGenText}>Generating accession numbers...</Text>
                </View>
              )}
              <View style={styles.billCard}>
                {Object.entries(pickedGroups).map(([gid, g]) => {
                  const memberIds = g.test_ids ?? g.tests.map(mt => mt.id);
                  const groupBillPrice = effectiveGroupPrices[g.id]?.price ?? g.price;
                  const groupBillOverridden = effectiveGroupPrices[g.id]?.source === 'group' || effectiveGroupPrices[g.id]?.source === 'organization';
                  return (
                    <View key={gid} style={styles.groupWrap}>
                      <View style={styles.groupHeaderRow}>
                        <Text style={styles.groupHeaderName}>{g.name}</Text>
                        <View style={styles.grpTagBadge}><Text style={styles.grpTagBadgeText}>GROUP</Text></View>
                        <View style={{ flex: 1 }} />
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.billPrice}>{inr(groupBillPrice)}</Text>
                          {groupBillOverridden && <Text style={styles.overriddenTag}>org price</Text>}
                        </View>
                      </View>
                      {memberIds.map(mid => {
                        const memberTest = testById.get(mid);
                        const tube = memberTest?.sample_tube_id != null ? tubeMap.get(memberTest.sample_tube_id) : null;
                        const memberName = memberTest?.name ?? g.tests.find(mt => mt.id === mid)?.name ?? `Test #${mid}`;
                        return (
                          <View key={mid} style={styles.memberRow}>
                            <View style={styles.memberConnector} />
                            <View style={{ flex: 1 }}>
                              <View style={styles.memberTopLine}>
                                <Text style={styles.memberName} numberOfLines={1}>{memberName}</Text>
                                {tube && (
                                  <View style={styles.tubeChip}>
                                    <View style={[styles.tubeDot, { backgroundColor: tubeDotColor(tube.color) }]} />
                                    <Text style={styles.tubeChipText}>{tube.name}</Text>
                                  </View>
                                )}
                              </View>
                              {accForTest(mid) !== '' && (
                                <Text style={styles.accRefText}>{accForTest(mid)}</Text>
                              )}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  );
                })}
                {Object.entries(pickedTests).map(([tid, t]) => {
                  const id = Number(tid);
                  const fullTest = testById.get(id);
                  const tube = fullTest?.sample_tube_id != null ? tubeMap.get(fullTest.sample_tube_id) : null;
                  const price = effectivePrices[id]?.price ?? t.price;
                  const overridden = effectivePrices[id]?.source === 'group' || effectivePrices[id]?.source === 'organization';
                  return (
                    <View key={tid} style={styles.standaloneWrap}>
                      <View style={styles.memberTopLine}>
                        <Text style={styles.standaloneName} numberOfLines={1}>{t.name}</Text>
                        {tube && (
                          <View style={styles.tubeChip}>
                            <View style={[styles.tubeDot, { backgroundColor: tubeDotColor(tube.color) }]} />
                            <Text style={styles.tubeChipText}>{tube.name}</Text>
                          </View>
                        )}
                        <View style={{ flex: 1 }} />
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.billPrice}>{inr(price)}</Text>
                          {overridden && <Text style={styles.overriddenTag}>group price</Text>}
                        </View>
                      </View>
                      {accForTest(id) !== '' && (
                        <Text style={styles.accRefText}>{accForTest(id)}</Text>
                      )}
                    </View>
                  );
                })}
                {sampleGroups.length > 0 && (
                  <View style={styles.sampleBlock}>
                    <Text style={styles.sampleBlockLabel}>SAMPLES TO COLLECT ({sampleGroups.length})</Text>
                    {sampleGroups.map(g => (
                      <View key={g.key} style={styles.sampleRow}>
                        <View style={styles.memberTopLine}>
                          {g.tube ? (
                            <View style={styles.tubeChip}>
                              <View style={[styles.tubeDot, { backgroundColor: tubeDotColor(g.tube.color) }]} />
                              <Text style={styles.tubeChipText}>{g.tube.name}</Text>
                            </View>
                          ) : (
                            <Text style={styles.noTubeText}>No tube set</Text>
                          )}
                          <Text style={styles.sampleNames} numberOfLines={1}>{g.names.join(', ')}</Text>
                        </View>
                        <View style={styles.accRow}>
                          <TextInput
                            style={[styles.accInputCompact, dupAccKeys.has(g.key) && styles.accInputDup]}
                            value={accessions[g.key] ?? ''}
                            onChangeText={v => { setAccessions(prev => ({ ...prev, [g.key]: v.toUpperCase() })); setTouchedAccessionIds(prev => new Set(prev).add(g.key)); }}
                            placeholder="Accession no." placeholderTextColor="#94A3B8"
                            autoCapitalize="characters"
                          />
                          <TouchableOpacity style={[styles.printOneBtn, scanningFor === g.key && styles.scanOneBtnOn]}
                            onPress={() => scanIntoSample(g.key)}>
                            <Text style={styles.printOneBtnIcon}>📷</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={styles.printOneBtn} onPress={() => printOneSample(g)} disabled={printing}>
                            <Text style={styles.printOneBtnIcon}>🖨</Text>
                          </TouchableOpacity>
                        </View>
                        {dupAccKeys.has(g.key) ? (
                          <Text style={styles.dupAccWarn}>
                            ⚠ {accessions[g.key]} is already used by another sample on this bill — give this one a different number.
                          </Text>
                        ) : null}
                        {editBill && billAccNames[accessions[g.key] ?? ''] ? (
                          <Text style={styles.shareNote}>
                            {accessions[g.key]} is already on this bill — {g.names.join(', ')} will go into the same tube as {billAccNames[accessions[g.key]].join(', ')}.
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                )}
                {editBill && (
                  <Text style={styles.editHint}>
                    Each new sample gets its own number. To draw it into a tube already on this bill, type that tube's number instead — it will say which tests it joins.
                  </Text>
                )}
                <View style={styles.divider} />

                {/* Discount — lab admin only */}
                {!editBill && allowDiscount && (
                  <View style={{ marginBottom: 10 }}>
                    <Text style={styles.discLabel}>DISCOUNT (Admin only)</Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity style={styles.discTypePicker} onPress={() => setShowDiscPicker(true)}>
                        <Text style={styles.discTypeText}>
                          {discType === 'flat' ? 'Flat ₹' : discType === 'percent' ? 'Percent %' : 'No discount'}
                        </Text>
                        <Text style={{ color: '#64748B' }}>▾</Text>
                      </TouchableOpacity>
                      {discType !== '' && (
                        <TextInput style={styles.discInput} value={discVal} onChangeText={setDiscVal}
                          keyboardType="numeric" placeholder={discType === 'percent' ? '%' : '₹'} placeholderTextColor="#475569" />
                      )}
                    </View>
                  </View>
                )}

                {/* Totals */}
                <View style={styles.totalRow}><Text style={styles.totalLbl}>Subtotal</Text><Text style={styles.totalVal}>{inr(subtotal)}</Text></View>
                {discAmount > 0 && <View style={styles.totalRow}><Text style={styles.totalLbl}>Discount</Text><Text style={[styles.totalVal, { color: '#EF4444' }]}>– {inr(discAmount)}</Text></View>}
                <View style={[styles.totalRow, { marginTop: 4 }]}>
                  <Text style={[styles.totalLbl, { fontSize: 16, color: '#0F172A', fontWeight: 'bold' }]}>Total</Text>
                  <Text style={[styles.totalVal, { fontSize: 20, color: '#10B981' }]}>{inr(total)}</Text>
                </View>

                {/* Credit toggle */}
                {!editBill && orgId && (
                  <View style={styles.creditRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.creditLbl}>
                        Bill to {orgName} on credit
                        {isFranchise && <Text style={{ color: '#EF4444', fontWeight: '700' }}> · always on credit</Text>}
                      </Text>
                    </View>
                    <Switch value={isFranchise ? true : onCredit}
                      onValueChange={isFranchise ? undefined : setOnCredit}
                      disabled={isFranchise}
                      trackColor={{ false: '#E2E8F0', true: '#17B9A1' }} thumbColor="#fff" />
                  </View>
                )}

                {editBill && hasItems && (
                  <Text style={styles.editHint}>
                    New total about {inr((editBill.total || 0) + subtotal)}. A percent discount on this bill is re-applied when the tests are added — the confirmation shows the exact figure.
                  </Text>
                )}
                <TouchableOpacity style={[styles.generateBtn, !hasItems && { opacity: 0.4 }]}
                  onPress={editBill ? addToBill : generate} disabled={saving || editBusy || !hasItems}>
                  {(saving || editBusy) ? <ActivityIndicator color="#fff" /> : (
                    <Text style={styles.generateText}>
                      {editBill ? `Add to ${editBill.bill_no}  ·  + ${inr(subtotal)}` : `Generate Bill  ·  ${inr(total)}`}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </>
      )}

      {/* POST-BILL */}
      {lastBill && (
        <View style={[styles.section, { marginBottom: 32 }]}>
          <View style={[styles.billCard, { borderColor: isPaid ? '#10B98155' : '#F59E0B55' }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 }}>
              <View>
                <Text style={{ color: '#10B981', fontSize: 16, fontWeight: 'bold' }}>✓ {lastBill.bill_no} created</Text>
                <Text style={{ color: '#64748B', fontSize: 12 }}>{lastBill.patient_name} · {lastBill.items?.length ?? 0} test(s)</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ color: '#0F172A', fontSize: 18, fontWeight: 'bold' }}>{inr(lastBill.total)}</Text>
                {!isPaid && <Text style={{ color: '#EF4444', fontSize: 12, fontWeight: '600' }}>Due {inr(due)}</Text>}
              </View>
            </View>

            {/* Franchise: credit info only */}
            {isFranchise && (
              <View style={styles.creditInfoBox}>
                <Text style={styles.creditInfoText}>
                  Bill added to {orgName}'s credit ledger. Settle from Manage Credit.
                </Text>
              </View>
            )}

            {/* Lab: payment options */}
            {!isFranchise && !isPaid && lastBill.status !== 'credit' && (
              <View style={styles.paySection}>
                <Text style={styles.paySectionLbl}>COLLECT PAYMENT</Text>
                {/* pre-filled with the full due — lower it to take a part payment */}
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <TextInput style={styles.payAmtInput} value={payAmt} onChangeText={setPayAmt}
                    keyboardType="numeric" placeholder="₹ amount" placeholderTextColor="#475569"
                    editable={!payingMethod && !waiting} />
                  <TouchableOpacity style={styles.payFullBtn} onPress={() => setPayAmt(String(due))}>
                    <Text style={styles.payFullBtnText}>Full {inr(due)}</Text>
                  </TouchableOpacity>
                </View>
                {Number(payAmt) > 0 && Number(payAmt) < due && (
                  <Text style={styles.partPayNote}>Part payment · {inr(due - Number(payAmt))} will stay due</Text>
                )}
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                  <TouchableOpacity style={[styles.payBtn, { backgroundColor: '#16A34A' }]}
                    onPress={() => payCashUpi('cash')} disabled={!!payingMethod || waiting}>
                    <Text style={styles.payBtnText}>{payingMethod === 'cash' ? '...' : '💵 Cash'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.payBtn, { backgroundColor: '#8B5CF6' }]}
                    onPress={() => payCashUpi('upi')} disabled={!!payingMethod || waiting}>
                    <Text style={styles.payBtnText}>{payingMethod === 'upi' ? '...' : '📲 UPI'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.payBtn, { backgroundColor: '#3B82F6' }]}
                    onPress={payRazorpay} disabled={!!payingMethod || waiting}>
                    <Text style={styles.payBtnText}>{payingMethod === 'razorpay' ? '...' : '💳 Online'}</Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.paySectionLbl}>SEND PAYMENT LINK ON WHATSAPP</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput style={[styles.waInput, { flex: 1 }]} value={waPhone} onChangeText={setWaPhone}
                    placeholder="Patient WhatsApp number" placeholderTextColor="#475569"
                    keyboardType="phone-pad" editable={!waiting} />
                  <TouchableOpacity style={[styles.waSendBtn, waiting && { opacity: 0.5 }]}
                    onPress={sendWhatsApp} disabled={waBusy || waiting}>
                    <Text style={styles.waSendText}>{waBusy ? '...' : '💬 Send Bill'}</Text>
                  </TouchableOpacity>
                </View>

                {/* Waiting for payment spinner */}
                {waiting ? (
                  <View style={styles.waitingBox}>
                    <ActivityIndicator color="#8B5CF6" size="small" />
                    <Text style={styles.waitingText}>Waiting for customer payment...</Text>
                    <TouchableOpacity onPress={stopWaiting}>
                      <Text style={{ color: '#64748B', fontSize: 12 }}>Stop</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <Text style={styles.waHint}>Patient gets a Razorpay link. App auto-updates when they pay.</Text>
                )}
              </View>
            )}

            {/* Paid */}
            {isPaid && (
              <View style={styles.paidSection}>
                <Text style={styles.paidText}>✓ Fully paid — receipt ready</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TouchableOpacity style={[styles.payBtn, { backgroundColor: '#25D366' }]}
                    onPress={sendWhatsApp}>
                    <Text style={styles.payBtnText}>💬 Send Receipt</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.payBtn, { backgroundColor: '#F97316' }]}
                    onPress={() => openReceipt(lastBill.id, lastBill.bill_no)}>
                    <Text style={styles.payBtnText}>⬇ Open Receipt</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Receipt button — always available */}
            {!isPaid && (
              <TouchableOpacity style={[styles.payBtn, styles.payBtnOutline, { marginTop: 12 }]}
                onPress={() => openReceipt(lastBill.id, lastBill.bill_no)}>
                <Text style={styles.payBtnOutlineText}>⬇ Open Receipt PDF</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={styles.newBillBtn} onPress={resetForm}>
              <Text style={styles.newBillText}>+ New Bill</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
      <View style={{ height: 48 }} />

      {/* PATIENT MODAL */}
      <Modal visible={showPatientModal} transparent animationType="slide" onRequestClose={() => setShowPatientModal(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Select Patient</Text>
            <TextInput style={styles.modalSearch} value={patientSearch} onChangeText={setPatientSearch}
              placeholder="Search..." placeholderTextColor="#475569" autoFocus />
            <ScrollView style={{ maxHeight: 360 }}>
              {filteredPats.map(p => (
                <TouchableOpacity key={p.id} style={[styles.patItem, patientId === p.id && styles.patItemSel]}
                  onPress={() => { setPatientId(p.id); setPickedTests({}); setPickedGroups({}); setAccessions({}); setEffectivePrices({}); setTouchedAccessionIds(new Set()); setShowPatientModal(false); setPatientSearch(''); }}>
                  <Text style={styles.patName}>{p.patient_name}</Text>
                  <Text style={styles.patBarcode}>{p.barcode}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setShowPatientModal(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* DISCOUNT PICKER */}
      <Modal visible={showDiscPicker} transparent animationType="slide" onRequestClose={() => setShowDiscPicker(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Discount Type</Text>
            {([['', 'No discount'], ['flat', 'Flat ₹'], ['percent', 'Percent %']] as [string, string][]).map(([val, lbl]) => (
              <TouchableOpacity key={val} style={[styles.patItem, discType === val && styles.patItemSel]}
                onPress={() => { setDiscType(val as any); if (!val) setDiscVal(''); setShowDiscPicker(false); }}>
                <Text style={styles.patName}>{lbl}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.modalCancel} onPress={() => setShowDiscPicker(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:      { flex: 1, backgroundColor: '#F8FAFC' },
  loading:        { flex: 1, backgroundColor: '#F8FAFC', justifyContent: 'center', alignItems: 'center' },
  loadingText:    { color: '#64748B', marginTop: 12 },
  section:        { margin: 12, marginBottom: 8 },
  sectionCard:    {
    backgroundColor: '#FFFFFF', borderRadius: 14, padding: 16, marginHorizontal: 12, marginBottom: 12,
    borderWidth: 1, borderColor: '#E2E8F0',
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 6, elevation: 1,
  },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  sectionHeaderIcon: { fontSize: 15, marginRight: 7 },
  sLabel:         { color: '#17B9A1', fontSize: 12, fontWeight: '800', letterSpacing: 0.8 },
  subSectionHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, borderTopWidth: 1, borderTopColor: '#F1F5F9', paddingTop: 10 },
  subLabel:       { color: '#6366f1', fontSize: 10.5, fontWeight: '800', letterSpacing: 0.8, backgroundColor: '#6366F112', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  selector:       { backgroundColor: '#F8FAFC', borderRadius: 10, padding: 14, borderWidth: 1, borderColor: '#E2E8F0', flexDirection: 'row', alignItems: 'center' },
  selVal:         { flex: 1, color: '#0F172A', fontSize: 14 },
  selPh:          { flex: 1, color: '#475569', fontSize: 14 },
  arrow:          { color: '#475569' },
  billingTo:      { fontSize: 13, fontWeight: '600', marginTop: 6 },
  secHead:        { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  secHeadOpen:    { borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  secIcon:        { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  secIconText:    { fontSize: 17 },
  secTitle:       { color: '#0F172A', fontSize: 14.5, fontWeight: '800' },
  secSub:         { color: '#64748B', fontSize: 11.5, marginTop: 1 },
  secCount:       { backgroundColor: '#17B9A1', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 },
  secCountText:   { color: '#FFFFFF', fontSize: 10.5, fontWeight: '800' },
  secChevron:     { color: '#94A3B8', fontSize: 22, fontWeight: '700', marginLeft: 2, transform: [{ rotate: '0deg' }] },
  secChevronOpen: { color: '#0F172A', transform: [{ rotate: '90deg' }] },
  secBody:        { borderWidth: 1, borderTopWidth: 0, borderColor: '#CBD5E1', borderBottomLeftRadius: 12, borderBottomRightRadius: 12, padding: 8, backgroundColor: '#F8FAFC' },
  pickCard:       { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 6, backgroundColor: '#FFFFFF' },
  pickCardSel:    { borderColor: '#17B9A1', backgroundColor: '#17B9A10F' },
  pickCheck:      { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  pickCheckOn:    { backgroundColor: '#17B9A1', borderColor: '#17B9A1' },
  pickCheckMark:  { color: '#FFFFFF', fontSize: 12, fontWeight: '900' },
  pickName:       { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  pickSub:        { color: '#64748B', fontSize: 11.5, marginTop: 2 },
  pickPrice:      { color: '#0F172A', fontSize: 13.5, fontWeight: '800', backgroundColor: '#10B9811A', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: 'hidden' },
  mergedBody:     { borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12, padding: 8, backgroundColor: '#F8FAFC' },
  mergedCount:    { color: '#64748B', fontSize: 12, paddingHorizontal: 4, paddingBottom: 8 },
  kindRow:        { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  kindBadge:      { fontSize: 9, fontWeight: '800', letterSpacing: 0.4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  kindGroup:      { backgroundColor: '#F973161F', color: '#C2410C' },
  kindTest:       { backgroundColor: '#0D94881F', color: '#0F766E' },
  pickEmpty:      { color: '#8892A4', fontSize: 13, paddingVertical: 14, textAlign: 'center' },
  searchInput:    { backgroundColor: '#FFFFFF', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 10 },
  testItem:       { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 6, backgroundColor: '#FFFFFF' },
  testItemSel:    { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  testName:       { color: '#0F172A', fontSize: 14, fontWeight: '500' },
  testSub:        { color: '#475569', fontSize: 11, marginTop: 2 },
  testPrice:      { color: '#10B981', fontSize: 14, fontWeight: '700' },
  addedBadge:     { color: '#10B981', fontSize: 10, marginTop: 2 },
  inGrpBadge:     { color: '#475569', fontSize: 10, marginTop: 2 },
  partOfGroupChip:     { marginTop: 4, alignSelf: 'flex-start', backgroundColor: '#6366F112', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  partOfGroupChipText: { color: '#6366f1', fontSize: 10, fontWeight: '600' },
  billCard:       { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  billRow:        { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  billName:       { color: '#0F172A', fontSize: 14 },
  grpTag:         { color: '#6366f1', fontSize: 10, fontWeight: '700' },
  billSub:        { color: '#475569', fontSize: 11, marginTop: 2 },
  billPrice:      { color: '#0F172A', fontSize: 14, fontWeight: '700', marginLeft: 12 },
  overriddenTag:  { color: '#17B9A1', fontSize: 10, fontWeight: '700', marginTop: 2 },

  // Bill items — group vs standalone visual hierarchy
  billItemsHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  printAllBtn:     { backgroundColor: '#17B9A115', borderWidth: 1, borderColor: '#17B9A155', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  printAllBtnText: { color: '#17B9A1', fontSize: 11, fontWeight: '700' },

  groupWrap:       { backgroundColor: '#6366F108', borderLeftWidth: 3, borderLeftColor: '#6366f1', borderRadius: 8, padding: 10, marginBottom: 12 },
  groupHeaderRow:  { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  groupHeaderName: { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  grpTagBadge:     { backgroundColor: '#6366f1', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, marginLeft: 8 },
  grpTagBadgeText: { color: '#fff', fontSize: 9, fontWeight: '800', letterSpacing: 0.3 },

  memberRow:       { flexDirection: 'row', marginTop: 8 },
  memberConnector: { width: 10, borderLeftWidth: 1.5, borderLeftColor: '#6366f155', marginRight: 8 },
  memberTopLine:   { flexDirection: 'row', alignItems: 'center', gap: 8 },
  memberName:      { color: '#334155', fontSize: 13, fontWeight: '600', flexShrink: 1 },

  standaloneWrap:  { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, padding: 10, marginBottom: 12 },
  standaloneName:  { color: '#0F172A', fontSize: 14, fontWeight: '600', flexShrink: 1 },

  accRow:          { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  accInputCompact: { flex: 1, maxWidth: 160, backgroundColor: '#F8FAFC', color: '#0F172A', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, fontSize: 12, fontWeight: '700', borderWidth: 1, borderColor: '#17B9A155' },
  accInputDup:     { borderColor: '#EF4444', borderWidth: 1.5, backgroundColor: '#FEF2F2' },
  dupAccWarn:      { color: '#DC2626', fontSize: 11, fontWeight: '700', marginTop: 4 },
  printOneBtn:     { width: 30, height: 30, borderRadius: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  scanOneBtnOn:    { backgroundColor: '#17B9A115', borderColor: '#17B9A1' },
  printOneBtnIcon: { fontSize: 13 },

  billGroupBlock: { borderBottomWidth: 1, borderBottomColor: '#E2E8F0', paddingBottom: 10, marginBottom: 10 },
  billSubItem:    { marginLeft: 14, marginTop: 8 },
  billSubHeader:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  billSubName:    { color: '#475569', fontSize: 13, fontWeight: '600', flex: 1 },
  tubeChip:       { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3, gap: 5 },
  tubeDot:        { width: 8, height: 8, borderRadius: 4 },
  tubeChipText:   { color: '#64748B', fontSize: 10, fontWeight: '600' },
  accRefText:     { color: '#94A3B8', fontSize: 11, marginTop: 3 },
  sampleBlock:    { marginTop: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  sampleBlockLabel: { color: '#64748B', fontSize: 10, fontWeight: '700', letterSpacing: 0.6, marginBottom: 8 },
  sampleRow:      { marginBottom: 10 },
  sampleNames:    { color: '#94A3B8', fontSize: 11, flex: 1 },
  noTubeText:     { color: '#B45309', fontSize: 10, fontWeight: '600' },
  accInput:       { backgroundColor: '#F8FAFC', color: '#0F172A', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, fontSize: 13, fontWeight: '600', borderWidth: 1, borderColor: '#17B9A155' },
  accGenRow:      { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  accGenText:     { color: '#64748B', fontSize: 12 },
  divider:        { height: 1, backgroundColor: '#E2E8F0', marginVertical: 10 },
  discLabel:      { color: '#475569', fontSize: 10, fontWeight: '700', letterSpacing: 1, marginBottom: 6 },
  discTypePicker: { flex: 1.4, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#F8FAFC', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0' },
  discTypeText:   { color: '#0F172A', fontSize: 13 },
  discInput:      { flex: 1, backgroundColor: '#F8FAFC', color: '#0F172A', padding: 10, borderRadius: 8, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  totalRow:       { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  totalLbl:       { color: '#64748B', fontSize: 13 },
  totalVal:       { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  creditRow:      { flexDirection: 'row', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  creditLbl:      { color: '#94A3B8', fontSize: 13 },
  editBanner:     { backgroundColor: '#F9731610', borderWidth: 1, borderColor: '#F9731640', borderRadius: 12, padding: 12 },
  editBannerTitle:{ color: '#C2410C', fontSize: 15, fontWeight: 'bold' },
  editBannerSub:  { color: '#64748B', fontSize: 12, marginTop: 2 },
  editDoneBtn:    { marginTop: 10, alignSelf: 'flex-start', paddingVertical: 7, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#fff' },
  editDoneText:   { color: '#475569', fontSize: 12, fontWeight: '700' },
  editHint:       { color: '#94A3B8', fontSize: 11, marginTop: 8, lineHeight: 15 },
  shareNote:      { color: '#2563EB', fontSize: 11, lineHeight: 15, marginTop: 6, padding: 7, borderRadius: 7, borderWidth: 1, borderColor: '#2563EB33', backgroundColor: '#2563EB0D' },
  onBillRow:      { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  onBillRemove:   { width: 26, height: 26, borderRadius: 7, backgroundColor: '#EF444418', alignItems: 'center', justifyContent: 'center' },
  onBillRemoveText:{ color: '#EF4444', fontSize: 16, fontWeight: 'bold' },
  onBillLocked:   { width: 26, height: 26, alignItems: 'center', justifyContent: 'center' },
  onBillLockedText:{ fontSize: 12 },
  onBillName:     { color: '#0F172A', fontSize: 13, fontWeight: '600' },
  onBillSub:      { color: '#94A3B8', fontSize: 11, marginTop: 1, textTransform: 'capitalize' },
  onBillPrice:    { color: '#475569', fontSize: 13, fontWeight: '700' },
  generateBtn:    { marginTop: 14, padding: 15, borderRadius: 12, backgroundColor: '#F97316', alignItems: 'center' },
  generateText:   { color: '#fff', fontSize: 15, fontWeight: 'bold' },
  creditInfoBox:  { backgroundColor: '#F59E0B15', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#F59E0B33', marginVertical: 8 },
  creditInfoText: { color: '#F59E0B', fontSize: 13 },
  paySection:     { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  paySectionLbl:  { color: '#475569', fontSize: 10, fontWeight: '700', letterSpacing: 1, marginBottom: 8 },
  payAmtInput:    { flex: 1, maxWidth: 140, backgroundColor: '#F8FAFC', color: '#0F172A', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, fontSize: 13, fontWeight: '700', borderWidth: 1, borderColor: '#CBD5E1' },
  payFullBtn:     { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1' },
  payFullBtnText: { color: '#475569', fontSize: 12, fontWeight: '700' },
  partPayNote:    { color: '#B45309', fontSize: 11, fontWeight: '600', marginBottom: 8 },
  payBtn:         { flex: 1, padding: 11, borderRadius: 10, alignItems: 'center' },
  payBtnText:     { color: '#fff', fontWeight: '700', fontSize: 12 },
  payBtnOutline:      { backgroundColor: '#17B9A115', borderWidth: 1.5, borderColor: '#17B9A1' },
  payBtnOutlineText:  { color: '#17B9A1', fontWeight: '700', fontSize: 12 },
  waInput:        { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 11, borderRadius: 10, fontSize: 13, borderWidth: 1, borderColor: '#E2E8F0' },
  waSendBtn:      { backgroundColor: '#25D366', paddingHorizontal: 14, borderRadius: 10, justifyContent: 'center' },
  waSendText:     { color: '#fff', fontWeight: '700', fontSize: 13 },
  waHint:         { color: '#E2E8F0', fontSize: 11, marginTop: 6 },
  waitingBox:     { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, backgroundColor: '#8B5CF615', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#8B5CF633' },
  waitingText:    { flex: 1, color: '#8B5CF6', fontSize: 12, fontWeight: '600' },
  paidSection:    { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#E2E8F0' },
  paidText:       { color: '#10B981', fontWeight: '700', fontSize: 14, marginBottom: 10 },
  newBillBtn:     { marginTop: 14, padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0' },
  newBillText:    { color: '#17B9A1', fontWeight: '700' },
  overlay:        { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:       { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, maxHeight: '88%', overflow: 'hidden' },
  modalTitle:     { color: '#0F172A', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  modalSearch:    { backgroundColor: '#F8FAFC', color: '#0F172A', padding: 12, borderRadius: 10, fontSize: 14, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 },
  patItem:        { padding: 14, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E2E8F0' },
  patItemSel:     { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  patName:        { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  patBarcode:     { color: '#64748B', fontSize: 12, marginTop: 2 },
  modalCancel:    { marginTop: 12, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  modalCancelText:{ color: '#EF4444', fontWeight: '700' },
});
