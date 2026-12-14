import { authHeader, API_BASE, getUser } from '../../../src/utils/auth';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, ScrollView, StyleSheet, ActivityIndicator, RefreshControl,
  TouchableOpacity, Modal, Platform,
} from 'react-native';

import { TrendChart, Donut, DonutLegend, CompareBars, PALETTE, fillDays, previousRange, daysBetween, shortINR } from '../../../src/components/DashCharts';
const pad  = (n: number) => n.toString().padStart(2, '0');
const fmt  = (n: number) => `₹${Number(n).toLocaleString('en-IN')}`;
const toYMD = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = new Date();
const todayStr    = toYMD(today);
const monthStart  = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return toYMD(d); };

const STATUS_COLOR: Record<string, string> = { paid: '#10B981', unpaid: '#EF4444', credit: '#8B5CF6', partial: '#F59E0B' };

type QuickRange = 'today' | '7d' | 'month' | null;
interface Franchise { id: number; name: string; }

export default function Dashboard() {
  const [data, setData]             = useState<any>(null);
  const [prevDaily, setPrevDaily] = useState<any[]>([]);   // the period just before the selected one (grey line)
  const [range, setRange]         = useState({ from: '', to: '' }); // range the charts were actually loaded for
  const [chartW, setChartW]       = useState(0);
  const [prevBreak, setPrevBreak] = useState<any[]>([]);   // franchise breakdown of that earlier period
  const [topMetric, setTopMetric] = useState<'billed' | 'bills'>('billed');
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [fromDate, setFromDate]     = useState(daysAgo(6));   // opens on the last 7 days, like the web Dashboard
  const [toDate, setToDate]         = useState(todayStr);
  const [quickRange, setQuickRange] = useState<QuickRange>('7d');
  const [showFromPicker, setShowFromPicker] = useState(false);
  const [showToPicker, setShowToPicker]     = useState(false);

  // Only the two admin roles may look across branches; everyone else is pinned
  // to their own branch, and a phlebotomist cannot pick a franchise either.
  const currentUser  = getUser();
  const role         = (currentUser?.role ?? '').toLowerCase();
  const isAdmin      = role === 'super_admin' || role === 'lab_admin';
  // Staff flagged "all branches" in Users & Staff may switch branch too.
  const canPickBranch = isAdmin || !!currentUser?.all_branches;
  const isPhlebotomist = role === 'phlebotomist';
  const myBranchId: number | null = (!canPickBranch && currentUser?.branch_id) ? Number(currentUser.branch_id) : null;

  // Franchise filter
  const [franchises, setFranchises]         = useState<Franchise[]>([]);
  const [franchiseId, setFranchiseId]       = useState<number | null>(null);
  const [showFranchisePicker, setShowFranchisePicker] = useState(false);

  // Branch filter
  const [branches, setBranches]             = useState<Franchise[]>([]);
  const [branchId, setBranchId]             = useState<number | null>(myBranchId);
  const [showBranchPicker, setShowBranchPicker] = useState(false);

  const fetchFranchises = useCallback(async () => {
    try {
      const res  = await fetch(`${API_BASE}/api/admin/franchises`, { headers: authHeader() });
      const data = await res.json();
      setFranchises(Array.isArray(data) ? data : []);
    } catch {}
    try {
      const res  = await fetch(`${API_BASE}/api/admin/branches`, { headers: authHeader() });
      const data = await res.json();
      setBranches(Array.isArray(data) ? data : []);
    } catch {}
  }, []);

  const fetchDashboard = useCallback(async (from: string, to: string, fid: number | null, bid: number | null = null) => {
    try {
      const params = new URLSearchParams();
      params.set('date_from', from);
      params.set('date_to', to);
      if (fid != null) params.set('franchise_id', String(fid));
      if (bid != null) params.set('branch_id', String(bid));
      const res  = await fetch(`${API_BASE}/api/reports2/dashboard?${params.toString()}`, { headers: authHeader() });
      const json = await res.json();
      setData(json);
      setRange({ from, to });
      try {   // the period just before this one — only feeds the grey comparison line
        const pr = previousRange(from, to);
        params.set('date_from', pr.from); params.set('date_to', pr.to);
        fetch(`${API_BASE}/api/reports2/dashboard?${params.toString()}`, { headers: authHeader() })
          .then(r => r.json()).then(j => { setPrevDaily(Array.isArray(j?.daily) ? j.daily : []); setPrevBreak(Array.isArray(j?.breakdown) ? j.breakdown : []); }).catch(() => { setPrevDaily([]); setPrevBreak([]); });
      } catch { setPrevDaily([]); setPrevBreak([]); }
    } catch (e) { console.error(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => { fetchFranchises(); }, [fetchFranchises]);
  useEffect(() => { setLoading(true); fetchDashboard(fromDate, toDate, franchiseId, branchId); }, []); // eslint-disable-line

  const onRefresh = () => { setRefreshing(true); fetchDashboard(fromDate, toDate, franchiseId, branchId); };
  const applyFilters = () => { setQuickRange(null); setLoading(true); fetchDashboard(fromDate, toDate, franchiseId, branchId); };

  const applyQuickRange = (r: Exclude<QuickRange, null>) => {
    const from = r === 'today' ? todayStr : r === '7d' ? daysAgo(6) : monthStart;
    setFromDate(from); setToDate(todayStr); setQuickRange(r);
    setLoading(true); fetchDashboard(from, todayStr, franchiseId, branchId);
  };

  const selectFranchise = (fid: number | null) => {
    setFranchiseId(fid);
    setShowFranchisePicker(false);
    setLoading(true);
    fetchDashboard(fromDate, toDate, fid, branchId);
  };

  const selectBranch = (bid: number | null) => {
    setBranchId(bid);
    setShowBranchPicker(false);
    setLoading(true);
    fetchDashboard(fromDate, toDate, franchiseId, bid);
  };

  const branchName = branchId == null ? 'All Branches' : (branches.find(b => b.id === branchId)?.name ?? 'Selected');

  const franchiseName = franchiseId == null ? 'All Franchises' : (franchises.find(f => f.id === franchiseId)?.name ?? 'Selected');

  const kpis = data?.kpis;
  const daily      = data?.daily ?? [];
  const methods    = data?.methods ?? [];
  const breakdown  = data?.breakdown ?? [];
  const recent     = data?.recent ?? [];

  // Bar chart height scale
  const maxBilled  = Math.max(...daily.map((d: any) => d.billed), 1);
  // ── chart data (this period vs the same-length period just before it) ──
  const nDays      = daysBetween(range.from, range.to);
  const trendDays  = fillDays(daily, range.from, nDays);
  const prevDays   = prevDaily.length ? fillDays(prevDaily, previousRange(range.from, range.to).from, nDays) : null;
  const curSum     = trendDays.reduce((s: number, x: any) => s + x.billed, 0);
  const prevSum    = prevDays ? prevDays.reduce((s: number, x: any) => s + x.billed, 0) : 0;
  const growth     = prevDays && prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : null;
  const topRows = [...breakdown].sort((a: any, b: any) => (b[topMetric] || 0) - (a[topMetric] || 0)).slice(0, 5).map((b: any) => {
    const p = prevBreak.find((x: any) => x.company === b.company);
    return { name: String(b.company), cur: Number(b[topMetric] || 0), prev: Number(p?.[topMetric] || 0) };
  });
  const topShare     = [...breakdown].sort((a: any, b: any) => (b.billed || 0) - (a.billed || 0));
  const shareSlices  = [
    ...topShare.slice(0, 6).map((b: any, i: number) => ({ label: String(b.company), value: Number(b.billed || 0), color: PALETTE[i % PALETTE.length] })),
    ...(topShare.length > 6 ? [{ label: 'Others', value: topShare.slice(6).reduce((s: number, b: any) => s + Number(b.billed || 0), 0), color: '#94A3B8' }] : []),
  ];
  const shareTotal   = shareSlices.reduce((s: number, x: any) => s + x.value, 0);

  return (
    <ScrollView style={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#17B9A1" />}>

      {/* Franchise filter */}
      <View style={styles.filterBar}>
        <Text style={styles.filterLabel}>Franchise</Text>
        <TouchableOpacity
          style={[styles.franchiseBtn, isPhlebotomist && styles.franchiseBtnLocked]}
          onPress={() => !isPhlebotomist && setShowFranchisePicker(true)}
          disabled={isPhlebotomist}>
          <Text style={styles.franchiseBtnText} numberOfLines={1}>{franchiseName}</Text>
          <Text style={styles.franchiseArrow}>▾</Text>
        </TouchableOpacity>
      </View>

      {/* Branch filter — admins and "all branches" staff can switch, everyone else is pinned to theirs */}
      <View style={styles.filterBar}>
        <Text style={styles.filterLabel}>Branch</Text>
        <TouchableOpacity
          style={[styles.franchiseBtn, !canPickBranch && styles.franchiseBtnLocked]}
          onPress={() => canPickBranch && setShowBranchPicker(true)}
          disabled={!canPickBranch}>
          <Text style={styles.franchiseBtnText} numberOfLines={1}>{branchName}</Text>
          <Text style={styles.franchiseArrow}>▾</Text>
        </TouchableOpacity>
      </View>

      {/* From / To date range */}
      <View style={styles.dateRow}>
        <View style={{ flex: 1, marginRight: 8 }}>
          <Text style={styles.filterLabel}>From</Text>
          <TouchableOpacity style={styles.dateBtn} onPress={() => setShowFromPicker(true)}>
            <Text style={styles.dateBtnText}>{fromDate}</Text>
          </TouchableOpacity>
        </View>
        <View style={{ flex: 1, marginRight: 8 }}>
          <Text style={styles.filterLabel}>To</Text>
          <TouchableOpacity style={styles.dateBtn} onPress={() => setShowToPicker(true)}>
            <Text style={styles.dateBtnText}>{toDate}</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity style={styles.applyBtn} onPress={applyFilters}>
          <Text style={styles.applyBtnText}>Apply</Text>
        </TouchableOpacity>
      </View>

      {/* Quick range toggle */}
      <View style={styles.rangeRow}>
        {(['today', '7d', 'month'] as Exclude<QuickRange, null>[]).map(r => (
          <TouchableOpacity key={r} style={[styles.rangeBtn, quickRange === r && styles.rangeBtnActive]}
            onPress={() => applyQuickRange(r)}>
            <Text style={[styles.rangeBtnText, quickRange === r && { color: '#fff' }]}>
              {r === 'today' ? 'Today' : r === '7d' ? '7 Days' : 'This Month'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading ? <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} /> : !kpis ? (
        <View style={styles.empty}><Text style={styles.emptyText}>No data</Text></View>
      ) : (
        <>
          {/* ── KPI Cards ── */}
          <View style={styles.kpiRow}>
            <View style={[styles.kpiCard, { borderTopColor: '#17B9A1' }]}>
              <Text style={styles.kpiLabel}>Billed</Text>
              <Text style={[styles.kpiVal, { color: '#17B9A1' }]}>{fmt(kpis.billed)}</Text>
              <Text style={styles.kpiSub}>{kpis.bills} bills</Text>
            </View>
            <View style={[styles.kpiCard, { borderTopColor: '#10B981' }]}>
              <Text style={styles.kpiLabel}>Collected</Text>
              <Text style={[styles.kpiVal, { color: '#10B981' }]}>{fmt(kpis.collected)}</Text>
              <Text style={styles.kpiSub}>Avg {fmt(kpis.avg_bill)}</Text>
            </View>
          </View>
          <View style={styles.kpiRow}>
            <View style={[styles.kpiCard, { borderTopColor: '#EF4444' }]}>
              <Text style={styles.kpiLabel}>Balance</Text>
              <Text style={[styles.kpiVal, { color: '#EF4444' }]}>{fmt(kpis.balance)}</Text>
              <Text style={styles.kpiSub}>Discount {fmt(kpis.discount)}</Text>
            </View>
            <View style={[styles.kpiCard, { borderTopColor: '#8B5CF6' }]}>
              <Text style={styles.kpiLabel}>Credit</Text>
              <Text style={[styles.kpiVal, { color: '#8B5CF6' }]}>{fmt(kpis.credit)}</Text>
              <Text style={styles.kpiSub}>On credit</Text>
            </View>
          </View>

          {/* ── Revenue trend ── */}
          {daily.length > 0 && (
            <View style={styles.section}>
              <View style={styles.trendHead}>
                <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>Revenue ({nDays} days)</Text>
                {growth != null && (
                  <Text style={[styles.growthBadge, growth >= 0 ? styles.growthUp : styles.growthDown]}>{growth >= 0 ? '+' : ''}{growth.toFixed(1)}%</Text>
                )}
              </View>
              <View style={styles.trendLegend}>
                <View style={[styles.legendDot, { backgroundColor: '#17B9A1' }]} /><Text style={styles.legendTxt}>This period</Text>
                <View style={[styles.legendDot, { backgroundColor: '#CBD5E1', marginLeft: 12 }]} /><Text style={styles.legendTxt}>Earlier period</Text>
              </View>
              <View onLayout={e => setChartW(Math.floor(e.nativeEvent.layout.width))}>
                {chartW > 0 && <TrendChart days={trendDays} prev={prevDays} width={chartW} />}
              </View>
              <Text style={styles.chartHint}>Tap a day to see its numbers</Text>
            </View>
          )}

          {/* ── Top 5 franchises: this period vs the one before ── */}
          {topRows.length > 0 && (
            <View style={styles.section}>
              <View style={styles.trendHead}>
                <Text style={[styles.sectionTitle, { marginBottom: 0, flex: 1 }]}>Top 5 Franchises</Text>
                <View style={styles.segWrap}>
                  {([['billed', 'Billed'], ['bills', 'Bills']] as const).map(([k, l]) => (
                    <TouchableOpacity key={k} style={[styles.segBtn, topMetric === k && styles.segBtnOn]} onPress={() => setTopMetric(k)}>
                      <Text style={[styles.segTxt, topMetric === k && styles.segTxtOn]}>{l}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <View style={styles.trendLegend}>
                <View style={[styles.legendDot, { backgroundColor: '#17B9A1' }]} /><Text style={styles.legendTxt}>This period</Text>
                <View style={[styles.legendDot, { backgroundColor: '#D5DAE3', marginLeft: 12 }]} /><Text style={styles.legendTxt}>Earlier period</Text>
              </View>
              <CompareBars rows={topRows} metric={topMetric} />
            </View>
          )}

          {/* ── Franchise share ── */}
          {shareSlices.length > 1 && (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Franchise Share</Text>
              <Donut slices={shareSlices} centerLabel="Billed" centerValue={shortINR(shareTotal)} />
              <DonutLegend slices={shareSlices} />
            </View>
          )}

          {/* ── Franchise Breakdown ── */}
          {breakdown.length > 0 && (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Franchise Breakdown</Text>
              <View style={styles.tableHeader}>
                <Text style={[styles.th, { flex: 2 }]}>Company</Text>
                <Text style={styles.th}>Bills</Text>
                <Text style={styles.th}>Billed</Text>
                <Text style={styles.th}>Share</Text>
              </View>
              {breakdown.map((b: any, i: number) => (
                <View key={i} style={[styles.tableRow, i % 2 === 0 && { backgroundColor: '#F8FAFC' }]}>
                  <Text style={[styles.td, { flex: 2, color: '#0F172A' }]} numberOfLines={1}>{b.company}</Text>
                  <Text style={styles.td}>{b.bills}</Text>
                  <Text style={[styles.td, { color: '#10B981' }]}>{fmt(b.billed)}</Text>
                  <Text style={[styles.td, { color: '#17B9A1' }]}>{b.share}%</Text>
                </View>
              ))}
            </View>
          )}

        </>
      )}
      <View style={{ height: 32 }} />

      {/* Franchise picker modal */}
      <Modal visible={showFranchisePicker} transparent animationType="slide" onRequestClose={() => setShowFranchisePicker(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Franchise</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              <TouchableOpacity style={[styles.patItem, franchiseId == null && styles.patItemSel]}
                onPress={() => selectFranchise(null)}>
                <Text style={styles.patName}>All Franchises</Text>
              </TouchableOpacity>
              {franchises.map(f => (
                <TouchableOpacity key={f.id} style={[styles.patItem, franchiseId === f.id && styles.patItemSel]}
                  onPress={() => selectFranchise(f.id)}>
                  <Text style={styles.patName}>{f.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setShowFranchisePicker(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Branch picker modal */}
      <Modal visible={showBranchPicker} transparent animationType="slide" onRequestClose={() => setShowBranchPicker(false)}>
        <View style={styles.overlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Branch</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              <TouchableOpacity style={[styles.patItem, branchId == null && styles.patItemSel]}
                onPress={() => selectBranch(null)}>
                <Text style={styles.patName}>All Branches</Text>
              </TouchableOpacity>
              {branches.map(b => (
                <TouchableOpacity key={b.id} style={[styles.patItem, branchId === b.id && styles.patItemSel]}
                  onPress={() => selectBranch(b.id)}>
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

      {showFromPicker && (
        <DateTimePicker value={fromDate ? new Date(fromDate) : new Date()} mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => { setShowFromPicker(false); if (d) { setFromDate(toYMD(d)); setQuickRange(null); } }} />
      )}
      {showToPicker && (
        <DateTimePicker value={toDate ? new Date(toDate) : new Date()} mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(e, d) => { setShowToPicker(false); if (d) { setToDate(toYMD(d)); setQuickRange(null); } }} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#F8FAFC' },
  filterBar:       { paddingHorizontal: 12, paddingTop: 12 },
  filterLabel:     { color: '#94A3B8', fontSize: 11, fontWeight: '600', marginBottom: 6 },
  franchiseBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#FFFFFF', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  franchiseBtnLocked:{ backgroundColor: '#F1F5F9', opacity: 0.7 },
  franchiseBtnText:{ color: '#0F172A', fontSize: 13, flex: 1 },
  franchiseArrow:  { color: '#64748B', marginLeft: 8 },
  dateRow:         { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 12, paddingTop: 10 },
  dateBtn:         { backgroundColor: '#FFFFFF', padding: 11, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  dateBtnText:     { color: '#0F172A', fontSize: 12 },
  applyBtn:        { backgroundColor: '#17B9A1', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 10 },
  applyBtnText:    { color: '#fff', fontWeight: '700', fontSize: 13 },
  rangeRow:        { flexDirection: 'row', padding: 12, gap: 8 },
  rangeBtn:        { flex: 1, padding: 9, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF', alignItems: 'center' },
  rangeBtnActive:  { backgroundColor: '#17B9A1', borderColor: '#17B9A1' },
  rangeBtnText:    { color: '#64748B', fontWeight: '600', fontSize: 12 },
  kpiRow:          { flexDirection: 'row', paddingHorizontal: 12, gap: 10, marginBottom: 10 },
  kpiCard:         { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderTopWidth: 3 },
  kpiLabel:        { color: '#64748B', fontSize: 11, fontWeight: '600', marginBottom: 6 },
  kpiVal:          { fontSize: 20, fontWeight: 'bold', marginBottom: 2 },
  kpiSub:          { color: '#475569', fontSize: 11 },
  section:         { marginHorizontal: 12, marginBottom: 12, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  sectionTitle:    { color: '#0F172A', fontSize: 15, fontWeight: 'bold', marginBottom: 12 },
  barChart:        { flexDirection: 'row', alignItems: 'flex-end', height: 130, gap: 10, paddingBottom: 4 },
  barWrap:         { alignItems: 'center', width: 50 },
  bar:             { width: 32, backgroundColor: '#F59E0B', borderRadius: 4, marginBottom: 4 },
  barAmt:          { color: '#94A3B8', fontSize: 9, marginBottom: 2, textAlign: 'center' },
  barDate:         { color: '#64748B', fontSize: 9, marginTop: 2 },
  barBills:        { color: '#475569', fontSize: 9 },
  trendHead:       { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  growthBadge:     { fontSize: 11, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: 'hidden' },
  growthUp:        { color: '#16A34A', backgroundColor: '#16A34A1F' },
  growthDown:      { color: '#DC2626', backgroundColor: '#DC26261A' },
  trendLegend:     { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  legendDot:       { width: 8, height: 8, borderRadius: 4, marginRight: 5 },
  legendTxt:       { color: '#64748B', fontSize: 11 },
  chartHint:       { color: '#94A3B8', fontSize: 10, textAlign: 'center', marginTop: 6 },
  segWrap:         { flexDirection: 'row', backgroundColor: '#F1F5F9', borderRadius: 9, padding: 2 },
  segBtn:          { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 7 },
  segBtnOn:        { backgroundColor: '#17B9A1' },
  segTxt:          { color: '#64748B', fontSize: 12, fontWeight: '700' },
  segTxtOn:        { color: '#FFFFFF' },
  methodRow:       { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  methodName:      { color: '#94A3B8', fontSize: 12, width: 56 },
  methodBarBg:     { flex: 1, height: 8, backgroundColor: '#F8FAFC', borderRadius: 4, overflow: 'hidden' },
  methodBarFill:   { height: 8, borderRadius: 4 },
  methodAmt:       { color: '#0F172A', fontSize: 11, width: 110, textAlign: 'right' },
  tableHeader:     { flexDirection: 'row', paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', marginBottom: 4 },
  th:              { flex: 1, color: '#475569', fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },
  tableRow:        { flexDirection: 'row', paddingVertical: 8, borderRadius: 6, paddingHorizontal: 4 },
  td:              { flex: 1, color: '#94A3B8', fontSize: 12 },
  billRow:         { flexDirection: 'row', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  billNo:          { color: '#0F172A', fontSize: 13, fontWeight: '700' },
  billPatient:     { color: '#94A3B8', fontSize: 12 },
  billCompany:     { color: '#475569', fontSize: 11 },
  billTotal:       { fontSize: 14, fontWeight: 'bold', marginBottom: 4 },
  billBadge:       { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  billBadgeText:   { fontSize: 10, fontWeight: '700' },
  empty:           { alignItems: 'center', marginTop: 60 },
  emptyText:       { color: '#475569', fontSize: 16 },
  overlay:         { flex: 1, backgroundColor: '#000000AA', justifyContent: 'flex-end' },
  modalBox:        { backgroundColor: '#FFFFFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
  modalTitle:      { color: '#0F172A', fontSize: 18, fontWeight: 'bold', marginBottom: 12 },
  patItem:         { padding: 14, borderRadius: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E2E8F0' },
  patItemSel:      { borderColor: '#17B9A1', backgroundColor: '#17B9A115' },
  patName:         { color: '#0F172A', fontSize: 14, fontWeight: '600' },
  modalCancel:     { marginTop: 12, padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', alignItems: 'center' },
  modalCancelText: { color: '#EF4444', fontWeight: '700' },
});
