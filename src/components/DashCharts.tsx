// Dashboard charts drawn with plain Views — the app has no react-native-svg,
// so this ships over-the-air (eas update) without a new native build.
import React, { useState } from 'react';
import { View, Text, TouchableWithoutFeedback, StyleSheet } from 'react-native';

export const PALETTE = ['#17B9A1', '#F59E0B', '#6366F1', '#10B981', '#EF4444', '#8B5CF6', '#0EA5E9', '#64748B'];

export const shortINR = (n: number) => {
  n = Number(n || 0); const a = Math.abs(n);
  const t = (v: number, u: string) => v.toFixed(v >= 100 ? 0 : 1).replace(/\.0$/, '') + u;
  return '₹' + (a >= 1e7 ? t(n / 1e7, 'Cr') : a >= 1e5 ? t(n / 1e5, 'L') : a >= 1e3 ? t(n / 1e3, 'k') : String(Math.round(n)));
};
const money = (n: number) => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const pad = (n: number) => n.toString().padStart(2, '0');
export const toYMD = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYMD = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1, 12); };

export type Day = { date: string; billed: number; collected: number; bills: number };

/** One entry per calendar day of the range (zeros where the server sent nothing). */
export function fillDays(daily: any[], fromYMD: string, n: number): Day[] {
  const by: Record<string, any> = {};
  (daily || []).forEach(x => { by[String(x.date).slice(0, 10)] = x; });
  const start = parseYMD(fromYMD);
  if (isNaN(start.getTime())) return [];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(start); d.setDate(d.getDate() + i);
    const date = toYMD(d); const x = by[date] || {};
    return { date, billed: Number(x.billed || 0), collected: Number(x.collected || 0), bills: Number(x.bills || 0) };
  });
}
export const daysBetween = (fromYMD: string, toYMDs: string) =>
  Math.max(0, Math.round((parseYMD(toYMDs).getTime() - parseYMD(fromYMD).getTime()) / 86400000) + 1) || 0;
/** The same-length period straight before [from..to]. */
export function previousRange(fromYMD: string, toYMDs: string) {
  const n = daysBetween(fromYMD, toYMDs);
  const pTo = parseYMD(fromYMD); pTo.setDate(pTo.getDate() - 1);
  const pFrom = new Date(pTo); pFrom.setDate(pFrom.getDate() - (n - 1));
  return { from: toYMD(pFrom), to: toYMD(pTo), n };
}

const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const A = hex(a), B = hex(b);
  return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join('');
};

// Catmull-Rom smoothing, clamped so the curve never leaves the plot
function smooth(pts: [number, number][], steps: number, yMin: number, yMax: number) {
  if (pts.length < 3 || steps <= 1) return pts;
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), Math.min(yMax, Math.max(yMin, f(p0[1], p1[1], p2[1], p3[1])))]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function Line({ pts, color, colorTo, th }: { pts: [number, number][]; color: string; colorTo?: string; th: number }) {
  return (
    <>
      {pts.slice(0, -1).map((p, i) => {
        const q = pts[i + 1];
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const len = Math.sqrt(dx * dx + dy * dy) + 0.8;
        const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
        return (
          <View key={i} pointerEvents="none" style={{
            position: 'absolute', left: mx - len / 2, top: my - th / 2, width: len, height: th, borderRadius: th / 2,
            backgroundColor: colorTo ? mix(color, colorTo, i / Math.max(1, pts.length - 2)) : color,
            transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
          }} />
        );
      })}
    </>
  );
}

export function TrendChart({ days, prev, width }: { days: Day[]; prev: Day[] | null; width: number }) {
  const [hi, setHi] = useState<number | null>(null);
  const H = 170, L = 40, R = 10, T = 10, B = 22;
  const n = days.length;
  const pw = Math.max(40, width - L - R), ph = H - T - B;
  const maxV = Math.max(1, ...days.map(x => x.billed), ...(prev || []).map(x => x.billed));
  const step = Math.pow(10, Math.floor(Math.log10(maxV)));
  const top = Math.ceil(maxV / (step / 2)) * (step / 2);
  const X = (i: number) => n <= 1 ? L + pw / 2 : L + (i * pw) / (n - 1);
  const Y = (v: number) => T + (1 - v / top) * ph;
  const steps = n > 40 ? 1 : n > 20 ? 3 : 8;
  const cur = smooth(days.map((x, i) => [X(i), Y(x.billed)] as [number, number]), steps, T, T + ph);
  const old = prev ? smooth(prev.map((x, i) => [X(i), Y(x.billed)] as [number, number]), steps, T, T + ph) : [];
  const every = Math.max(1, Math.ceil(n / 5));
  const h = hi != null ? days[hi] : null;
  const tipW = 132;
  const tipLeft = h ? Math.min(Math.max(X(hi!) - tipW / 2, L), width - R - tipW) : 0;
  return (
    <View style={{ width, height: H }}>
      {[0, 1, 2, 3, 4].map(i => (
        <View key={i} style={{ position: 'absolute', left: 0, right: 0, top: Y((top * i) / 4) - 6 }} pointerEvents="none">
          <Text style={[cs.yLbl, { width: L - 6 }]}>{i === 0 ? '₹0' : shortINR((top * i) / 4)}</Text>
          <View style={{ position: 'absolute', left: L, right: R, top: 6, height: 1, backgroundColor: '#E8ECF4' }} />
        </View>
      ))}
      {days.map((x, i) => (i % every === 0 || i === n - 1) ? (
        <Text key={i} style={[cs.xLbl, { left: X(i) - 20, top: H - B + 5, color: hi === i ? '#17B9A1' : '#94A3B8' }]}>
          {x.date.slice(8)}/{x.date.slice(5, 7)}
        </Text>
      ) : null)}
      {old.length > 1 && <Line pts={old} color="#CBD5E1" th={2} />}
      {cur.length > 1
        ? <Line pts={cur} color="#17B9A1" colorTo="#6366F1" th={3} />
        : cur.map((p, i) => <View key={i} style={{ position: 'absolute', left: p[0] - 4, top: p[1] - 4, width: 8, height: 8, borderRadius: 4, backgroundColor: '#17B9A1' }} />)}
      {h && (
        <>
          <View pointerEvents="none" style={{ position: 'absolute', left: X(hi!), top: T, width: 1, height: ph, backgroundColor: '#6366F1', opacity: 0.6 }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: X(hi!) - 6, top: Y(h.billed) - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: '#fff', borderWidth: 3, borderColor: '#6366F1' }} />
          <View pointerEvents="none" style={[cs.tip, { left: tipLeft, width: tipW }]}>
            <Text style={cs.tipDate}>{h.date.slice(8)}/{h.date.slice(5, 7)}/{h.date.slice(0, 4)}</Text>
            <Text style={cs.tipMain}>Billed {money(h.billed)}</Text>
            <Text style={cs.tipSub}>Collected {money(h.collected)}</Text>
            <Text style={cs.tipDim}>{h.bills} bill{h.bills === 1 ? '' : 's'}{prev && prev[hi!] ? ` · earlier ${shortINR(prev[hi!].billed)}` : ''}</Text>
          </View>
        </>
      )}
      {/* tap a day to read its numbers; tap it again to close */}
      <View style={{ position: 'absolute', left: L, top: T, width: pw, height: ph, flexDirection: 'row' }}>
        {days.map((_, i) => (
          <TouchableWithoutFeedback key={i} onPress={() => setHi(v => (v === i ? null : i))}>
            <View style={{ flex: 1 }} />
          </TouchableWithoutFeedback>
        ))}
      </View>
    </View>
  );
}

export type Slice = { label: string; value: number; color: string };

export function Donut({ slices, centerValue, centerLabel, size = 170 }: { slices: Slice[]; centerValue: string; centerLabel: string; size?: number }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  const TICKS = 120, thick = Math.round(size * 0.17);
  const w = (Math.PI * size) / TICKS + 1.6;
  const colorAt = (f: number) => {
    let acc = 0;
    for (const s of slices) { acc += s.value / total; if (f < acc - 1e-9) return s.color; }
    return slices[slices.length - 1]?.color ?? '#E2E8F0';
  };
  return (
    <View style={{ width: size, height: size, alignSelf: 'center' }}>
      {Array.from({ length: TICKS }, (_, i) => (
        <View key={i} pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: size, height: size, transform: [{ rotate: `${(i * 360) / TICKS}deg` }] }}>
          <View style={{ position: 'absolute', left: size / 2 - w / 2, top: 0, width: w, height: thick, backgroundColor: total > 0 ? colorAt((i + 0.5) / TICKS) : '#F1F5F9' }} />
        </View>
      ))}
      <View style={{ position: 'absolute', left: 0, top: 0, width: size, height: size, alignItems: 'center', justifyContent: 'center' }} pointerEvents="none">
        <Text style={cs.cLbl}>{centerLabel}</Text>
        <Text style={cs.cVal}>{centerValue}</Text>
      </View>
    </View>
  );
}

export function DonutLegend({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <View style={{ marginTop: 12 }}>
      {slices.map((s, i) => (
        <View key={i} style={cs.legRow}>
          <View style={[cs.legDot, { backgroundColor: s.color }]} />
          <Text style={cs.legName} numberOfLines={1}>{s.label}</Text>
          <Text style={cs.legAmt}>{money(s.value)} <Text style={{ color: '#94A3B8' }}>({((s.value / total) * 100).toFixed(1)}%)</Text></Text>
        </View>
      ))}
    </View>
  );
}

const cs = StyleSheet.create({
  yLbl:    { color: '#94A3B8', fontSize: 9, textAlign: 'right' },
  xLbl:    { position: 'absolute', width: 40, textAlign: 'center', fontSize: 9 },
  tip:     { position: 'absolute', top: 2, backgroundColor: '#12172B', borderRadius: 9, padding: 8 },
  tipDate: { color: '#9AA4BD', fontSize: 10 },
  tipMain: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', marginTop: 2 },
  tipSub:  { color: '#86EFAC', fontSize: 10, marginTop: 1 },
  tipDim:  { color: '#CBD5E1', fontSize: 10, marginTop: 1 },
  cLbl:    { color: '#94A3B8', fontSize: 11 },
  cVal:    { color: '#0F172A', fontSize: 22, fontWeight: '800' },
  legRow:  { flexDirection: 'row', alignItems: 'center', paddingVertical: 4, gap: 8 },
  legDot:  { width: 10, height: 10, borderRadius: 5 },
  legName: { flex: 1, color: '#0F172A', fontSize: 12, fontWeight: '700' },
  legAmt:  { color: '#475569', fontSize: 11 },
});

export type CmpRow = { name: string; cur: number; prev: number };

/** Horizontal "this period vs earlier period" bars, one pair per row. */
export function CompareBars({ rows, metric }: { rows: CmpRow[]; metric: 'billed' | 'bills' }) {
  const fmtV = (v: number) => metric === 'bills' ? String(Math.round(v)) : shortINR(v);
  const max = Math.max(1, ...rows.flatMap(r => [r.cur, r.prev]));
  const bar = (v: number, color: string, strong: boolean) => (
    <View style={cb.barRow}>
      <View style={[cb.bar, { width: `${Math.max(1, (v / max) * 72)}%`, backgroundColor: color }]} />
      <Text style={[cb.val, strong ? cb.valStrong : cb.valDim]}>{fmtV(v)}</Text>
    </View>
  );
  return (
    <View>
      {rows.map((r, i) => {
        const ch = r.prev > 0 ? ((r.cur - r.prev) / r.prev) * 100 : null;
        return (
          <View key={i} style={{ marginBottom: 14 }}>
            <View style={cb.nameRow}>
              <Text style={cb.name} numberOfLines={1}>{r.name}</Text>
              {ch != null
                ? <Text style={[cb.delta, { color: ch >= 0 ? '#16A34A' : '#DC2626' }]}>{ch >= 0 ? '▲' : '▼'} {Math.abs(ch).toFixed(1)}%</Text>
                : (r.cur > 0 ? <Text style={[cb.delta, { color: '#2563EB' }]}>new</Text> : null)}
            </View>
            {bar(r.cur, '#17B9A1', true)}
            {bar(r.prev, '#D5DAE3', false)}
          </View>
        );
      })}
    </View>
  );
}

const cb = StyleSheet.create({
  nameRow:  { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 3 },
  name:     { color: '#0F172A', fontSize: 12, fontWeight: '700', flexShrink: 1 },
  delta:    { fontSize: 10, fontWeight: '800' },
  barRow:   { flexDirection: 'row', alignItems: 'center', gap: 6, height: 15 },
  bar:      { height: 10, borderRadius: 3 },
  val:      { fontSize: 11 },
  valStrong:{ color: '#0F766E', fontWeight: '800' },
  valDim:   { color: '#94A3B8', fontWeight: '600' },
});
