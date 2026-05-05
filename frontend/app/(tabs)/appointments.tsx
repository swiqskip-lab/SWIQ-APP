import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, useAuth } from '../../auth';
import { COLORS, SPACING, RADIUS } from '../../theme';
import { to12h, prettyDate, assignShiftTokens } from '../../utils/time';

interface Appointment {
  appointment_id: string;
  service_id: string;
  user_name: string;
  status: string;
  queue_number: number;
  booked_at: string;
  scheduled_date?: string | null;
  scheduled_time?: string | null;
  cancellation_reason?: string;
  cancelled_by?: string;
  rescheduled_from?: string | null;
  user_phone?: string;
}

const FILTERS = [
  { key: 'all', label: 'All', icon: 'list-outline' },
  { key: 'done', label: 'Attended', icon: 'checkmark-circle-outline' },
  { key: 'scheduled', label: 'Scheduled', icon: 'calendar-outline' },
  { key: 'waiting', label: 'In queue', icon: 'pulse-outline' },
  { key: 'cancelled', label: 'Cancelled', icon: 'close-circle-outline' },
  { key: 'skipped', label: 'Skipped', icon: 'play-skip-forward-outline' },
];

export default function History() {
  const { token } = useAuth();
  const router = useRouter();
  const [items, setItems] = useState<Appointment[]>([]);
  const [services, setServices] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('all');

  const load = useCallback(async () => {
    try {
      const [appts, allSvc] = await Promise.all([
        apiRequest('/appointments/mine', { method: 'GET' }, token),
        apiRequest('/services', { method: 'GET' }, token),
      ]);
      setItems(appts);
      const m: Record<string, any> = {};
      allSvc.forEach((s: any) => { m[s.service_id] = s; });
      setServices(m);
    } catch {}
    setLoading(false);
    setRefreshing(false);
  }, [token]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items.length, done: 0, scheduled: 0, waiting: 0, cancelled: 0, skipped: 0, serving: 0 };
    for (const a of items) {
      c[a.status] = (c[a.status] || 0) + 1;
    }
    return c;
  }, [items]);

  const appointmentTokenMap = useMemo(() => {
    const grouped: Record<string, Appointment[]> = {};
    for (const a of items) {
      grouped[a.service_id] = grouped[a.service_id] || [];
      grouped[a.service_id].push(a);
    }

    return Object.entries(grouped).reduce((map, [serviceId, appts]) => {
      const svc = services[serviceId];
      const slotMap = assignShiftTokens(appts, svc);
      return { ...map, ...slotMap };
    }, {} as Record<string, string>);
  }, [items, services]);

  const filtered = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((a) => a.status === filter);
  }, [items, filter]);

  const cancelAppointment = async (appt: Appointment) => {
    const doCancel = async (reason: string) => {
      try {
        await apiRequest(`/appointments/${appt.appointment_id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: reason || 'No reason provided' }),
        }, token);
        await load();
      } catch (e: any) {
        Alert.alert('Could not cancel appointment', e?.message || 'Please try again.');
      }
    };

    if (Alert.prompt) {
      Alert.prompt?.(
        'Reason for cancellation',
        'Why do you want to cancel this appointment?',
        async (reason) => {
          if (reason !== undefined) {
            await doCancel(reason.trim());
          }
        },
      );
      return;
    }

    Alert.alert(
      'Cancel appointment',
      'This will cancel your appointment. No reason will be recorded on Android.',
      [
        { text: 'No', style: 'cancel' },
        { text: 'Yes', onPress: async () => await doCancel('No reason provided') },
      ],
    );
  };

  const statusStyle = (s: string) => {
    if (s === 'done') return { bg: COLORS.statusRunningBg, fg: COLORS.statusRunning, icon: 'checkmark' as const };
    if (s === 'serving') return { bg: COLORS.statusRunningBg, fg: COLORS.statusRunning, icon: 'medical' as const };
    if (s === 'scheduled') return { bg: COLORS.statusPausedBg, fg: COLORS.statusPaused, icon: 'calendar' as const };
    if (s === 'waiting') return { bg: '#E6EEF3', fg: COLORS.accent, icon: 'pulse' as const };
    if (s === 'cancelled') return { bg: COLORS.statusDelayedBg, fg: COLORS.statusDelayed, icon: 'close' as const };
    if (s === 'skipped') return { bg: '#F1EBE0', fg: '#8A6B2E', icon: 'play-skip-forward' as const };
    return { bg: COLORS.surfaceMuted, fg: COLORS.textMuted, icon: 'ellipsis-horizontal' as const };
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={COLORS.primary} /></View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
      >
        <Text style={styles.title}>History</Text>
        <Text style={styles.subtitle}>All your appointments</Text>

        {/* Summary grid */}
        <View style={styles.summaryRow}>
          <View style={[styles.summaryCard, { backgroundColor: COLORS.statusRunningBg }]}>
            <Text style={[styles.summaryNum, { color: COLORS.statusRunning }]}>{counts.done || 0}</Text>
            <Text style={styles.summaryLbl}>Attended</Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: COLORS.statusPausedBg }]}>
            <Text style={[styles.summaryNum, { color: COLORS.statusPaused }]}>{counts.scheduled || 0}</Text>
            <Text style={styles.summaryLbl}>Scheduled</Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: COLORS.statusDelayedBg }]}>
            <Text style={[styles.summaryNum, { color: COLORS.statusDelayed }]}>{counts.cancelled || 0}</Text>
            <Text style={styles.summaryLbl}>Cancelled</Text>
          </View>
          <View style={[styles.summaryCard, { backgroundColor: COLORS.surfaceMuted }]}>
            <Text style={[styles.summaryNum, { color: COLORS.primary }]}>{counts.all || 0}</Text>
            <Text style={styles.summaryLbl}>Total</Text>
          </View>
        </View>

        {/* Filter pills */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.filterRow}>
          {FILTERS.map((f) => {
            const active = filter === f.key;
            const n = counts[f.key] ?? 0;
            return (
              <TouchableOpacity
                key={f.key}
                testID={`history-filter-${f.key}`}
                onPress={() => setFilter(f.key)}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Ionicons name={f.icon as any} size={14} color={active ? '#fff' : COLORS.textMain} />
                <Text style={[styles.filterText, active && { color: '#fff' }]}>{f.label}</Text>
                <View style={[styles.countBadge, active && { backgroundColor: 'rgba(255,255,255,0.2)' }]}>
                  <Text style={[styles.countText, active && { color: '#fff' }]}>{n}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {filtered.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="file-tray-outline" size={40} color={COLORS.textMuted} />
            <Text style={styles.emptyText}>No {filter === 'all' ? 'appointments' : filter} yet</Text>
          </View>
        ) : (
          filtered.map((a) => {
            const st = statusStyle(a.status);
            const svc = services[a.service_id] || {};
            const whenText = a.scheduled_date && a.scheduled_time
              ? `${prettyDate(a.scheduled_date)} · ${to12h(a.scheduled_time)}`
              : new Date(a.booked_at).toLocaleString();
            return (
              <View key={a.appointment_id} style={styles.card} testID={`appt-${a.appointment_id}`}>
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.svcName} numberOfLines={1}>{svc.name || 'Service'}</Text>
                    <Text style={styles.svcProvider} numberOfLines={1}>
                      {svc.provider_name || '—'} · {(svc.category || '').toUpperCase()}
                    </Text>
                  </View>
                  <View style={[styles.statusPill, { backgroundColor: st.bg }]}>
                    <Ionicons name={st.icon} size={12} color={st.fg} />
                    <Text style={[styles.statusText, { color: st.fg }]}>{a.status}</Text>
                  </View>
                </View>

                <View style={styles.metaRow}>
                  <View style={styles.metaItem}>
                    <Ionicons name="pricetag-outline" size={13} color={COLORS.textMuted} />
                    <Text style={styles.metaText}>Token #{appointmentTokenMap[a.appointment_id] || String(a.queue_number ?? '--')}</Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Ionicons name="time-outline" size={13} color={COLORS.textMuted} />
                    <Text style={styles.metaText}>{whenText}</Text>
                  </View>
                  {svc.location ? (
                    <View style={styles.metaItem}>
                      <Ionicons name="location-outline" size={13} color={COLORS.textMuted} />
                      <Text style={styles.metaText} numberOfLines={1}>{svc.location}</Text>
                    </View>
                  ) : null}
                </View>

                {(a.status === 'cancelled' || (a.status === 'scheduled' && (!a.scheduled_date || !a.scheduled_time))) ? (
                  <View style={styles.reasonBox}>
                    <Text style={styles.reasonLabel}>
                      {a.status === 'cancelled'
                        ? `CANCELLED${a.cancelled_by ? ` BY ${a.cancelled_by.toUpperCase()}` : ''}`
                        : 'BOOKING UPDATE'}
                    </Text>
                    <Text style={styles.reasonText}>
                      {a.status === 'cancelled'
                        ? (a.cancellation_reason || 'This appointment was cancelled before a reason could be recorded.')
                        : 'This appointment slot was removed before a cancellation note was recorded. You can reschedule or cancel it.'}
                    </Text>
                    <View style={styles.actionRow}> 
                      <TouchableOpacity
                        style={styles.rescheduleActionBtn}
                        onPress={() => router.push(`/service/${a.service_id}?reschedule_appt=${a.appointment_id}`)}
                      >
                        <Ionicons name="calendar-outline" size={16} color="#fff" />
                        <Text style={styles.rescheduleActionText}>Reschedule</Text>
                      </TouchableOpacity>
                      {a.status === 'scheduled' ? (
                        <TouchableOpacity
                          style={[styles.rescheduleActionBtn, styles.cancelActionBtn]}
                          onPress={() => cancelAppointment(a)}
                        >
                          <Ionicons name="close-outline" size={16} color={COLORS.statusDelayed} />
                          <Text style={styles.cancelActionText}>Cancel</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                ) : null}

                {a.rescheduled_from ? (
                  <Text style={styles.rescheduledNote}>↩︎ Rescheduled from {a.rescheduled_from}</Text>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: SPACING.lg, gap: SPACING.sm, paddingBottom: SPACING.xl * 2 },
  title: { fontSize: 32, fontWeight: '700', color: COLORS.primary, letterSpacing: -1 },
  subtitle: { fontSize: 14, color: COLORS.textMuted, marginBottom: SPACING.md, fontWeight: '400' },
  summaryRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  summaryCard: { 
    flex: 1, 
    padding: SPACING.md, 
    borderRadius: RADIUS.input, 
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  summaryNum: { fontSize: 24, fontWeight: '900', letterSpacing: -0.5 },
  summaryLbl: { fontSize: 11, color: COLORS.textMuted, letterSpacing: 0.5, marginTop: 4, fontWeight: '600', textTransform: 'uppercase' },
  filterRow: { gap: 8, paddingVertical: 8, paddingRight: SPACING.lg },
  filterText: { fontSize: 13, color: COLORS.textMain, fontWeight: '600' },
  countBadge: { 
    backgroundColor: COLORS.surfaceMuted, 
    paddingHorizontal: 8, 
    paddingVertical: 2, 
    borderRadius: 10, 
    minWidth: 20, 
    alignItems: 'center',
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 1,
  },
  countText: { fontSize: 11, fontWeight: '800', color: COLORS.textMuted },
  filterPill: {
    flexDirection: 'row', 
    alignItems: 'center', 
    gap: 6,
    paddingHorizontal: 16, 
    paddingVertical: 10,
    borderRadius: RADIUS.pill, 
    borderWidth: 1, 
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  filterPillActive: { 
    backgroundColor: COLORS.primary, 
    borderColor: COLORS.primary,
    shadowColor: COLORS.primary,
    shadowOpacity: 0.2,
    elevation: 2,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card, 
    borderWidth: 1, 
    borderColor: COLORS.border,
    padding: SPACING.lg, 
    gap: SPACING.md, 
    marginTop: 8,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.md },
  svcName: { fontSize: 18, fontWeight: '700', color: COLORS.textMain, letterSpacing: -0.5 },
  svcProvider: { fontSize: 12, color: COLORS.textMuted, marginTop: 3, letterSpacing: 0.3, fontWeight: '500' },
  statusPill: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    gap: 6, 
    paddingHorizontal: 12, 
    paddingVertical: 6, 
    borderRadius: RADIUS.pill,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 1,
  },
  statusText: { fontSize: 12, fontWeight: '700', textTransform: 'capitalize', letterSpacing: 0.5 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.lg, marginTop: 4 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText: { fontSize: 13, color: COLORS.textMuted, fontWeight: '500' },
  reasonBox: { 
    backgroundColor: COLORS.statusDelayedBg, 
    padding: SPACING.md, 
    borderRadius: RADIUS.input, 
    marginTop: 8,
    borderWidth: 1,
    borderColor: COLORS.statusDelayed,
    shadowColor: COLORS.statusDelayed,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  reasonLabel: { fontSize: 11, letterSpacing: 1, color: COLORS.statusDelayed, fontWeight: '800' },
  reasonText: { fontSize: 14, color: COLORS.statusDelayed, marginTop: 4, fontStyle: 'italic', fontWeight: '500' },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 12,
  },
  rescheduleActionBtn: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    justifyContent: 'center',
    gap: 6,
    marginTop: 0, 
    paddingVertical: 10, 
    paddingHorizontal: 16,
    backgroundColor: COLORS.statusDelayed,
    borderRadius: RADIUS.pill,
    shadowColor: COLORS.statusDelayed,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 3,
  },
  cancelActionBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.statusDelayed,
  },
  rescheduleActionText: { fontSize: 13, color: '#fff', fontWeight: '700', letterSpacing: 0.3 },
  cancelActionText: { fontSize: 13, color: COLORS.statusDelayed, fontWeight: '700', letterSpacing: 0.3 },
  rescheduledNote: { fontSize: 12, color: COLORS.statusPaused, fontStyle: 'italic', fontWeight: '600' },
  emptyBox: { padding: SPACING.xl * 2, alignItems: 'center', gap: SPACING.md },
  emptyText: { color: COLORS.textMuted, fontSize: 16, fontWeight: '500', textAlign: 'center' },
});
