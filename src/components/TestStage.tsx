/**
 * Where a test stands, and how a whole barcode's tests add up.
 *
 * The mobile twin of the web's components/TestStage.jsx, kept to the same
 * labels, colours and wording. The sample-report screens used to show the
 * PATIENT's status, which on a part-finished barcode reads "tested" even when
 * one of its tests has already been reported and two are still at Received — a
 * word that described none of them. The badge now belongs to each test, and the
 * summary counts them, so the two always agree.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export const STAGE_LABEL: Record<string, string> = {
  collected: 'Collected', dispatched: 'Dispatched', received: 'Received',
  tested: 'Tested', validated: 'Validated', reported: 'Reported',
  outsource: 'Outsourced', sample_rejected: 'Rejected', rejected: 'Rejected',
};

export const STAGE_COLOR: Record<string, string> = {
  collected: '#0EA5E9', dispatched: '#6366F1', received: '#8B5CF6',
  tested: '#F59E0B', validated: '#16A34A', reported: '#0F766E',
  outsource: '#7C3AED', sample_rejected: '#DC2626', rejected: '#DC2626',
};

// Most advanced first, so the eye lands on what is ready before what is not.
const STAGE_ORDER = ['reported', 'validated', 'tested', 'received', 'dispatched',
                     'collected', 'outsource', 'sample_rejected', 'rejected'];

/** One test's own stage, as a small pill. Nothing when the stage is unknown. */
export function TestStage({ status }: { status?: string | null }) {
  if (!status) return null;
  const c = STAGE_COLOR[status] || '#94A3B8';
  return (
    <View style={[s.pill, { borderColor: c + '88', backgroundColor: c + '18' }]}>
      <Text style={[s.pillText, { color: c }]}>● {STAGE_LABEL[status] || status}</Text>
    </View>
  );
}

/**
 * The barcode's tests counted by stage — "3 tests" over "1 reported · 2
 * received". Falls back to the patient's own status when the tests carry no
 * stage of their own, so a row from older data still says something.
 */
export function TestSummary({ tests, fallback }: { tests?: any[]; fallback?: string | null }) {
  const list = Array.isArray(tests) ? tests : [];
  const counts: Record<string, number> = {};
  list.forEach(t => { const st = t?.test_status; if (st) counts[st] = (counts[st] || 0) + 1; });
  const parts = STAGE_ORDER.filter(st => counts[st])
                           .map(st => `${counts[st]} ${(STAGE_LABEL[st] || st).toLowerCase()}`);

  if (parts.length === 0) {
    const c = STAGE_COLOR[fallback || ''] || '#94A3B8';
    return (
      <View style={[s.pill, { borderColor: c, backgroundColor: c + '18' }]}>
        <Text style={[s.pillText, { color: c }]}>● {fallback || '—'}</Text>
      </View>
    );
  }

  // All one stage: say it once rather than "3 tests / 3 reported".
  const single = parts.length === 1 ? STAGE_ORDER.find(st => counts[st]) : null;
  const c = single ? (STAGE_COLOR[single] || '#94A3B8') : '#475569';

  return (
    <View>
      <Text style={s.total}>{list.length} test{list.length === 1 ? '' : 's'}</Text>
      <Text style={[s.breakdown, { color: c }]}>{parts.join(' · ')}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  pill:      { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 20, borderWidth: 1, alignSelf: 'flex-start' },
  pillText:  { fontSize: 10, fontWeight: '700' },
  total:     { color: '#0F172A', fontSize: 11.5, fontWeight: '800' },
  breakdown: { fontSize: 10.5, fontWeight: '700', marginTop: 1 },
});

export default TestStage;
