import { authHeader, API_BASE } from '../../../src/utils/auth';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, StyleSheet, ActivityIndicator,
  RefreshControl, TouchableOpacity, Platform,
} from 'react-native';

import { TrendChart, Donut, DonutLegend, CompareBars, PALETTE, fillDays, previousRange, daysBetween, shortINR } from '../../../src/components/DashCharts';
const pad = (n: number) => n.toString().padStart(2, '0');
const toYMD = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmt  = (n: number) => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDateTime = (iso?: string) => iso ? new Date(iso).toLocaleString('en-IN', {
  day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true,
}) : '';

const today = new Date();
const todayStr = toYMD(today);
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return toYMD(d); };

const STATUS_COLOR: Record<string, string> = { paid: '#10B981', unpaid: '#EF4444', credit: '#8B5CF6', partial: '#F59E0B' };

const KPI_CARDS: { key: string; label: string; color: string; fmt: (k: any) => string; sub?: (k: any) => string }[] = [
  { key: 'billed',    label: 'Billed',    color: '#17B9A1', fmt: k => fmt(k.billed) },
  { key: 'collected', label: 'Collected', color: '#10B981', fmt: k => fmt(k.collected) },
  { key: 'balance',   label: 'Balance',   color: '#EF4444', fmt: k => fmt(k.balance) },
  { key: 'bills',     label: 'Bills',     color: '#6366F1', fmt: k => String(k.bills ?? 0) },
  { key: 'discount',  label: 'Discount',  color: '#F59E0B', fmt: k => fmt(k.discount) },
  { key: 'credit',    label: 'Credit',    color: '#A855F7', fmt: k => fmt(k.credit) },
];

export default function FranchiseDashboard() {
  const [franchiseId, setFranchiseId]   = useState<number | null>(null);
  const [franchiseName, setFranchiseName] = useState('');
  const [data, setData]                 = useState<any>(null);
  const [prevDaily, setPrevDaily] = useState<any[]>([]);   // the period just before the selected one (grey line)
  const [range, setRange]         = useState({ from: '', to: '' }); // range the charts were actually loaded for
  const [chartW, setChartW]       = useState(0);
  const [prevBreak, setPrevBreak] = useState<any[]>([]);   // franchise breakdown of that earlier period
  const [topMetric, setTopMetric] = useState<'billed' | 'bills'>('billed');
  const [loading, setLoading]           = useState(true);
  const [refreshing, setRefreshing]     = useState(false);

  const [fromDate, setFromDate] = useState(daysAgo(29));
  const [toDate, setToDate]     = useState(todayStr);
  const [showFromPicker, setShowFromPicker] = useState(false);
  const [showToPicker, setShowToPicker]     = useState(false);
  const [activeRange, setActiveRange]       = useState<'today' | '7d' | '30d' | '90d' | null>('30d');

  // Resolve the logged-in user's own franchise once
  const fetchFranchise = useCallback(async () => {
    try {
      const res  = await fetch(`${API_BASE}/api/admin/franchises`, { headers: authHeader() });
      const list = await res.json();
      const mine = Array.isArray(list) ? list[0] : null;
      if (mine) { setFranchiseId(mine.id); setFranchiseName(mine.name); }
    } catch (e) { console.error(e); }
  }, []);

  useEffect(() => { fetchFranchise(); }, [fetchFranchise]);

  const fetchDashboard = useCallback(async (from: string, to: string) => {
    if (!franchiseId) return;
    try {
      const res  = await fetch(
        `${API_BASE}/api/reports2/dashboard?franchise_id=${franchiseId}&date_from=${from}&date_to=${to}`,
        { headers: authHeader() }
      );
      const json = await res.json();
      setData(json);
      setRange({ from, to });
      try {   // the period just before this one — only feeds the grey comparison line
        const pr = previousRange(from, to);
        fetch(`${API_BASE}/api/reports2/dashboard?franchise_id=${franchiseId}&date_from=${pr.from}&date_to=${pr.to}`, { headers: authHeader() })
          .then(r => r.json()).then(j => { setPrevDaily(Array.isArray(j?.daily) ? j.daily : []); setPrevBreak(Array.isArray(j?.breakdown) ? j.breakdown : []); }).catch(() => { setPrevDaily([]); setPrevBreak([]); });
      } catch { setPrevDaily([]); setPrevBreak([]); }
    } catch (e) { console.error(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [franchiseId]);

  useEffect(() => {
    if (franchiseId) { setLoading(true); fetchDashboard(fromDate, toDate); }
  }, [franchiseId]); // eslint-disable-line

  const onRefresh = () => { setRefreshing(true); fetchDashboard(fromDate, toDate); };
  const applyDates = () => { setActiveRange(null); setLoading(true); fetchDashboard(fromDate, toDate); };

  const quickRange = (r: 'today' | '7d' | '30d' | '90d') => {
    const from = r === 'today' ? todayStr : r === '7d' ? daysAgo(6) : r === '30d' ? daysAgo(29) : daysAgo(89);
    setFromDate(from); setToDate(todayStr); setActiveRange(r);
    setLoading(true); fetchDashboard(from, todayStr);
  };

  const kpis      = data?.kpis;
  const daily     = data?.daily ?? [];
  const methods   = data?.methods ?? [];
  const breakdown = data?.breakdown ?? [];
  const recent    = data?.recent ?? [];
  const maxBilled = Math.max(...daily.map((d: any) => d.billed), 1);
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

      {!!franchiseName && <Text style={styles.franchiseName}>{franchiseName}</Text>}

      {/* Date range filter */}
      <View style={styles.filterBar}>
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
        <TouchableOpacity style={styles.applyBtn} onPress={applyDates}>
          <Text style={styles.applyBtnText}>Apply</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.quickRow}>
        {(['today', '7d', '30d', '90d'] as const).map(r => (
          <TouchableOpacity key={r} style={[styles.quickBtn, activeRange === r && styles.quickBtnActive]} onPress={() => quickRange(r)}>
            <Text style={[styles.quickBtnText, activeRange === r && { color: '#fff' }]}>
              {r === 'today' ? 'Today' : r}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading ? <ActivityIndicator color="#17B9A1" size="large" style={{ marginTop: 48 }} /> : !kpis ? (
        <View style={styles.empty}><Text style={styles.emptyText}>No data</Text></View>
      ) : (
        <>
          {/* KPI Cards */}
          <View style={styles.kpiGrid}>
            {KPI_CARDS.map(c => (
              <View key={c.key} style={[styles.kpiCard, { borderTopColor: c.color }]}>
                <Text style={styles.kpiLabel}>{c.label}</Text>
                <Text style={[styles.kpiVal, { color: c.color }]} numberOfLines={1} adjustsFontSizeToFit>{c.fmt(kpis)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.avgBillNote}>Avg bill {fmt(kpis.avg_bill)}</Text>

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

          {/* Franchise Breakdown */}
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
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#F8FAFC' },
  franchiseName:   { color: '#0F172A', fontSize: 16, fontWeight: 'bold', marginTop: 12, marginHorizontal: 12 },
  filterBar:       { flexDirection: 'row', alignItems: 'flex-end', padding: 12, paddingBottom: 8 },
  filterLabel:     { color: '#94A3B8', fontSize: 11, fontWeight: '600', marginBottom: 6 },
  dateBtn:         { backgroundColor: '#FFFFFF', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', justifyContent: 'center' },
  dateBtnText:     { color: '#0F172A', fontSize: 12 },
  applyBtn:        { backgroundColor: '#F97316', paddingHorizontal: 16, paddingVertical: 11, borderRadius: 8 },
  applyBtnText:    { color: '#fff', fontWeight: '700', fontSize: 13 },
  quickRow:        { flexDirection: 'row', paddingHorizontal: 12, gap: 8, marginBottom: 6 },
  quickBtn:        { flex: 1, padding: 9, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF', alignItems: 'center' },
  quickBtnActive:  { backgroundColor: '#F97316', borderColor: '#F97316' },
  quickBtnText:    { color: '#64748B', fontWeight: '600', fontSize: 12 },
  kpiGrid:         { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, gap: 10, marginTop: 10 },
  kpiCard:         { width: '31%', backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, borderTopWidth: 3 },
  kpiLabel:        { color: '#64748B', fontSize: 10, fontWeight: '600', marginBottom: 6 },
  kpiVal:          { fontSize: 15, fontWeight: 'bold' },
  avgBillNote:     { color: '#475569', fontSize: 11, marginHorizontal: 12, marginTop: 8 },
  section:         { marginHorizontal: 12, marginBottom: 12, marginTop: 12, backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#E2E8F0' },
  sectionTitle:    { color: '#0F172A', fontSize: 15, fontWeight: 'bold', marginBottom: 12 },
  barChart:        { flexDirection: 'row', alignItems: 'flex-end', height: 130, gap: 10, paddingBottom: 4 },
  barWrap:         { alignItems: 'center', width: 54 },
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
  billPatient:     { color: '#94A3B8', fontSize: 12, marginTop: 2 },
  billMeta:        { color: '#475569', fontSize: 10, marginTop: 2 },
  billTotal:       { fontSize: 14, fontWeight: 'bold', marginBottom: 2 },
  billPaid:        { color: '#475569', fontSize: 10, marginBottom: 4 },
  billBadge:       { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  billBadgeText:   { fontSize: 10, fontWeight: '700' },
  empty:           { alignItems: 'center', marginTop: 60 },
  emptyText:       { color: '#475569', fontSize: 16 },
});
