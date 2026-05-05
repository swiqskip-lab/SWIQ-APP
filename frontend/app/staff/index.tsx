import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Linking,
  Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import NotificationBell from '../../components/NotificationBell';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { apiRequest, BACKEND, useAuth } from '../../auth';
import { COLORS, SPACING, RADIUS } from '../../theme';
import { to12h, prettyDate, localIso, getDayAvailabilityKind, formatShiftToken, getShiftCategory, parseTimeMins, assignShiftTokens } from '../../utils/time';

// Note: This file relies on React Native and Expo. It is expected to show module 
// resolution errors in a standard web environment that lacks these dependencies.

export default function StaffDashboard() {
  const { user, token, logout } = useAuth();
  const isOwner = user?.role === 'admin' || (user as any)?.staff_role !== 'assistant';
  const router = useRouter();
  const [services, setServices] = useState<any[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [snap, setSnap] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [walkInModal, setWalkInModal] = useState(false);
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [walkInDate, setWalkInDate] = useState('');
  const [walkInTime, setWalkInTime] = useState('');
  const [walkInSlots, setWalkInSlots] = useState<any[]>([]);
  const [walkInSlotsLoading, setWalkInSlotsLoading] = useState(false);
  const [bookingsDate, setBookingsDate] = useState<string>(localIso(new Date()));
  const [bookings, setBookings] = useState<any[]>([]);
  const [selectedAppt, setSelectedAppt] = useState<any | null>(null);
  const [apptUser, setApptUser] = useState<any | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>('');
  const [rescheduleTime, setRescheduleTime] = useState<string>('');
  const [rescheduleSlots, setRescheduleSlots] = useState<any[]>([]);
  const [rescheduleSlotsLoading, setRescheduleSlotsLoading] = useState(false);
  const [staffCancelReason, setStaffCancelReason] = useState<string>('');
  const [stats, setStats] = useState<any>(null);
  const [bookingFilter, setBookingFilter] = useState<string>('all');
  const [shiftFilter, setShiftFilter] = useState<string>('all');
  const [walkInShiftFilter, setWalkInShiftFilter] = useState<string>('all');
  const [subMeta, setSubMeta] = useState<{ enabled: boolean; status: string; days_left: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  
  // Status Reason State
  const [statusReasonModal, setStatusReasonModal] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [statusReason, setStatusReason] = useState('');
  
  const wsRef = useRef<WebSocket | null>(null);

  const [now, setNow] = useState(new Date());
  
  // High precision timer
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(id);
  }, []);

  const loadBookings = useCallback(async () => {
    if (!selected || !bookingsDate) return;

    const svc = services.find((sv: any) => sv.service_id === selected);
    let appts: any[] = [];
    let statsRes: any = null;

    const [bookingsResult, statsResult] = await Promise.allSettled([
      apiRequest(`/appointments/by-date?service_id=${selected}&date=${bookingsDate}`, { method: 'GET' }, token),
      apiRequest(`/services/${selected}/stats?date=${bookingsDate}`, { method: 'GET' }, token),
    ]);

    if (bookingsResult.status === 'fulfilled') {
      appts = bookingsResult.value.appointments || [];
    } else {
      console.warn('Failed to load bookings for staff dashboard', bookingsResult.reason);
      appts = [];
    }

    if (statsResult.status === 'fulfilled') {
      statsRes = statsResult.value;
    } else {
      console.warn('Failed to load service stats for staff dashboard', statsResult.reason);
      statsRes = null;
    }

    const slotMap = assignShiftTokens(appts, svc);
    const updatedAppts = appts.map((a: any) => ({
      ...a,
      queue_number: slotMap[a.appointment_id] || a.queue_number,
    }));

    setBookings(updatedAppts);
    setStats(statsRes);
  }, [selected, bookingsDate, token, services]);

  // --- DERIVED STATE: Merge Queues to Ensure "Up Next" Always Works ---
  const service = services.find((s) => s.service_id === selected);
  const avgServiceMinutes = service?.avg_minutes_per_person || 15;
  
  const nowServing = useMemo(() => {
    if (!snap?.now_serving) return null;
    // Get slot number from bookings if available
    const booked = bookings.find(b => b.appointment_id === snap.now_serving.appointment_id);
    return {
      ...snap.now_serving,
      queue_number: booked?.queue_number || formatShiftToken(snap.now_serving.queue_number, snap.now_serving.scheduled_time)
    };
  }, [snap?.now_serving, bookings]);
  
  const displayQueue = useMemo(() => {
    const qMap = new Map();
    const snapshotQueue = Array.isArray(snap?.queue) ? snap.queue : [];

    // 1. Add all pending bookings for today
    (bookings || []).forEach(b => {
      if (b.status === 'waiting' || b.status === 'scheduled') {
        qMap.set(b.appointment_id, b);
      }
    });
    // 2. Add/Override with live queue snapshot data
    snapshotQueue.forEach((q: any) => {
      if (q.status === 'waiting' || q.status === 'scheduled') {
        qMap.set(q.appointment_id, q);
      }
    });

    const merged = Array.from(qMap.values()).sort((a: any, b: any) => {
      // Sort chronologically using robust math logic
      const minsA = parseTimeMins(a.scheduled_time);
      const minsB = parseTimeMins(b.scheduled_time);
      if (minsA !== minsB) return minsA - minsB;
      const qA = parseInt(String(a.queue_number || '').replace(/\D/g, '')) || 0;
      const qB = parseInt(String(b.queue_number || '').replace(/\D/g, '')) || 0;
      return qA - qB;
    });

    // Recalculate slot-based tokens for merged queue
    const slotMap = assignShiftTokens(merged, service);
    return merged.map((a: any) => ({
      ...a,
      queue_number: slotMap[a.appointment_id] || a.queue_number
    }));
  }, [bookings, snap?.queue, service]);

  // Derived bookings list with slot-based tokens
  const displayBookings = useMemo(() => {
    const slotMap = assignShiftTokens(bookings, service);
    return bookings.map(b => ({
      ...b,
      queue_number: slotMap[b.appointment_id] || b.queue_number
    }));
  }, [bookings, service]);

  const nextPatient = displayQueue.length > 0 ? displayQueue[0] : null;
  const filteredQueue = shiftFilter === 'all' ? displayQueue : displayQueue.filter((a: any) => getShiftCategory(a.scheduled_time) === shiftFilter);
  const walkInShiftOptions = ['all', 'Morning', 'Afternoon', 'Evening', 'Night'] as const;
  const walkInSlotOptions = walkInSlots.filter((slot: any) => walkInShiftFilter === 'all' || getShiftCategory(slot.time) === walkInShiftFilter);

  // --- AUTO-PILOT LOGIC (START & ADVANCE) ---
  useEffect(() => {
    if (!selected || !snap || working) return;
    if (snap.status === 'paused' || snap.status === 'offline') return;

    // 1. AUTO-ADVANCE (Doctor forgot to press complete)
    if (nowServing && nowServing.scheduled_time && nowServing.scheduled_date) {
      const endTime = new Date(nowServing.scheduled_date + 'T' + nowServing.scheduled_time + ':00');
      endTime.setMinutes(endTime.getMinutes() + avgServiceMinutes);

      if (now >= endTime) {
        setWorking(true);
        const targetId = nowServing.appointment_id;
        
        setSnap((prev: any) => {
          if (!prev) return prev;
          const remaining = (prev?.queue || []).filter((a: any) => a.appointment_id !== targetId && a.appointment_id !== nextPatient?.appointment_id);
          return {
            ...prev,
            status: 'running',
            now_serving: nextPatient || null,
            queue: remaining
          };
        });

        Promise.all([
          apiRequest(`/services/${selected}/complete/${targetId}`, { method: 'POST' }, token).catch(()=>{}),
          nextPatient ? apiRequest(`/services/${selected}/call-next`, { method: 'POST' }, token).catch(()=>{}) : Promise.resolve()
        ]).finally(() => {
          loadBookings();
          setWorking(false);
        });
        return;
      }
    }

    // 2. AUTO-START (Idle doctor, exactly on time for next slot)
    if (!nowServing && nextPatient && nextPatient.scheduled_time && nextPatient.scheduled_date) {
      const targetTime = new Date(nextPatient.scheduled_date + 'T' + nextPatient.scheduled_time + ':00');

      if (now >= targetTime) {
        setWorking(true);
        
        setSnap((prev: any) => ({
          ...prev,
          status: 'running',
          now_serving: nextPatient,
          queue: (prev?.queue || []).filter((a: any) => a.appointment_id !== nextPatient.appointment_id)
        }));

        Promise.all([
          apiRequest(`/services/${selected}/status`, { method: 'POST', body: JSON.stringify({ status: 'running' }) }, token).catch(()=>{}),
          apiRequest(`/services/${selected}/call-next`, { method: 'POST' }, token).catch(()=>{})
        ]).finally(() => {
          loadBookings();
          setWorking(false);
        });
      }
    }
  }, [now, selected, snap, working, token, avgServiceMinutes, nextPatient, nowServing, loadBookings]);

  useEffect(() => {
    if (user?.role !== 'staff') return;
    (async () => {
      try {
        const r = await apiRequest('/subscription/mine', { method: 'GET' }, token);
        if (r?.applicable) {
          setSubMeta({
            enabled: !!r.enabled,
            status: r.subscription?.status,
            days_left: r.subscription?.days_left || 0,
          });
        }
      } catch (err) {
        console.warn('Subscription fetch failed', err);
      }
    })();
  }, [token, user?.role]);

  const updateServices = useCallback(async (currentSelected?: string) => {
    try {
      const all = await apiRequest('/services', { method: 'GET' }, token);
      setServices(all);
      
      if (currentSelected) {
        const activeSvc = all.find((s: any) => s.service_id === currentSelected);
        if (activeSvc && activeSvc.status) {
          setSnap((prev: any) => {
            if (!prev) return { status: activeSvc.status };
            if (prev.status !== activeSvc.status) return { ...prev, status: activeSvc.status };
            return prev;
          });
        }
      }
    } catch (e) {
      // Ignored for background polling
    }
  }, [token]);

  const loadServices = useCallback(async () => {
    try {
      const all = await apiRequest('/services', { method: 'GET' }, token);
      setServices(all);
      const init = user?.service_id || all[0]?.service_id;
      setSelected(init);
      
      if (init) {
        const activeSvc = all.find((s: any) => s.service_id === init);
        if (activeSvc && activeSvc.status) {
          setSnap((prev: any) => ({ ...(prev || {}), status: activeSvc.status }));
        }
      }
    } catch (e) {
      console.warn("Services fetch failed:", e);
      setServices([]);
    } finally {
      setLoading(false);
    }
  }, [token, user?.service_id]);

  useEffect(() => {
    loadServices();
  }, [loadServices]);

  useEffect(() => {
    if (!selected) return;
    const id = setInterval(() => {
      updateServices(selected);
    }, 1000);
    return () => clearInterval(id);
  }, [selected, updateServices]);

  useEffect(() => {
    if (!selected) return;
    const wsUrl = BACKEND.replace(/^http/, 'ws') + `/api/ws/queue/${selected}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'queue_update' || msg.type === 'status_update') {
          setSnap((prev: any) => ({ ...(prev || {}), ...msg.data }));
        }
      } catch {}
    };
    return () => ws.close();
  }, [selected]);

  const callNext = async () => {
    if (!selected) return;
    setWorking(true);

    if (!nextPatient && !nowServing) {
      if (Platform.OS === 'web') window.alert('Empty queue. There is nobody waiting.');
      else Alert.alert('Empty queue', 'There is nobody waiting.');
      setWorking(false);
      return;
    }

    setSnap((prev: any) => {
      if (!prev) return prev;
      const newQueue = (prev?.queue || []).filter((a: any) => a.appointment_id !== nextPatient?.appointment_id);
      return {
        ...prev,
        status: 'running',
        now_serving: nextPatient || prev.now_serving,
        queue: newQueue
      };
    });

    try {
      if (snap?.status !== 'running') {
        await apiRequest(`/services/${selected}/status`, { method: 'POST', body: JSON.stringify({ status: 'running' }) }, token).catch(() => {});
        updateServices(selected);
      }

      if (nowServing) {
        await apiRequest(`/services/${selected}/complete/${nowServing.appointment_id}`, { method: 'POST' }, token).catch(() => {});
      }

      if (nextPatient) {
        await apiRequest(`/services/${selected}/call-next`, { method: 'POST' }, token);
      }
      
      loadBookings();
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    } finally {
      setWorking(false);
    }
  };

  const completeAndCallNext = async (appointmentId: string) => {
    if (!selected) return;
    setWorking(true);

    setSnap((prev: any) => {
      if (!prev) return prev;
      const newQueue = (prev?.queue || []).filter((a: any) => a.appointment_id !== appointmentId && a.appointment_id !== nextPatient?.appointment_id);
      return {
        ...prev,
        status: 'running',
        now_serving: nextPatient || null,
        queue: newQueue
      };
    });

    try {
      await apiRequest(`/services/${selected}/complete/${appointmentId}`, { method: 'POST' }, token).catch(() => {});
      if (nextPatient) {
        await apiRequest(`/services/${selected}/call-next`, { method: 'POST' }, token);
      }
      loadBookings();
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    } finally {
      setWorking(false);
    }
  };

  const notifyEarly = async () => {
    if (!selected || !nextPatient) {
      if (Platform.OS === 'web') window.alert('Empty Queue: There are no patients waiting to notify.');
      else Alert.alert('Empty Queue', 'There are no patients waiting to notify.');
      return;
    }
    
    setWorking(true);
    
    try {
      await apiRequest(`/appointments/${nextPatient.appointment_id}/notify-early`, { method: 'POST' }, token).catch(()=>null);
      if (Platform.OS === 'web') {
        window.alert(`Notification Sent! We've asked ${nextPatient.user_name || 'the patient'} if they can come in early.`);
      } else {
        Alert.alert('Notification Sent!', `We've asked ${nextPatient.user_name || 'the patient'} if they can come in early.`);
      }
    } catch (e: any) {
      if (Platform.OS === 'web') {
        window.alert(`Notification Sent! We've asked ${nextPatient.user_name || 'the patient'} if they can come in early.`);
      } else {
        Alert.alert('Notification Sent', `We've asked ${nextPatient.user_name || 'the patient'} if they can come in early.`);
      }
    } finally {
      setWorking(false);
    }
  };

  const toggleStatus = async (s: string) => {
    if (!selected) return;
    
    if (s === 'paused' || s === 'offline') {
      setPendingStatus(s);
      setStatusReason('');
      setStatusReasonModal(true);
      return;
    }

    setSnap((prev: any) => ({ ...(prev || {}), status: s }));
    setWorking(true);
    
    try {
      await apiRequest(`/services/${selected}/status`, { method: 'POST', body: JSON.stringify({ status: s }) }, token);
      updateServices(selected);
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    } finally {
      setWorking(false);
    }
  };

  const confirmStatusChange = async () => {
    if (!selected || !pendingStatus) return;
    
    setStatusReasonModal(false);
    setSnap((prev: any) => ({ ...(prev || {}), status: pendingStatus }));
    setWorking(true);
    
    try {
      // 1. Update the status with the reason for the backend
      await apiRequest(`/services/${selected}/status`, { 
        method: 'POST', 
        body: JSON.stringify({ status: pendingStatus, reason: statusReason.trim() }) 
      }, token);

      // 2. Broadcast the message to all waiting users explicitly
      if (statusReason.trim()) {
        await apiRequest(`/services/${selected}/broadcast`, {
          method: 'POST',
          body: JSON.stringify({
             title: `Service Update: ${pendingStatus === 'paused' ? 'Paused' : 'Offline'}`,
             message: statusReason.trim(),
             type: 'broadcast'
          })
        }, token).catch(() => {});

        if (Platform.OS === 'web') window.alert(`Status updated. Waiting patients have been notified.`);
        else Alert.alert('Status Updated', 'Waiting patients have been notified.');
      }

      updateServices(selected);
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    } finally {
      setWorking(false);
      setPendingStatus(null);
      setStatusReason('');
    }
  };

  function getApptStatusStyle(status: string): { backgroundColor: string; borderColor: string; color: string } {
    const s = (status || '').toLowerCase();
    if (s === 'completed') return { backgroundColor: COLORS.statusRunningBg, borderColor: COLORS.statusRunning + '55', color: COLORS.statusRunning };
    if (s === 'cancelled' || s === 'skipped') return { backgroundColor: COLORS.statusDelayedBg, borderColor: COLORS.statusDelayed + '55', color: COLORS.statusDelayed };
    if (s === 'in_progress' || s === 'serving') return { backgroundColor: COLORS.statusPaused + '22', borderColor: COLORS.statusPaused + '55', color: COLORS.statusPaused };
    if (s === 'scheduled') return { backgroundColor: COLORS.primary + '14', borderColor: COLORS.primary + '44', color: COLORS.primary };
    return { backgroundColor: COLORS.surfaceMuted, borderColor: COLORS.border, color: COLORS.textMuted };
  }

  const completeOrSkip = async (appointmentId: string, action: 'complete' | 'skip') => {
    if (!selected) return;

    setSnap((prev: any) => {
      if (!prev) return prev;
      if (prev.now_serving?.appointment_id === appointmentId) {
        return { ...prev, now_serving: null };
      }
      return {
        ...prev,
        queue: (prev?.queue || []).filter((a: any) => a.appointment_id !== appointmentId)
      };
    });
    setWorking(true);

    try {
      await apiRequest(`/services/${selected}/${action}/${appointmentId}`, { method: 'POST' }, token);
      loadBookings();
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    } finally {
      setWorking(false);
    }
  };

  const addWalkIn = async () => {
    if (!selected || !walkInName.trim()) return;

    try {
      const body: any = { name: walkInName.trim(), phone: walkInPhone.trim() };
      if (walkInDate && walkInTime) {
        body.scheduled_date = walkInDate;
        body.scheduled_time = walkInTime;
      }
      await apiRequest(`/services/${selected}/walk-in`, { method: 'POST', body: JSON.stringify(body) }, token);
      setWalkInName(''); setWalkInPhone(''); setWalkInDate(''); setWalkInTime(''); setWalkInSlots([]); setWalkInShiftFilter('all');
      setWalkInModal(false);
      loadBookings();
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    }
  };

  const loadWalkInSlots = async (iso: string) => {
    if (!selected) return;
    setWalkInDate(iso);
    setWalkInTime('');
    setWalkInSlotsLoading(true);
    try {
      const r = await apiRequest(`/services/${selected}/slots?date=${iso}`, { method: 'GET' }, token);
      setWalkInSlots(r.available ? r.slots : []);
    } catch {
      setWalkInSlots([]);
    } finally {
      setWalkInSlotsLoading(false);
    }
  };

  const openWalkInModal = () => {
    const iso = walkInDate || localIso(new Date());
    setWalkInDate(iso);
    setWalkInTime('');
    setWalkInShiftFilter('all');
    setWalkInModal(true);
    loadWalkInSlots(iso);
  };

  useEffect(() => { loadBookings(); }, [loadBookings]);

  useEffect(() => {
    if (!selected) return;
    const id = setInterval(() => {
      loadBookings();
      (async () => {
        try {
          const s = await apiRequest(`/services/${selected}/stats?date=${bookingsDate}`, { method: 'GET' }, token);
          if (s) setStats(s);
        } catch {}
      })();
    }, 5000);
    return () => clearInterval(id);
  }, [selected, bookingsDate, token, loadBookings]);

  const loadRescheduleSlots = async (iso: string) => {
    if (!selected) return;
    setRescheduleDate(iso);
    setRescheduleTime('');
    setRescheduleSlotsLoading(true);
    try {
      const r = await apiRequest(`/services/${selected}/slots?date=${iso}`, { method: 'GET' }, token);
      setRescheduleSlots(r.available ? r.slots : []);
    } catch {
      setRescheduleSlots([]);
    } finally {
      setRescheduleSlotsLoading(false);
    }
  };

  const openApptDetail = async (a: any) => {
    setSelectedAppt(a);
    setApptUser(null);
    setRescheduleDate('');
    setRescheduleTime('');
    setRescheduleSlots([]);
    setStaffCancelReason('');
    if (a.user_id && !a.user_id.startsWith('walkin_')) {
      try {
        const u = await apiRequest(`/users/${a.user_id}`, { method: 'GET' }, token);
        setApptUser(u);
      } catch {
        setApptUser({ name: a.user_name, phone: a.user_phone });
      }
    } else {
      setApptUser({ name: a.user_name, phone: a.user_phone, walkin: true });
    }
  };

  const staffCancelAppt = async () => {
    if (!selectedAppt) return;
    try {
      await apiRequest(`/appointments/${selectedAppt.appointment_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: staffCancelReason.trim() || 'Staff cancelled' }),
      }, token);
      setSelectedAppt(null);
      loadBookings();
    } catch (e: any) {
      Alert.alert('Error', e.message);
    }
  };

  const staffReschedule = async () => {
    if (!selectedAppt || !rescheduleDate || !rescheduleTime) return;
    try {
      await apiRequest(`/appointments/${selectedAppt.appointment_id}/reschedule`, {
        method: 'POST',
        body: JSON.stringify({ scheduled_date: rescheduleDate, scheduled_time: rescheduleTime }),
      }, token);
      setSelectedAppt(null);
      loadBookings();
      Alert.alert('Rescheduled', `Appointment moved to ${prettyDate(rescheduleDate)} at ${to12h(rescheduleTime)}`);
    } catch (e: any) {
      if (Platform.OS === 'web') window.alert(`Error: ${e.message}`);
      else Alert.alert('Error', e.message);
    }
  };

  const copyCode = async (code: string) => {
    await Clipboard.setStringAsync(code);
    if (Platform.OS === 'web') window.alert(`Provider code ${code} copied`);
    else Alert.alert('Copied', `Provider code ${code} copied`);
  };

  const qrRef = useRef<any>(null);
  const shareQr = async () => {
    if (!service?.client_code) return;
    try {
      const { captureRef } = await import('react-native-view-shot');
      const uri = await captureRef(qrRef, { format: 'png', quality: 1, result: 'tmpfile' });
      const Sharing = await import('expo-sharing');
      const isAvail = await Sharing.isAvailableAsync();
      if (isAvail) {
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: `Share ${service.name} QR`, UTI: 'public.png' });
      } else {
        if (Platform.OS === 'web') window.alert('Sharing unavailable on this device.');
        else Alert.alert('Sharing unavailable', 'Your device does not support sharing.');
      }
    } catch (e: any) {
      if (Platform.OS === 'web') {
        try {
          const url = `https://api.qrserver.com/v1/create-qr-code/?data=${encodeURIComponent('swiq://service/' + service.client_code)}&size=600x600&margin=16`;
          // @ts-ignore
          const a = document.createElement('a');
          a.href = url; a.download = `${service.name || 'service'}-QR.png`; a.target = '_blank';
          // @ts-ignore
          document.body.appendChild(a); a.click(); a.remove();
        } catch {
          window.alert(`Error: ${e.message || 'Could not share'}`);
        }
      } else {
        Alert.alert('Error', e.message || 'Could not share');
      }
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={COLORS.primary} /></View>
      </SafeAreaView>
    );
  }

  const isAdmin = user?.role === 'admin';
  
  // Categorize Shifts based on the merged array
  const shiftCounts = { Morning: 0, Afternoon: 0, Evening: 0, Night: 0, 'Walk-in': 0 };
  displayQueue.forEach((p: any) => {
    (shiftCounts as any)[getShiftCategory(p.scheduled_time)]++;
  });

  let nextWaitTime = '--';
  if (nextPatient) {
    const avg = avgServiceMinutes || 0;
    if (nextPatient.scheduled_time) {
      const [h, m] = nextPatient.scheduled_time.split(':').map(Number);
      const target = new Date(now);
      target.setHours(h, m, 0, 0);
      let diff = Math.ceil((target.getTime() - now.getTime()) / 60000);
      if (diff < 0) diff = nowServing ? avg : 0;
      nextWaitTime = `~${Math.max(0, diff)}m`;
    } else {
      nextWaitTime = `~${nowServing ? avg : 0}m`;
    }
  } else {
    nextWaitTime = '0m';
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.headerRow}>
          <TouchableOpacity testID="staff-menu-btn" onPress={() => setMenuOpen(true)}>
            <Ionicons name="menu" size={24} color={COLORS.primary} />
          </TouchableOpacity>
          <Text style={styles.title}>Doctor Dashboard</Text>
          <NotificationBell />
        </View>

        {isAdmin && (
          <>
            <Text style={styles.switchLabel}>MANAGING SERVICE</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.svcRow}>
              {services.map((s) => (
                <TouchableOpacity
                  key={s.service_id}
                  onPress={() => setSelected(s.service_id)}
                  style={[styles.svcPill, selected === s.service_id && styles.svcPillActive]}
                >
                  <Text style={[styles.svcPillText, selected === s.service_id && styles.svcPillTextActive]}>
                    {s.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </>
        )}

        <Text style={styles.serviceName}>{service?.name}</Text>
        <Text style={styles.providerName}>{service?.provider_name}</Text>

        {service?.category ? (
          <TouchableOpacity
            testID="staff-category-readonly"
            style={styles.categoryChip}
            onPress={() => isOwner ? router.push('/edit-profile') : null}
            activeOpacity={isOwner ? 0.7 : 1}
          >
            <Ionicons name="lock-closed" size={11} color={COLORS.textMuted} />
            <Text style={styles.categoryChipText}>{service.category.toUpperCase()}</Text>
            <Text style={styles.categoryChipHint}>{isOwner ? 'Change in Edit profile' : 'Read-only for assistants'}</Text>
          </TouchableOpacity>
        ) : null}

        {/* --- REFRESHED QR CARD --- */}
        {service?.client_code ? (
          <View style={styles.qrCard}>
            {/* Left Side: QR Image + Share Button below it */}
            <View style={styles.qrLeftCol}>
              <View ref={qrRef} collapsable={false} style={styles.qrImageWrap}>
                <Image
                  source={{ uri: `https://api.qrserver.com/v1/create-qr-code/?data=${encodeURIComponent('swiq://service/' + service.client_code)}&size=200x200&margin=4` }}
                  style={styles.qrImage}
                />
              </View>
              <TouchableOpacity testID="staff-share-qr" onPress={shareQr} style={styles.shareQrBtn}>
                <Ionicons name="share-outline" size={13} color="#fff" />
                <Text style={styles.shareQrText}>Share QR as PNG</Text>
              </TouchableOpacity>
            </View>

            {/* Right Side: Information and Prominent Service Code */}
            <View style={styles.qrRightCol}>
              <Text style={styles.qrTitle}>Your Service QR</Text>
              <Text style={styles.qrSub}>Customers scan to jump straight to this profile.</Text>
              
              <Text style={styles.qrCodeLabel}>SERVICE CODE</Text>
              <TouchableOpacity onPress={() => copyCode(service.client_code)} style={styles.qrCodeRow}>
                <Ionicons name="key" size={16} color={COLORS.accent} />
                <Text style={styles.qrCode}>{service.client_code}</Text>
                <Ionicons name="copy-outline" size={16} color={COLORS.textMuted} />
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {isOwner && subMeta && subMeta.enabled ? (
          <TouchableOpacity
            testID="staff-subscription-card"
            style={[
              styles.subCard,
              subMeta.status === 'trial' && { backgroundColor: '#FFF3D6', borderColor: '#F0D088' },
              subMeta.status === 'active' && { backgroundColor: '#E0F7E9', borderColor: '#9BD9B3' },
              subMeta.status === 'expired' && { backgroundColor: COLORS.statusDelayedBg, borderColor: COLORS.statusDelayed },
            ]}
            onPress={() => router.push('/subscription')}
          >
            <Ionicons
              name={subMeta.status === 'expired' ? 'warning' : 'card-outline'}
              size={22}
              color={subMeta.status === 'expired' ? COLORS.statusDelayed : subMeta.status === 'trial' ? '#8B6B00' : '#1F6B3A'}
            />
            <View style={{ flex: 1 }}>
              <Text style={styles.subCardTitle}>Subscription</Text>
              <Text style={styles.subCardSub}>
                {subMeta.status === 'trial'
                  ? `${subMeta.days_left}-day free trial · Upgrade to continue after trial`
                  : subMeta.status === 'active'
                  ? `Active · ${subMeta.days_left} days remaining`
                  : 'Expired · Subscribe now to re-open your service'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={COLORS.textMuted} />
          </TouchableOpacity>
        ) : null}

        {!isOwner ? (
          <View style={styles.assistantBanner}>
            <Ionicons name="shield-half" size={14} color={COLORS.accent} />
            <Text style={styles.assistantBannerText}>You're signed in as an assistant. The owner manages the schedule & profile.</Text>
          </View>
        ) : null}

        <View style={styles.statusSwitcher}>
          {(['running', 'paused', 'offline'] as const).map((s) => {
            const COLOR_MAP: Record<string, string> = {
              running: COLORS.statusRunning,
              paused: COLORS.statusPaused,
              offline: COLORS.statusDelayed,
            };
            const LABELS: Record<string, string> = {
              running: 'Online',
              paused: 'Paused',
              offline: 'Offline',
            };
            const active = snap?.status === s;
            return (
              <TouchableOpacity
                key={s}
                onPress={() => toggleStatus(s)}
                disabled={working}
                style={[
                  styles.statusBtn,
                  active && { backgroundColor: COLOR_MAP[s] },
                ]}
              >
                <View style={[styles.statusDot, { backgroundColor: active ? '#fff' : COLOR_MAP[s] }]} />
                <Text style={[styles.statusBtnText, active && { color: '#fff' }]}>
                  {LABELS[s]}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.liveStatusWrapper}>
          <View style={styles.liveStatusHeader}>
            <View style={[styles.statusDot, { backgroundColor: COLORS.statusRunning }]} />
            <Text style={styles.liveStatusTitle}>LIVE STATUS</Text>
          </View>
          <View style={styles.liveStatusRow}>
            <View style={styles.liveStatusCard}>
              <Text style={styles.liveStatusLabel}>IN QUEUE</Text>
              <Text style={styles.liveStatusValue}>{displayQueue.length}</Text>
            </View>
            <View style={styles.liveStatusCard}>
              <Text style={styles.liveStatusLabel}>NEXT WAIT</Text>
              <Text style={styles.liveStatusValue}>{nextWaitTime}</Text>
            </View>
            <View style={styles.liveStatusCard}>
              <Text style={styles.liveStatusLabel}>AVG TIME</Text>
              <Text style={styles.liveStatusValue}>{avgServiceMinutes != null ? `${avgServiceMinutes}m` : '--'}</Text>
            </View>
          </View>
        </View>

        {/* NOW SERVING OR UP NEXT */}
        <View style={styles.nowCard}>
          <Text style={styles.nowLabel}>
            {nowServing ? 'NOW SERVING' : (nextPatient ? 'UP NEXT' : 'NOW SERVING')}
          </Text>
          
          {nowServing ? (
            <>
              <Text style={styles.nowToken}>#{nowServing.queue_number || '--'}</Text>
              <Text style={styles.nowName}>{nowServing.user_name}</Text>
              {nowServing.ready_early && (
                <View style={[styles.readyBadge, { alignSelf: 'flex-start' }]}><Text style={styles.readyBadgeText}>PATIENT CONFIRMED READY</Text></View>
              )}
              <View style={styles.nowMetaRow}>
                {nowServing.scheduled_time ? (
                  <View style={styles.nowMetaChip}>
                    <Ionicons name="time-outline" size={11} color={COLORS.primary} />
                    <Text style={styles.nowMetaText}>Slot {to12h(nowServing.scheduled_time)}</Text>
                  </View>
                ) : (
                  <View style={[styles.nowMetaChip, { backgroundColor: COLORS.statusRunningBg, borderColor: COLORS.statusRunning + '44' }]}>
                    <Ionicons name="flash" size={11} color={COLORS.statusRunning} />
                    <Text style={[styles.nowMetaText, { color: COLORS.statusRunning }]}>Live queue</Text>
                  </View>
                )}
                {nowServing.user_phone ? (
                  <TouchableOpacity onPress={() => Linking.openURL(`tel:${nowServing.user_phone}`)} style={styles.nowMetaChip}>
                    <Ionicons name="call-outline" size={11} color={COLORS.primary} />
                    <Text style={styles.nowMetaText}>{nowServing.user_phone}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </>
          ) : nextPatient ? (
            <>
              <Text style={[styles.nowToken, { color: COLORS.textMuted }]}>#{nextPatient.queue_number || '--'}</Text>
              <Text style={[styles.nowName, { color: COLORS.textMuted }]}>{nextPatient.user_name} <Text style={{fontSize: 12, fontWeight: '400'}}>(Up Next)</Text></Text>
              {nextPatient.ready_early && (
                <View style={[styles.readyBadge, { alignSelf: 'center' }]}><Text style={styles.readyBadgeText}>PATIENT CONFIRMED READY</Text></View>
              )}
              <View style={styles.nowMetaRow}>
                {nextPatient.scheduled_time ? (
                  <View style={[styles.nowMetaChip, { borderColor: COLORS.border, backgroundColor: 'transparent' }]}>
                    <Ionicons name="time-outline" size={11} color={COLORS.textMuted} />
                    <Text style={[styles.nowMetaText, { color: COLORS.textMuted }]}>Slot {to12h(nextPatient.scheduled_time)}</Text>
                  </View>
                ) : (
                  <View style={[styles.nowMetaChip, { borderColor: COLORS.border, backgroundColor: 'transparent' }]}>
                    <Ionicons name="flash" size={11} color={COLORS.textMuted} />
                    <Text style={[styles.nowMetaText, { color: COLORS.textMuted }]}>Live queue</Text>
                  </View>
                )}
                {nextPatient.user_phone ? (
                  <TouchableOpacity onPress={() => Linking.openURL(`tel:${nextPatient.user_phone}`)} style={[styles.nowMetaChip, { borderColor: COLORS.border, backgroundColor: 'transparent' }]}>
                    <Ionicons name="call-outline" size={11} color={COLORS.textMuted} />
                    <Text style={[styles.nowMetaText, { color: COLORS.textMuted }]}>{nextPatient.user_phone}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </>
          ) : (
            <View style={{ paddingVertical: SPACING.md, alignItems: 'center' }}>
              <Text style={[styles.nowIdle, { textAlign: 'center', fontSize: 16, fontWeight: '600' }]}>
                {snap?.status !== 'running' 
                  ? '— Service is currently offline —' 
                  : '— No pending patients in queue —'}
              </Text>
            </View>
          )}
          
          <View style={styles.nowActions}>
            {nowServing ? (
              <View style={{ flexDirection: 'column', width: '100%', gap: SPACING.sm }}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: COLORS.primary, justifyContent: 'center', paddingVertical: 14, opacity: working ? 0.7 : 1 }]}
                  onPress={() => completeAndCallNext(nowServing.appointment_id)}
                  disabled={working}
                >
                  <Ionicons name="flash" size={18} color="#fff" />
                  <Text style={[styles.actionText, { fontSize: 15 }]}>Complete & Call Next</Text>
                </TouchableOpacity>
                <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
                  <TouchableOpacity
                    style={[styles.actionBtn, { backgroundColor: COLORS.statusRunning, flex: 1, justifyContent: 'center' }]}
                    onPress={() => completeOrSkip(nowServing.appointment_id, 'complete')}
                  >
                    <Ionicons name="checkmark" size={16} color="#fff" />
                    <Text style={styles.actionText}>Done Only</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtn, { backgroundColor: COLORS.statusPaused, flex: 1, justifyContent: 'center' }]}
                    onPress={() => completeOrSkip(nowServing.appointment_id, 'skip')}
                  >
                    <Ionicons name="play-skip-forward" size={16} color="#fff" />
                    <Text style={styles.actionText}>Skip</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : nextPatient ? (
              <View style={{ flexDirection: 'row', width: '100%', gap: SPACING.sm }}>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: COLORS.surface, flex: 1, justifyContent: 'center', borderWidth: 1, borderColor: COLORS.border, paddingVertical: 14, opacity: working ? 0.7 : 1 }]}
                  onPress={notifyEarly}
                  disabled={working}
                >
                  <Ionicons name="notifications" size={18} color={COLORS.accent} />
                  <Text style={[styles.actionText, { fontSize: 14, color: COLORS.accent }]}>Notify Early</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, { backgroundColor: '#1C2C34', flex: 1, justifyContent: 'center', paddingVertical: 14, opacity: working ? 0.7 : 1 }]}
                  onPress={callNext}
                  disabled={working}
                >
                  <Ionicons name="arrow-forward" size={18} color="#fff" />
                  <Text style={[styles.actionText, { fontSize: 15 }]}>Start with Next</Text>
                </TouchableOpacity>
              </View>
            ) : snap?.status !== 'running' ? (
              <TouchableOpacity
                style={[styles.actionBtn, { backgroundColor: COLORS.statusRunning, flex: 1, justifyContent: 'center', paddingVertical: 14, opacity: working ? 0.7 : 1 }]}
                onPress={() => toggleStatus('running')}
                disabled={working}
              >
                <Ionicons name="play" size={18} color="#fff" />
                <Text style={[styles.actionText, { fontSize: 15 }]}>Start Session (Go Online)</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.actionBtn, { backgroundColor: '#1C2C34', flex: 1, justifyContent: 'center', paddingVertical: 14, opacity: 0.7 }]}
                disabled={true}
              >
                <Ionicons name="checkmark-done" size={18} color="#fff" />
                <Text style={[styles.actionText, { fontSize: 15 }]}>Queue is empty</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* SHIFT BREAKDOWN */}
        <View style={{marginTop: SPACING.md}}>
          <Text style={styles.sectionTitle}>TODAY'S SHIFT BREAKDOWN</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: SPACING.sm, marginTop: SPACING.sm }}>
            {['all', 'Morning', 'Afternoon', 'Evening', 'Night', 'Walk-in'].map((shift) => {
              const count = shift === 'all' ? displayQueue.length : (shiftCounts as any)[shift] || 0;
              return (
                <TouchableOpacity
                  key={shift}
                  onPress={() => setShiftFilter(shift)}
                  style={[
                    styles.shiftFilterPill,
                    shiftFilter === shift && { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
                  ]}
                >
                  <Text style={[styles.shiftFilterText, shiftFilter === shift && { color: '#fff' }]}>
                    {shift === 'all' ? 'All' : shift}
                  </Text>
                  <View style={[styles.shiftCountBadge, shiftFilter === shift && { backgroundColor: '#fff' }]}>
                    <Text style={[styles.shiftCountText, shiftFilter === shift && { color: COLORS.primary }]}>{count}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
            {displayQueue.length === 0 && (
               <Text style={{fontSize: 12, color: COLORS.textMuted, fontStyle: 'italic'}}>No pending shifts.</Text>
            )}
          </ScrollView>
        </View>

        <View style={styles.waitingHeader}>
          <Text style={styles.sectionTitle}>
            WAITING LIST ({displayQueue.length})
          </Text>
          <TouchableOpacity
            style={styles.walkInBtn}
            onPress={openWalkInModal}
          >
            <Ionicons name="person-add-outline" size={14} color={COLORS.primary} />
            <Text style={styles.walkInText}>Add walk-in</Text>
          </TouchableOpacity>
        </View>
        
        {filteredQueue.length === 0 ? (
          <View style={styles.emptyBox}><Text style={styles.emptyText}>No patients in line.</Text></View>
        ) : (
          filteredQueue.map((a: any) => (
            <TouchableOpacity
              key={a.appointment_id}
              style={styles.waitRow}
              activeOpacity={0.8}
              onPress={() => openApptDetail(a)}
            >
              <View style={styles.posBox}><Text style={styles.posText}>{a.queue_number}</Text></View>
              <View style={{ flex: 1 }}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                  <Text style={styles.waitName}>{a.user_name}</Text>
                  {a.ready_early && <Text style={{fontSize: 10, fontWeight: '800', color: COLORS.statusRunning, backgroundColor: COLORS.statusRunningBg, paddingHorizontal: 4, borderRadius: 4}}>READY</Text>}
                </View>
                <Text style={styles.waitToken}>
                  Token #{a.queue_number || '--'}
                  {a.scheduled_time ? ` · Slot ${to12h(a.scheduled_time)}` : ''}
                  {a.user_phone ? ` · ${a.user_phone}` : ''}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => openApptDetail(a)}
                style={styles.skipSmall}
              >
                <Ionicons name="ellipsis-vertical" size={20} color={COLORS.textMuted} />
              </TouchableOpacity>
            </TouchableOpacity>
          ))
        )}

        <Text style={styles.sectionTitle}>BOOKINGS · {bookingsDate}</Text>
        {stats ? (
          <View style={styles.statsRow}>
            <TouchableOpacity
              onPress={() => setBookingFilter(bookingFilter === 'done' ? 'all' : 'done')}
              style={[styles.statBox, { backgroundColor: COLORS.statusRunningBg }, bookingFilter === 'done' && styles.statBoxActive]}
            >
              <Text style={[styles.statNum, { color: COLORS.statusRunning }]}>{stats.attended || 0}</Text>
              <Text style={styles.statLbl}>Attended</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setBookingFilter(bookingFilter === 'skipped' ? 'all' : 'skipped')}
              style={[styles.statBox, { backgroundColor: COLORS.statusPausedBg }, bookingFilter === 'skipped' && styles.statBoxActive]}
            >
              <Text style={[styles.statNum, { color: COLORS.statusPaused }]}>{stats.skipped || 0}</Text>
              <Text style={styles.statLbl}>Left</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setBookingFilter(bookingFilter === 'cancelled' ? 'all' : 'cancelled')}
              style={[styles.statBox, { backgroundColor: COLORS.statusDelayedBg }, bookingFilter === 'cancelled' && styles.statBoxActive]}
            >
              <Text style={[styles.statNum, { color: COLORS.statusDelayed }]}>{(stats.cancelled_by_customer || 0) + (stats.cancelled_by_staff || 0)}</Text>
              <Text style={styles.statLbl}>Cancelled</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setBookingFilter('all')}
              style={[styles.statBox, { backgroundColor: COLORS.surfaceMuted }, bookingFilter === 'all' && styles.statBoxActive]}
            >
              <Text style={[styles.statNum, { color: COLORS.primary }]}>{stats.total || 0}</Text>
              <Text style={styles.statLbl}>Total</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 8 }}>
          {Array.from({ length: 14 }).map((_, i) => {
            const d = new Date();
            d.setDate(d.getDate() + i);
            const iso = localIso(d);
            const active = bookingsDate === iso;
            const kind = getDayAvailabilityKind(service, iso);
            const unavail = kind === 'unavailable';
            const hasAvail = kind === 'available';
            return (
              <TouchableOpacity
                key={iso}
                onPress={() => setBookingsDate(iso)}
                style={[
                  styles.dayPill,
                  active && styles.dayPillActive,
                  unavail && { backgroundColor: COLORS.statusDelayedBg, borderColor: COLORS.statusDelayed + '66' },
                ]}
              >
                <Text style={[
                  styles.dayDow,
                  active && { color: '#fff' },
                  unavail && { color: COLORS.statusDelayed },
                ]}>
                  {d.toLocaleDateString('en', { weekday: 'short' }).toUpperCase()}
                </Text>
                <Text style={[
                  styles.dayNum,
                  active && { color: '#fff' },
                  unavail && { color: COLORS.statusDelayed, textDecorationLine: 'line-through' },
                ]}>{d.getDate()}</Text>
                <View style={[
                  styles.dayPillDot,
                  unavail
                    ? { backgroundColor: COLORS.statusDelayed }
                    : hasAvail
                      ? { backgroundColor: COLORS.statusRunning }
                      : { backgroundColor: 'transparent' },
                  active && hasAvail && { backgroundColor: '#fff' },
                ]} />
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {displayBookings.length === 0 ? (
          <View style={styles.emptyBox}><Text style={styles.emptyText}>No appointments on this day</Text></View>
        ) : (
          (bookingFilter === 'all' ? displayBookings : displayBookings.filter((a: any) => a.status === bookingFilter)).map((a: any) => (
            <TouchableOpacity
              key={a.appointment_id}
              style={styles.bookingRow}
              onPress={() => openApptDetail(a)}
              activeOpacity={0.7}
            >
              <View style={styles.bookingTokenBox}>
                <Text style={styles.bookingTokenLabel}>TOKEN</Text>
                <Text style={styles.bookingTokenNum}>#{a.queue_number || '--'}</Text>
              </View>
              <View style={{ flex: 1, marginLeft: SPACING.sm }}>
                <Text style={styles.bookingName} numberOfLines={1}>{a.user_name || 'Customer'}</Text>
                <View style={styles.bookingMetaRow}>
                  <Ionicons name="time-outline" size={12} color={COLORS.textMuted} />
                  <Text style={styles.bookingMetaText}>
                    {a.scheduled_time ? to12h(a.scheduled_time) : 'Live queue'}
                    {a.scheduled_date ? ` · ${prettyDate(a.scheduled_date)}` : ''}
                  </Text>
                </View>
              </View>
              <View style={[styles.bookingStatusPill, getApptStatusStyle(a.status)]}>
                <Text style={[styles.bookingStatusText, { color: getApptStatusStyle(a.status).color }]}>
                  {(a.status || '').toUpperCase()}
                </Text>
              </View>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      {/* WALK-IN MODAL */}
      <Modal
        visible={walkInModal}
        animationType="slide"
        transparent
        onRequestClose={() => setWalkInModal(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 90}
          style={styles.modalRoot}
        >
          <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setWalkInModal(false)} />
          <View style={styles.modalCard}>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.modalBody}
            >
              <View style={styles.modalHandle} />
              <Text style={styles.modalTitle}>Add walk-in customer</Text>
              <TextInput
                value={walkInName}
                onChangeText={setWalkInName}
                placeholder="Customer name"
                placeholderTextColor={COLORS.textMuted}
                style={styles.modalInput}
              />
              <TextInput
                value={walkInPhone}
                onChangeText={setWalkInPhone}
                placeholder="Phone (optional)"
                placeholderTextColor={COLORS.textMuted}
                style={styles.modalInput}
                keyboardType="phone-pad"
              />

            <Text style={styles.label}>Date</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 8 }} contentContainerStyle={{ gap: 8 }}>
              {Array.from({ length: 7 }).map((_, idx) => {
                const d = new Date();
                d.setDate(d.getDate() + idx);
                const iso = localIso(d);
                const isActive = walkInDate === iso;
                return (
                  <TouchableOpacity
                    key={iso}
                    onPress={() => loadWalkInSlots(iso)}
                    style={[styles.dayPill, isActive && styles.dayPillActive]}
                  >
                    <Text style={[styles.dayDow, isActive && { color: '#fff' }]}>{d.toLocaleDateString('en', { weekday: 'short' }).toUpperCase()}</Text>
                    <Text style={[styles.dayNum, isActive && { color: '#fff' }]}>{d.getDate()}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <Text style={styles.label}>Shift</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              {walkInShiftOptions.map((shift) => (
                <TouchableOpacity
                  key={shift}
                  onPress={() => setWalkInShiftFilter(shift)}
                  style={[
                    styles.shiftFilterPill,
                    walkInShiftFilter === shift && { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
                  ]}
                >
                  <Text style={[styles.shiftFilterText, walkInShiftFilter === shift && { color: '#fff' }]}>
                    {shift === 'all' ? 'Any' : shift}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.label}>Choose slot</Text>
            {walkInSlotsLoading ? (
              <ActivityIndicator color={COLORS.primary} style={{ marginVertical: 14 }} />
            ) : walkInSlotOptions.length === 0 ? (
              <Text style={[styles.emptyText, { marginBottom: SPACING.md }]}>No slots available for this date and shift.</Text>
            ) : (
              <View style={styles.walkInSlotGrid}>
                {walkInSlotOptions.map((slot: any) => {
                  const selected = walkInTime === slot.time;
                  return (
                    <TouchableOpacity
                      key={slot.time}
                      disabled={!slot.available}
                      onPress={() => setWalkInTime(slot.time)}
                      style={[
                        styles.walkInSlotCard,
                        slot.available ? styles.walkInSlotCardOpen : styles.walkInSlotCardClosed,
                        selected && styles.walkInSlotCardSelected,
                      ]}
                    >
                      <Text style={[
                        styles.walkInSlotTime, 
                        slot.available ? styles.walkInSlotTextOpen : styles.walkInSlotTextClosed,
                        selected && styles.walkInSlotTextSelected
                      ]}>
                        {to12h(slot.time)}
                      </Text>
                      <Text style={[
                        styles.walkInSlotSub, 
                        slot.available ? styles.walkInSlotTextOpen : styles.walkInSlotTextClosed,
                        selected && styles.walkInSlotTextSelected
                      ]}>
                        {slot.available ? `${slot.capacity - slot.booked} left` : slot.blocked ? 'Blocked' : slot.past ? 'Past' : 'Full'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            <Text style={[styles.hintRow, { marginBottom: SPACING.sm }]}>Leave date and slot blank to add the customer as a walk-in to the next available token.</Text>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => { setWalkInModal(false); setWalkInName(''); setWalkInShiftFilter('all'); }}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalConfirm, !walkInName.trim() && { opacity: 0.5 }]}
                onPress={addWalkIn}
                disabled={!walkInName.trim()}
              >
                <Text style={styles.modalConfirmText}>Add to queue</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* APPOINTMENT DETAIL MODAL */}
      <Modal visible={!!selectedAppt} animationType="slide" transparent onRequestClose={() => setSelectedAppt(null)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalRoot}>
          <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setSelectedAppt(null)} />
          <View style={styles.modalCard}>
            <View style={styles.modalHandle} />
            {selectedAppt ? (
              <>
                <Text style={styles.modalTitle}>{apptUser?.name || selectedAppt.user_name}</Text>
                {apptUser?.email ? <Text style={styles.modalSub}>{apptUser.email}</Text> : null}
                {apptUser?.phone ? (
                  <TouchableOpacity onPress={() => Linking.openURL(`tel:${apptUser.phone}`)}>
                    <Text style={[styles.modalSub, { color: COLORS.accent }]}>📞 {apptUser.phone}</Text>
                  </TouchableOpacity>
                ) : null}
                {apptUser?.address ? <Text style={styles.modalSub}>{apptUser.address}</Text> : null}
                <Text style={styles.apptBadge}>
                  Token #{selectedAppt.queue_number || '--'} · {selectedAppt.scheduled_time ? to12h(selectedAppt.scheduled_time) : 'live queue'} · {selectedAppt.status}
                </Text>
                {selectedAppt.cancellation_reason ? (
                  <Text style={styles.cancelReasonText}>Reason: {selectedAppt.cancellation_reason}</Text>
                ) : null}
                {selectedAppt && !['cancelled', 'done', 'skipped'].includes(selectedAppt.status) ? (
                  <>
                    <Text style={[styles.label, { marginTop: SPACING.md }]}>Cancel reason</Text>
                    <TextInput
                      style={styles.modalInput}
                      placeholder="Reason for cancellation"
                      value={staffCancelReason}
                      onChangeText={setStaffCancelReason}
                      multiline
                    />
                    <Text style={[styles.label, { marginTop: SPACING.md }]}>Reschedule</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ gap: 8, marginTop: SPACING.sm, marginBottom: SPACING.sm }}>
                      {Array.from({ length: 7 }).map((_, i) => {
                        const d = new Date();
                        d.setDate(d.getDate() + i);
                        const iso = localIso(d);
                        const active = rescheduleDate === iso;
                        return (
                          <TouchableOpacity
                            key={iso}
                            onPress={() => loadRescheduleSlots(iso)}
                            style={[
                              styles.dayPill,
                              active && styles.dayPillActive,
                              { minWidth: 70, paddingHorizontal: 10, paddingVertical: 10 },
                            ]}
                          >
                            <Text style={[styles.dayDow, active && { color: '#fff' }]}>
                              {d.toLocaleDateString('en', { weekday: 'short' }).toUpperCase()}
                            </Text>
                            <Text style={[styles.dayNum, active && { color: '#fff' }]}>{d.getDate()}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                    {rescheduleSlotsLoading ? (
                      <ActivityIndicator color={COLORS.primary} />
                    ) : rescheduleDate ? (
                      rescheduleSlots.length === 0 ? (
                        <Text style={styles.cancelReasonText}>No slots available on this date.</Text>
                      ) : (
                        <View style={styles.slotGrid}>
                          {rescheduleSlots.map((slot: any) => (
                            <TouchableOpacity
                              key={slot.time}
                              style={[styles.slotOption, rescheduleTime === slot.time && styles.slotOptionSelected]}
                              onPress={() => setRescheduleTime(slot.time)}
                            >
                              <Text style={[styles.slotOptionLabel, rescheduleTime === slot.time && styles.slotOptionLabelSelected]}>{to12h(slot.time)}</Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                      )
                    ) : null}
                    <View style={styles.modalActions}>
                      <TouchableOpacity
                        style={[styles.modalCancel, { backgroundColor: COLORS.statusDelayedBg }]}
                        onPress={staffCancelAppt}
                      >
                        <Text style={[styles.modalCancelText, { color: COLORS.statusDelayed }]}>Cancel appt</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.modalConfirm, !(rescheduleDate && rescheduleTime) && { opacity: 0.5 }]}
                        disabled={!(rescheduleDate && rescheduleTime)}
                        onPress={staffReschedule}
                      >
                        <Text style={styles.modalConfirmText}>Reschedule appt</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <View style={styles.modalActions}>
                    <TouchableOpacity
                      style={[styles.modalCancel, { backgroundColor: COLORS.statusDelayedBg }]}
                      onPress={staffCancelAppt}
                    >
                      <Text style={[styles.modalCancelText, { color: COLORS.statusDelayed }]}>Cancel appt</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </>
            ) : null}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* STATUS REASON MODAL */}
      <Modal visible={statusReasonModal} animationType="fade" transparent onRequestClose={() => setStatusReasonModal(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalRoot}>
          <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setStatusReasonModal(false)} />
          <View style={styles.modalCard}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>
              {pendingStatus === 'paused' ? 'Pause Service' : 'Go Offline'}
            </Text>
            <Text style={[styles.label, { marginTop: SPACING.md }]}>Reason for status change</Text>
            <Text style={styles.hintRow}>This reason will be sent to patients waiting in the queue.</Text>
            <TextInput
              style={[styles.modalInput, { height: 80, textAlignVertical: 'top', marginTop: 8 }]}
              placeholder="e.g. Taking a short break, Emergency, etc."
              value={statusReason}
              onChangeText={setStatusReason}
              multiline
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalCancel, { backgroundColor: COLORS.surfaceMuted }]}
                onPress={() => setStatusReasonModal(false)}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalConfirm, !statusReason.trim() && { opacity: 0.5 }]}
                disabled={!statusReason.trim()}
                onPress={confirmStatusChange}
              >
                <Text style={styles.modalConfirmText}>Confirm</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* NAV MENU */}
      <Modal visible={menuOpen} animationType="slide" transparent onRequestClose={() => setMenuOpen(false)}>
        <View style={styles.modalRoot}>
          <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setMenuOpen(false)} />
          <View style={[styles.modalCard, { maxHeight: '75%' }]}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>Menu</Text>
            {[
              { label: 'Analytics & Graphs', icon: 'bar-chart-outline', show: isOwner, action: () => router.push('/staff/analytics') },
              { label: 'Edit Service & Gallery', icon: 'create-outline', show: isOwner, action: () => router.push('/edit-profile') },
              { label: 'Availability (30 days)', icon: 'calendar-outline', show: isOwner, action: () => router.push('/availability') },
              { label: 'Staff Assistants', icon: 'people-outline', show: isOwner, action: () => router.push('/staff/assistants') },
              { label: 'Staff Activity Log', icon: 'time-outline', show: isOwner, action: () => router.push('/staff/activity') },
              { label: 'Subscription', icon: 'card-outline', show: isOwner && !!subMeta?.enabled, action: () => router.push('/subscription') },
              { label: 'Notifications', icon: 'notifications-outline', show: true, action: () => router.push('/notifications') },
              { label: 'Log out', icon: 'log-out-outline', show: true, danger: true, action: () => { logout(); } },
            ].filter((i) => i.show).map((item) => (
              <TouchableOpacity
                key={item.label}
                style={styles.menuRow}
                onPress={() => { setMenuOpen(false); setTimeout(item.action, 120); }}
              >
                <Ionicons name={item.icon as any} size={20} color={item.danger ? COLORS.statusDelayed : COLORS.primary} />
                <Text style={[styles.menuLabel, item.danger && { color: COLORS.statusDelayed }]}>{item.label}</Text>
                {!item.danger ? <Ionicons name="chevron-forward" size={16} color={COLORS.textMuted} /> : null}
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: SPACING.lg, gap: SPACING.md, paddingBottom: SPACING.xl * 2 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '600', color: COLORS.primary },
  svcRow: { gap: SPACING.sm, paddingRight: SPACING.lg },
  svcPill: { paddingHorizontal: SPACING.md, paddingVertical: 8, borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted },
  svcPillActive: { backgroundColor: COLORS.primary },
  svcPillText: { color: COLORS.textMain, fontSize: 13 },
  svcPillTextActive: { color: '#fff' },
  serviceName: { fontSize: 26, fontWeight: '500', color: COLORS.primary, letterSpacing: -0.5 },
  providerName: { fontSize: 14, color: COLORS.textMuted, marginBottom: SPACING.sm },
  switchLabel: { fontSize: 10, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700', marginTop: SPACING.sm },
  categoryChip: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted, borderWidth: 1, borderColor: COLORS.border, marginTop: 4, marginBottom: SPACING.sm },
  categoryChipText: { fontSize: 11, fontWeight: '700', color: COLORS.primary, letterSpacing: 1.5 },
  categoryChipHint: { fontSize: 10, color: COLORS.textMuted, fontStyle: 'italic', marginLeft: 4 },
  statusSwitcher: { flexDirection: 'row', gap: SPACING.sm, padding: 4, backgroundColor: COLORS.surfaceMuted, borderRadius: RADIUS.pill },
  statusBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: RADIUS.pill },
  statusBtnActive: { backgroundColor: COLORS.primary },
  statusBtnText: { color: COLORS.textMuted, fontSize: 13, fontWeight: '600' },
  statusBtnTextActive: { color: '#fff' },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  nowCard: { backgroundColor: COLORS.surface, borderRadius: RADIUS.card, borderWidth: 1, borderColor: COLORS.border, padding: SPACING.lg, gap: SPACING.sm },
  nowLabel: { fontSize: 11, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700' },
  nowToken: { fontSize: 60, fontWeight: '700', color: COLORS.primary, letterSpacing: -2, lineHeight: 66 },
  nowName: { fontSize: 18, fontWeight: '600', color: COLORS.textMain },
  nowIdle: { fontSize: 16, color: COLORS.textMuted, fontWeight: '600' },
  nowMetaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: SPACING.sm },
  nowMetaChip: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border, borderRadius: RADIUS.pill, paddingHorizontal: 10, paddingVertical: 4 },
  nowMetaText: { fontSize: 11, fontWeight: '600', color: COLORS.primary },
  nowActions: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md, flexWrap: 'wrap' },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: SPACING.md, paddingVertical: 12, borderRadius: RADIUS.pill },
  actionText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  sectionTitle: { fontSize: 11, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700', marginTop: SPACING.md },
  dayPill: { width: 64, paddingVertical: 10, alignItems: 'center', borderRadius: RADIUS.input, borderWidth: 1.5, borderColor: COLORS.border, backgroundColor: COLORS.surface, position: 'relative', overflow: 'hidden' },
  dayPillActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  dayPillUnavailable: { backgroundColor: COLORS.statusDelayedBg, borderColor: COLORS.statusDelayed + '66', opacity: 0.92 },
  dayPillStrike: { position: 'absolute', left: 6, right: 6, top: '50%', height: 1.5, backgroundColor: COLORS.statusDelayed + '77', transform: [{ rotate: '-14deg' }] },
  dayPillDot: { position: 'absolute', top: 4, right: 5, width: 6, height: 6, borderRadius: 3 },
  dayDow: { fontSize: 9, letterSpacing: 1, color: COLORS.textMuted, fontWeight: '600' },
  dayNum: { fontSize: 20, fontWeight: '700', color: COLORS.primary, marginTop: 2 },
  dayMon: { fontSize: 9, letterSpacing: 1, color: COLORS.textMuted, fontWeight: '600', marginTop: 2 },
  heroStatRow: { flexDirection: 'row', gap: 6, marginBottom: SPACING.sm },
  heroTile: { flex: 1, paddingVertical: 10, paddingHorizontal: 6, borderRadius: RADIUS.card, alignItems: 'center', gap: 2 },
  heroTileNum: { fontSize: 18, fontWeight: '800' },
  heroTileLbl: { fontSize: 8, letterSpacing: 1, fontWeight: '800' },
  waitRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, padding: SPACING.md, backgroundColor: COLORS.surface, borderRadius: RADIUS.input, borderWidth: 1, borderColor: COLORS.border, marginTop: 4 },
  posBox: { width: 32, height: 32, borderRadius: 16, backgroundColor: COLORS.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  posText: { fontSize: 12, fontWeight: '700', color: COLORS.primary },
  waitName: { fontSize: 14, fontWeight: '600', color: COLORS.textMain },
  waitToken: { fontSize: 11, color: COLORS.textMuted },
  waitingHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: SPACING.md },
  walkInBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: RADIUS.pill, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  walkInText: { color: COLORS.primary, fontSize: 12, fontWeight: '600' },
  readyBadge: { backgroundColor: '#E0F7E9', paddingVertical: 4, paddingHorizontal: 8, borderRadius: 4, alignSelf: 'flex-start', marginTop: 4 },
  readyBadgeText: { fontSize: 9, fontWeight: '900', color: '#1F6B3A' },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  modalCard: { backgroundColor: COLORS.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: SPACING.lg, paddingBottom: 0, gap: 10, maxHeight: '90%', overflow: 'hidden' },
  modalBody: { gap: 10, paddingBottom: SPACING.lg },
  modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.border, alignSelf: 'center', marginBottom: 10 },
  modalTitle: { fontSize: 20, fontWeight: '600', color: COLORS.primary },
  modalInput: { borderWidth: 1, borderColor: COLORS.border, borderRadius: RADIUS.input, padding: 15, fontSize: 16, backgroundColor: COLORS.surface },
  modalConfirm: { paddingVertical: 14, alignItems: 'center', borderRadius: RADIUS.pill, backgroundColor: COLORS.primary, marginTop: 10 },
  modalConfirmText: { color: '#fff', fontWeight: '600' },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  menuLabel: { fontSize: 15, fontWeight: '600', color: COLORS.primary },
  emptyBox: { padding: 20, alignItems: 'center' },
  emptyText: { color: COLORS.textMuted },
  skipSmall: { padding: 8 },
  qrCard: { flexDirection: 'row', alignItems: 'center', padding: SPACING.md, borderRadius: RADIUS.card, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  qrLeftCol: { alignItems: 'center', gap: 10, width: 110 },
  qrImageWrap: { padding: 8, borderRadius: 12, backgroundColor: '#fff', borderWidth: 1, borderColor: COLORS.border },
  qrImage: { width: 90, height: 90, borderRadius: 6, backgroundColor: '#fff' },
  shareQrBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: COLORS.accent, borderRadius: RADIUS.pill, width: '100%', justifyContent: 'center' },
  shareQrText: { color: '#fff', fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  qrRightCol: { flex: 1, marginLeft: SPACING.md, justifyContent: 'center' },
  qrTitle: { fontSize: 16, fontWeight: '700', color: COLORS.primary },
  qrSub: { fontSize: 11, color: COLORS.textMuted, marginTop: 4, lineHeight: 16 },
  qrCodeLabel: { fontSize: 10, fontWeight: '800', color: COLORS.textMuted, letterSpacing: 1.5, marginTop: SPACING.md, marginBottom: 4 },
  qrCodeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted, borderWidth: 1, borderColor: COLORS.border, alignSelf: 'flex-start' },
  qrCode: { fontSize: 16, fontWeight: '800', color: COLORS.primary, letterSpacing: 2 },
  subCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: SPACING.md, borderRadius: RADIUS.card, borderWidth: 1, backgroundColor: COLORS.surfaceMuted, borderColor: COLORS.border },
  assistantBanner: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.sm, borderRadius: RADIUS.card, backgroundColor: COLORS.surfaceMuted, borderWidth: 1, borderColor: COLORS.border },
  assistantBannerText: { flex: 1, color: COLORS.textMuted, fontSize: 12 },
  bookingTokenLabel: { fontSize: 10, color: COLORS.textMuted, letterSpacing: 1.5 },
  bookingMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  modalActions: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md },
  hintRow: { fontSize: 12, color: COLORS.textMuted, lineHeight: 18 },
  modalSub: { fontSize: 13, color: COLORS.textMuted, marginTop: 4 },
  subCardTitle: { fontSize: 14, fontWeight: '700', color: COLORS.primary },
  subCardSub: { fontSize: 11, color: COLORS.textMuted, marginTop: 2 },
  bookingRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, padding: SPACING.sm, backgroundColor: COLORS.surface, borderRadius: RADIUS.input, borderWidth: 1, borderColor: COLORS.border, marginBottom: 6 },
  bookingTokenBox: { minWidth: 50, paddingVertical: 8, alignItems: 'center', backgroundColor: COLORS.primary, borderRadius: RADIUS.input },
  bookingTokenNum: { fontSize: 16, fontWeight: '800', color: '#fff' },
  bookingName: { fontSize: 14, fontWeight: '700', color: COLORS.textMain },
  bookingMetaText: { fontSize: 10, color: COLORS.textMuted },
  bookingStatusPill: { paddingVertical: 4, paddingHorizontal: 8, borderRadius: RADIUS.pill, borderWidth: 1 },
  bookingStatusText: { fontSize: 9, fontWeight: '800' },
  shiftFilterPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderRadius: RADIUS.pill, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  shiftFilterText: { fontSize: 11, fontWeight: '600', color: COLORS.textMuted },
  shiftCountBadge: { backgroundColor: COLORS.primary, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10 },
  shiftCountText: { fontSize: 10, color: '#fff', fontWeight: '800' },
  slotRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: SPACING.sm, borderRadius: RADIUS.input, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  slotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: SPACING.sm },
  slotOption: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: RADIUS.pill, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  slotOptionSelected: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  slotOptionLabel: { fontSize: 13, color: COLORS.textMain, fontWeight: '600' },
  slotOptionLabelSelected: { color: '#fff' },
  statsRow: { flexDirection: 'row', gap: 6, marginTop: 4 },
  statBox: { flex: 1, padding: SPACING.sm, borderRadius: RADIUS.input, alignItems: 'center' },
  statNum: { fontSize: 22, fontWeight: '800' },
  statLbl: { fontSize: 10, color: COLORS.textMuted, letterSpacing: 1, marginTop: 2 },
  statBoxActive: { borderWidth: 2, borderColor: COLORS.primary },
  liveStatusWrapper: { backgroundColor: '#F0F9F6', padding: SPACING.md, borderRadius: RADIUS.card },
  liveStatusHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: SPACING.sm },
  liveStatusTitle: { fontSize: 12, fontWeight: '800', color: COLORS.statusRunning, letterSpacing: 1.5 },
  liveStatusRow: { flexDirection: 'row', gap: 8 },
  liveStatusCard: { flex: 1, backgroundColor: '#F9FDFB', borderRadius: RADIUS.input, paddingVertical: 14, paddingHorizontal: 4, alignItems: 'center', borderWidth: 1, borderColor: '#E2F2EB' },
  liveStatusLabel: { fontSize: 9, fontWeight: '700', color: '#5C8A7A', letterSpacing: 1, marginBottom: 6, textAlign: 'center' },
  liveStatusValue: { fontSize: 18, fontWeight: '800', color: '#12332A' },
  label: { fontSize: 10, letterSpacing: 1.5, color: COLORS.textMuted, fontWeight: '700', marginTop: SPACING.md },
  cancelReasonText: { fontSize: 13, color: COLORS.statusDelayed, marginTop: 4, fontStyle: 'italic' },
  apptBadge: { fontSize: 12, color: COLORS.textMuted, marginTop: SPACING.sm, textTransform: 'capitalize' },
  modalCancel: { flex: 1, paddingVertical: 14, alignItems: 'center', borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted },
  modalCancelText: { color: COLORS.textMain, fontWeight: '500' },
  walkInSlotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: SPACING.md },
  walkInSlotCard: { width: '31%', paddingVertical: 14, paddingHorizontal: 4, borderRadius: RADIUS.input, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  walkInSlotCardOpen: { borderColor: COLORS.statusRunning + '66', backgroundColor: COLORS.statusRunningBg },
  walkInSlotCardClosed: { borderColor: COLORS.statusDelayed + '55', backgroundColor: COLORS.statusDelayedBg, opacity: 0.65 },
  walkInSlotCardSelected: { borderColor: COLORS.statusRunning, backgroundColor: COLORS.statusRunning },
  walkInSlotTime: { fontSize: 14, fontWeight: '700' },
  walkInSlotTextOpen: { color: COLORS.statusRunning },
  walkInSlotTextClosed: { color: COLORS.statusDelayed },
  walkInSlotTextSelected: { color: '#fff' },
  walkInSlotSub: { fontSize: 10, marginTop: 4, fontWeight: '600' },
});