import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Animated,
  Easing,
  Alert,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { useAuth, apiRequest, BACKEND } from '../../auth';
import { COLORS, SPACING, RADIUS } from '../../theme';
import { Ionicons } from '@expo/vector-icons';
import { to12h, prettyDate, formatShiftToken, parseTimeMins, assignShiftTokens } from '../../utils/time';

interface Appt {
  appointment_id: string;
  service_id: string;
  user_id: string;
  status: string;
  position: number;
  queue_number: number | string;
  scheduled_date?: string | null;
  scheduled_time?: string | null;
  cancellation_reason?: string;
  rescheduled_from?: string | null;
  booked_at: string;
}

interface LiveState {
  [service_id: string]: any; // snapshot per service
}

export default function MyQueue() {
  const { user, token } = useAuth();
  const router = useRouter();
  const [appts, setAppts] = useState<Appt[]>([]);
  const [services, setServices] = useState<Record<string, any>>({});
  const [live, setLive] = useState<LiveState>({});
  const [loading, setLoading] = useState(true);
  const pulse = useRef(new Animated.Value(1)).current;
  const blink = useRef(new Animated.Value(1)).current;
  const wsRefs = useRef<Record<string, WebSocket>>({});
  const [cancelFor, setCancelFor] = useState<Appt | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Continuous loop for the LIVE STATUS green dot
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(blink, { toValue: 0.25, duration: 600, useNativeDriver: true }),
        Animated.timing(blink, { toValue: 1, duration: 600, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [blink]);

  // High precision timer for minute-by-minute wait time countdowns
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const clockId = setInterval(() => setNow(new Date()), 10000); 
    return () => clearInterval(clockId);
  }, []);

  const isAppointmentExpired = useCallback((a: Appt, svc: any) => {
    if (a.status !== 'scheduled' || !a.scheduled_date || !a.scheduled_time) return false;
    try {
      const dt = new Date(`${a.scheduled_date}T${a.scheduled_time}:00`);
      const buffer = (svc?.avg_minutes_per_person || 15) * 60_000;
      return dt.getTime() + buffer < Date.now();
    } catch {
      return false;
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [mine, all] = await Promise.all([
        apiRequest('/appointments/mine', { method: 'GET' }, token),
        apiRequest('/services', { method: 'GET' }, token),
      ]);
      
      const svcMap: Record<string, any> = {};
      for (const s of all) svcMap[s.service_id] = s;
      setServices(svcMap);

      // Active = waiting / serving / scheduled
      const active = mine.filter((a: Appt) => ['waiting', 'serving', 'scheduled'].includes(a.status));
      
      // Apply slot-based tokenization per service
      const slotMapByService: Record<string, Record<string, string>> = {};
      const serviceIds = Array.from(new Set(active.map((a: Appt) => a.service_id))) as string[];
      
      for (const serviceId of serviceIds) {
        const apptsByService = active.filter((a: Appt) => a.service_id === serviceId);
        const svc = svcMap[serviceId];
        slotMapByService[serviceId] = assignShiftTokens(apptsByService, svc);
      }
      
      const withSlots = active.map((a: Appt) => ({
        ...a,
        queue_number: (slotMapByService[a.service_id] || {})[a.appointment_id] || a.queue_number,
      }));
      
      // Sort: LIVE (waiting/serving) first, then scheduled by soonest upcoming date/time ASC
      const isLiveStatus = (s: string) => s === 'waiting' || s === 'serving';
      withSlots.sort((a: Appt, b: Appt) => {
        const aLive = isLiveStatus(a.status);
        const bLive = isLiveStatus(b.status);
        if (aLive !== bLive) return aLive ? -1 : 1;
        
        const aExpired = isAppointmentExpired(a, svcMap[a.service_id]);
        const bExpired = isAppointmentExpired(b, svcMap[b.service_id]);
        if (aExpired !== bExpired) return aExpired ? 1 : -1;
        
        // Compare by scheduled_date + chronologically scheduled_time
        const aDate = a.scheduled_date || '9999-12-31';
        const bDate = b.scheduled_date || '9999-12-31';
        if (aDate !== bDate) return aDate.localeCompare(bDate);
        
        const minsA = parseTimeMins(a.scheduled_time);
        const minsB = parseTimeMins(b.scheduled_time);
        if (minsA !== minsB) return minsA - minsB;
        
        const qA = parseInt(String(a.queue_number || '').replace(/\D/g, '')) || 0;
        const qB = parseInt(String(b.queue_number || '').replace(/\D/g, '')) || 0;
        return qA - qB;
      });
      setAppts(withSlots);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [token, isAppointmentExpired]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  useFocusEffect(useCallback(() => {
    const id = setInterval(() => { load(); }, 30000);
    return () => clearInterval(id);
  }, [load]));

  // Open one WS per unique live service (not scheduled-only)
  useEffect(() => {
    const liveSvcIds = Array.from(new Set(
      appts.filter((a) => a.status === 'waiting' || a.status === 'serving').map((a) => a.service_id),
    ));
    // Close stale
    Object.keys(wsRefs.current).forEach((sid) => {
      if (!liveSvcIds.includes(sid)) {
        wsRefs.current[sid]?.close();
        delete wsRefs.current[sid];
      }
    });
    liveSvcIds.forEach((sid) => {
      if (wsRefs.current[sid]) return;
      const ws = new WebSocket(BACKEND.replace(/^http/, 'ws') + `/api/ws/queue/${sid}`);
      wsRefs.current[sid] = ws;
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'queue_update') {
            setLive((prev) => ({ ...prev, [sid]: msg.data }));
          } else if (msg.type === 'status_update') {
            const newStatus = msg.data?.status;
            if (newStatus) {
              setLive((prev) => ({
                ...prev,
                [sid]: { ...prev[sid], status: newStatus },
              }));
              setServices((prev) => ({
                ...prev,
                [sid]: { ...prev[sid], status: newStatus },
              }));
            }
          }
        } catch {}
      };
    });
    return () => { /* cleanup on unmount */ };
  }, [appts]);

  useEffect(() => {
    return () => {
      Object.values(wsRefs.current).forEach((ws) => ws.close());
      wsRefs.current = {};
    };
  }, []);

  const doCancel = async () => {
    if (!cancelFor) return;
    try {
      await apiRequest(`/appointments/${cancelFor.appointment_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason.trim() || 'No reason' }),
      }, token);
      setCancelFor(null);
      setCancelReason('');
      load();
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(e.message);
      else Alert.alert('Error', e.message);
    }
  };

  const getWaitInfo = (appt: Appt, svc: any, snap: any) => {
    const avg = snap?.avg_minutes_per_person || svc?.avg_minutes_per_person || 15;
    const isServingMe = snap?.now_serving?.appointment_id === appt.appointment_id || appt.status === 'serving';

    if (isServingMe) {
      return { label: 'WAITING TIME', wait: '0m', ahead: 'NOW', avg: `${avg}m` };
    }

    const waitingArray = (snap?.queue || [])
      .filter((q: any) => q.status === 'waiting' || q.status === 'scheduled')
      .sort((a: any, b: any) => {
        const minsA = parseTimeMins(a.scheduled_time);
        const minsB = parseTimeMins(b.scheduled_time);
        if (minsA !== minsB) return minsA - minsB;
        const qA = parseInt(String(a.queue_number || '').replace(/\D/g, '')) || 0;
        const qB = parseInt(String(b.queue_number || '').replace(/\D/g, '')) || 0;
        return qA - qB;
      });

    const myIndex = waitingArray.findIndex((q: any) => q.appointment_id === appt.appointment_id);
    
    let aheadOfMe = 0;
    let displayWaitTime = '--';
    let waitLabel = 'WAITING TIME';

    if (appt.scheduled_time) {
      const [myH, myM] = appt.scheduled_time.split(':').map(Number);
      const myMins = myH * 60 + myM;
      
      const actualIndex = myIndex >= 0 ? myIndex : waitingArray.length;

      for (let i = 0; i < actualIndex; i++) {
        const p = waitingArray[i];
        if (p.scheduled_time) {
          const [pH, pM] = p.scheduled_time.split(':').map(Number);
          if (Math.abs(myMins - (pH * 60 + pM)) <= 180) aheadOfMe++;
        } else {
          aheadOfMe++;
        }
      }

      const target = new Date(now);
      target.setHours(myH, myM, 0, 0);
      let diffMins = Math.ceil((target.getTime() - now.getTime()) / 60000);

      if (diffMins > 90) {
        displayWaitTime = `${to12h(appt.scheduled_time)}`;
        waitLabel = 'STARTS AT';
      } else if (diffMins > 0) {
        displayWaitTime = `~${diffMins}m`;
      } else {
        displayWaitTime = `~${(snap?.now_serving ? avg : 0) + (aheadOfMe * avg)}m`;
      }
    } else {
      aheadOfMe = myIndex >= 0 ? myIndex : 0;
      displayWaitTime = `~${(snap?.now_serving ? avg : 0) + (aheadOfMe * avg)}m`;
    }

    return { label: waitLabel, wait: displayWaitTime, ahead: aheadOfMe.toString(), avg: `${avg}m` };
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={COLORS.primary} /></View>
      </SafeAreaView>
    );
  }

  if (appts.length === 0) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.empty}>
          <View style={styles.emptyIconBox}><Ionicons name="pulse-outline" size={56} color={COLORS.accent} /></View>
          <Text style={styles.emptyTitle}>No active appointments</Text>
          <Text style={styles.emptySub}>Book a service to track your position here.</Text>
          <TouchableOpacity testID="queue-goto-discover" style={styles.primaryBtn} onPress={() => router.push('/discover')}>
            <Text style={styles.primaryBtnText}>Browse services</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const statusMap: any = {
    waiting: { bg: COLORS.statusRunningBg, fg: COLORS.statusRunning, label: 'Live queue' },
    serving: { bg: COLORS.statusRunningBg, fg: COLORS.statusRunning, label: 'Being served' },
    scheduled: { bg: COLORS.statusPausedBg, fg: COLORS.statusPaused, label: 'Scheduled' },
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        {appts.map((a) => {
          const svc = services[a.service_id] || {};
          const snap = live[a.service_id];
          const isLive = a.status === 'waiting' || a.status === 'serving';
          const expired = isAppointmentExpired(a, svc);
          
          const waitInfo = getWaitInfo(a, svc, snap);
          const isNow = waitInfo?.ahead === 'NOW';

          const st = expired
            ? { bg: COLORS.surfaceMuted, fg: COLORS.statusDelayed, label: 'Closed' }
            : (statusMap[a.status] || statusMap.waiting);

          const tokenStr = String(a.queue_number) || '--';

          return (
            <View
              key={a.appointment_id}
              style={[styles.apptCard, expired && styles.apptCardExpired]}
              testID={`myq-appt-${a.appointment_id}`}
            >
              <TouchableOpacity
                testID={`myq-appt-card-${a.appointment_id}`}
                activeOpacity={0.7}
                onPress={() => router.push(`/service/${a.service_id}`)}
              >
                <View style={styles.apptHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.svcName}>{svc.name || 'Service'}</Text>
                    <Text style={styles.svcProvider}>{svc.provider_name || ''}</Text>
                  </View>
                  <View style={[styles.statusPill, { backgroundColor: st.bg, borderColor: st.fg + '33' }]}>
                    <View style={[styles.statusDot, { backgroundColor: st.fg }]} />
                    <Text style={[styles.statusText, { color: st.fg }]}>{st.label}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={COLORS.textMuted} style={{ marginLeft: 4 }} />
                </View>

                {isLive ? (
                  <Animated.View style={[styles.hero, { transform: [{ scale: pulse }] }]}>
                    {isNow ? (
                      <>
                        <Text style={styles.youArePrefix}>IT&apos;S YOUR TURN</Text>
                        <Text style={styles.nowText}>NOW</Text>
                      </>
                    ) : (
                      <>
                        <Text style={styles.youArePrefix}>PEOPLE AHEAD OF YOU</Text>
                        <Text style={styles.positionText}>{waitInfo?.ahead}</Text>
                        
                        {waitInfo?.wait.includes('m') && parseInt(waitInfo.wait.replace(/\D/g, '')) > 0 ? (
                          <View style={styles.etaClockBadge}>
                            <Ionicons name="time" size={12} color={COLORS.primary} />
                            <Text style={styles.etaClockText}>
                              Estimated turn at {(() => {
                                const mins = parseInt(waitInfo.wait.replace(/\D/g, '')) || 0;
                                const t = new Date(Date.now() + mins * 60_000);
                                return t.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit', hour12: true });
                              })()}
                            </Text>
                          </View>
                        ) : null}
                      </>
                    )}
                  </Animated.View>
                ) : (
                  <View style={styles.scheduledBox}>
                    <Ionicons name="calendar-outline" size={24} color={COLORS.primary} />
                    <View style={{ flex: 1, marginLeft: SPACING.sm }}>
                      <Text style={styles.schedDate}>{prettyDate(a.scheduled_date)}</Text>
                      <Text style={styles.schedTime}>{to12h(a.scheduled_time)}</Text>
                      {(() => {
                        try {
                          const dt = new Date(`${a.scheduled_date}T${a.scheduled_time}:00`);
                          const diffMs = dt.getTime() - Date.now();
                          if (expired) return <Text style={styles.schedCountdown}>Slot has passed</Text>;
                          if (diffMs <= 0) return <Text style={[styles.schedCountdown, { color: COLORS.statusRunning }]}>Starting now</Text>;
                          const mins = Math.round(diffMs / 60_000);
                          if (mins < 60) return <Text style={[styles.schedCountdown, mins <= 15 && { color: COLORS.statusPaused }]}>Starts in {mins} min</Text>;
                          const hrs = Math.floor(mins / 60);
                          const rem = mins % 60;
                          if (hrs < 24) return <Text style={styles.schedCountdown}>Starts in {hrs}h{rem > 0 ? ` ${rem}m` : ''}</Text>;
                          const days = Math.floor(hrs / 24);
                          return <Text style={styles.schedCountdown}>In {days} day{days === 1 ? '' : 's'}</Text>;
                        } catch { return null; }
                      })()}
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.tokenLabelMini}>TOKEN</Text>
                      <Text style={styles.tokenText}>#{tokenStr}</Text>
                    </View>
                  </View>
                )}

                {isLive && snap?.now_serving ? (
                  <View style={styles.doctorStatusBox}>
                    <View style={styles.doctorStatusSection}>
                      <Text style={styles.doctorStatusLabel}>DOCTOR IS SERVING</Text>
                      <Text style={styles.doctorServingToken}>#{snap.now_serving.queue_number}</Text>
                    </View>
                    <View style={styles.statusDivider} />
                    <View style={styles.doctorStatusSection}>
                      <Text style={styles.userStatusLabel}>YOUR TOKEN</Text>
                      <Text style={styles.userToken}>#{tokenStr}</Text>
                      {waitInfo?.ahead && waitInfo.ahead !== 'NOW' ? (
                        <Text style={styles.positionAhead}>{waitInfo.ahead} ahead of you</Text>
                      ) : null}
                    </View>
                  </View>
                ) : null}

                {a.rescheduled_from ? (
                  <Text style={styles.rescheduledNote}>
                    Rescheduled from {a.rescheduled_from}
                  </Text>
                ) : null}
              </TouchableOpacity>

              {expired ? (
                <View style={styles.expiredBanner}>
                  <Ionicons name="lock-closed" size={14} color={COLORS.statusDelayed} />
                  <Text style={styles.expiredBannerText}>
                    This appointment date has passed. Please book a new slot.
                  </Text>
                </View>
              ) : (
                <View style={styles.actionRow}>
                  <TouchableOpacity
                    testID={`myq-reschedule-${a.appointment_id}`}
                    style={styles.rescheduleBtn}
                    onPress={() => router.push(`/service/${a.service_id}?reschedule_appt=${a.appointment_id}`)}
                  >
                    <Ionicons name="calendar-outline" size={14} color="#fff" />
                    <Text style={styles.rescheduleText}>Reschedule</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    testID={`myq-cancel-${a.appointment_id}`}
                    style={styles.cancelBtnOutline}
                    onPress={() => { setCancelFor(a); setCancelReason(''); }}
                  >
                    <Ionicons name="close-outline" size={14} color={COLORS.statusDelayed} />
                    <Text style={styles.cancelBtnOutlineText}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>

      <Modal visible={!!cancelFor} animationType="slide" transparent onRequestClose={() => setCancelFor(null)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalRoot}>
          <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setCancelFor(null)} />
          <View style={styles.modalCard}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>Cancel appointment?</Text>
            <Text style={styles.modalSub}>Please tell the provider why you&apos;re cancelling.</Text>
            <TextInput
              testID="myq-cancel-reason-input"
              autoFocus
              value={cancelReason}
              onChangeText={setCancelReason}
              placeholder="e.g. I&apos;m no longer able to make it"
              placeholderTextColor={COLORS.textMuted}
              style={[styles.modalInput, { minHeight: 80 }]}
              multiline
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setCancelFor(null)}>
                <Text style={styles.modalCancelText}>Keep it</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="myq-cancel-confirm"
                style={styles.modalConfirm}
                onPress={doCancel}
              >
                <Text style={styles.modalConfirmText}>Confirm cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: SPACING.lg, gap: SPACING.md, paddingBottom: SPACING.xl * 2 },
  topLabel: { fontSize: 11, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700' },
  heroTitle: { fontSize: 32, fontWeight: '300', color: COLORS.primary, letterSpacing: -1, marginBottom: SPACING.sm },
  apptCard: {
    backgroundColor: COLORS.surface, borderRadius: RADIUS.card,
    borderWidth: 1, borderColor: COLORS.border, padding: SPACING.md, gap: SPACING.sm,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
  },
  apptCardExpired: {
    backgroundColor: COLORS.surfaceMuted,
    borderColor: COLORS.statusDelayed + '33',
    opacity: 0.85,
    shadowOpacity: 0.1,
    elevation: 3,
  },
  expiredBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingVertical: 10, paddingHorizontal: SPACING.md,
    backgroundColor: COLORS.statusDelayedBg, borderRadius: RADIUS.input,
    borderWidth: 1, borderColor: COLORS.statusDelayed + '33',
  },
  expiredBannerText: {
    flex: 1, fontSize: 12, fontWeight: '600', color: COLORS.statusDelayed,
  },
  apptHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  svcName: { fontSize: 18, fontWeight: '600', color: COLORS.textMain },
  svcProvider: { fontSize: 12, color: COLORS.textMuted, marginTop: 2 },
  statusPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 10, paddingVertical: 4,
    borderRadius: RADIUS.pill, borderWidth: 1,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 1,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: '600' },
  hero: { alignItems: 'center', paddingVertical: SPACING.md, backgroundColor: COLORS.surfaceMuted, borderRadius: RADIUS.input, marginTop: 4 },
  youArePrefix: { fontSize: 10, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700' },
  positionText: { fontSize: 72, fontWeight: '800', color: COLORS.primary, letterSpacing: -3, lineHeight: 76 },
  positionSub: { fontSize: 13, color: COLORS.textMuted, marginTop: 2 },
  etaClockBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: COLORS.primary + '14',
    borderWidth: 1, borderColor: COLORS.primary + '33',
    borderRadius: RADIUS.pill,
    paddingHorizontal: 10, paddingVertical: 4,
    marginTop: 8,
  },
  etaClockText: { fontSize: 11, color: COLORS.primary, fontWeight: '700', letterSpacing: 0.4 },
  nowText: { fontSize: 48, fontWeight: '800', color: COLORS.statusRunning, letterSpacing: -2 },
  scheduledBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.surfaceMuted, padding: SPACING.md, borderRadius: RADIUS.input, marginTop: 4 },
  doctorStatusBox: { 
    marginTop: SPACING.md, 
    flexDirection: 'row', 
    alignItems: 'center',
    backgroundColor: COLORS.primary + '12',
    borderRadius: RADIUS.input,
    borderWidth: 1.5,
    borderColor: COLORS.primary + '33',
    overflow: 'hidden',
  },
  doctorStatusSection: { 
    flex: 1, 
    paddingVertical: SPACING.md, 
    paddingHorizontal: SPACING.md,
    alignItems: 'center' 
  },
  statusDivider: { 
    width: 1.5, 
    backgroundColor: COLORS.primary + '33',
    height: '70%',
  },
  doctorStatusLabel: { fontSize: 10, color: COLORS.primary, fontWeight: '800', letterSpacing: 1.5 },
  doctorServingToken: { fontSize: 36, fontWeight: '900', color: COLORS.primary, marginTop: 6, letterSpacing: -1 },
  userStatusLabel: { fontSize: 10, color: COLORS.accent, fontWeight: '800', letterSpacing: 1.5 },
  userToken: { fontSize: 36, fontWeight: '900', color: COLORS.accent, marginTop: 6, letterSpacing: -1 },
  positionAhead: { fontSize: 12, color: COLORS.textMuted, marginTop: 4, fontWeight: '600' },
  schedDate: { fontSize: 16, fontWeight: '600', color: COLORS.primary },
  schedTime: { fontSize: 13, color: COLORS.textMuted, marginTop: 2 },
  schedCountdown: { fontSize: 20, color: COLORS.primary, fontWeight: '800', marginTop: 6, letterSpacing: 0.2 },
  tokenLabelMini: { fontSize: 9, color: COLORS.textMuted, fontWeight: '700', letterSpacing: 1 },
  tokenText: { fontSize: 18, fontWeight: '700', color: COLORS.accent },
  rescheduledNote: { fontSize: 11, color: COLORS.statusPaused, fontStyle: 'italic', textAlign: 'center' },
  tapHintRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
    marginTop: SPACING.sm, paddingTop: SPACING.sm,
    borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  tapHint: { fontSize: 10, color: COLORS.textMuted, fontStyle: 'italic' },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: SPACING.sm },
  rescheduleBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 11, borderRadius: RADIUS.pill, backgroundColor: COLORS.primary,
  },
  rescheduleText: { color: '#fff', fontSize: 13, fontWeight: '700', letterSpacing: 0.3 },
  cancelBtnOutline: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 11, borderRadius: RADIUS.pill,
    backgroundColor: COLORS.surface, borderWidth: 1.5, borderColor: COLORS.statusDelayed,
  },
  cancelBtnOutlineText: { color: COLORS.statusDelayed, fontSize: 13, fontWeight: '700', letterSpacing: 0.3 },
  cancelRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 10, marginTop: 4,
  },
  cancelText: { color: COLORS.statusDelayed, fontSize: 13, fontWeight: '500' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: SPACING.xl, gap: SPACING.md },
  emptyIconBox: { width: 96, height: 96, borderRadius: 48, backgroundColor: COLORS.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 22, fontWeight: '500', color: COLORS.primary, marginTop: SPACING.md },
  emptySub: { fontSize: 14, color: COLORS.textMuted, textAlign: 'center', maxWidth: 260 },
  primaryBtn: { backgroundColor: COLORS.primary, paddingHorizontal: SPACING.xl, paddingVertical: 14, borderRadius: RADIUS.pill, marginTop: SPACING.md },
  primaryBtnText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  modalCard: {
    backgroundColor: COLORS.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: SPACING.lg, paddingBottom: SPACING.xl, gap: SPACING.sm,
  },
  modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.border, alignSelf: 'center', marginBottom: SPACING.sm },
  modalTitle: { fontSize: 20, fontWeight: '600', color: COLORS.primary },
  modalSub: { fontSize: 13, color: COLORS.textMuted, marginBottom: SPACING.sm },
  modalInput: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: RADIUS.input,
    padding: SPACING.md, fontSize: 15, color: COLORS.textMain, backgroundColor: COLORS.surface,
    textAlignVertical: 'top',
  },
  modalActions: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md },
  modalCancel: { flex: 1, paddingVertical: 14, alignItems: 'center', borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted },
  modalCancelText: { color: COLORS.textMain, fontWeight: '500' },
  modalConfirm: { flex: 2, paddingVertical: 14, alignItems: 'center', borderRadius: RADIUS.pill, backgroundColor: COLORS.statusDelayed },
  modalConfirmText: { color: '#fff', fontWeight: '600' },
});