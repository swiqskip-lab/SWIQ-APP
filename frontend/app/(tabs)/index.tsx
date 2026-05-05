import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Image,
  RefreshControl,
  ActivityIndicator,
  TextInput,
  Alert,
  Dimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useAuth, apiRequest } from '../../auth';
import { COLORS, SPACING, RADIUS, getServiceStatusInfo } from '../../theme';
import SwiqLogo from '../../components/SwiqLogo';
import NotificationBell from '../../components/NotificationBell';
import { to12h, parseTimeMins, formatShiftToken, assignShiftTokens } from '../../utils/time';

const { width } = Dimensions.get('window');
const CARD_WIDTH = width - (SPACING.lg * 2);

interface Service {
  service_id: string;
  name: string;
  category: string;
  provider_name: string;
  description: string;
  image_url: string;
  avg_minutes_per_person: number;
  status: string;
  location: string;
  client_code?: string;
}

const CATEGORIES: { key: string; label: string; icon: any }[] = [
  { key: 'all', label: 'All', icon: 'apps-outline' },
  { key: 'clinic', label: 'Clinics', icon: 'medkit-outline' },
  { key: 'salon', label: 'Salons', icon: 'cut-outline' },
  { key: 'generic', label: 'Services', icon: 'briefcase-outline' },
];

export default function Discover() {
  const { user, token } = useAuth();
  const router = useRouter();
  const [services, setServices] = useState<Service[]>([]);
  const [activeAppts, setActiveAppts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cat, setCat] = useState('all');
  const [code, setCode] = useState('');
  const [codeLoading, setCodeLoading] = useState(false);
  const [topByCategory, setTopByCategory] = useState<any[]>([]);

  const load = useCallback(async () => {
    try {
      const [srv, mine, top] = await Promise.all([
        apiRequest('/services', { method: 'GET' }, token),
        apiRequest('/appointments/mine', { method: 'GET' }, token).catch(() => []),
        apiRequest('/categories/top', { method: 'GET' }, token).catch(() => []),
      ]);
      setServices(srv);
      
      const activeList = (mine || []).filter((a: any) => ['waiting', 'serving', 'scheduled'].includes(a.status));
      
      // Apply slot-based tokenization per service
      const svcMap: Record<string, any> = {};
      for (const s of srv) svcMap[s.service_id] = s;
      
      const slotMapByService: Record<string, Record<string, string>> = {};
      const serviceIds = Array.from(new Set(activeList.map((a: any) => a.service_id))) as string[];
      
      for (const serviceId of serviceIds) {
        const apptsByService = activeList.filter((a: any) => a.service_id === serviceId);
        const svc = svcMap[serviceId];
        slotMapByService[serviceId] = assignShiftTokens(apptsByService, svc);
      }
      
      const withSlots = activeList.map((a: any) => ({
        ...a,
        queue_number: (slotMapByService[a.service_id] || {})[a.appointment_id] || a.queue_number,
      }));
      
      // Sort by absolute nearest/most urgent: Serving > Waiting > Scheduled (by nearest date/time chronologically)
      withSlots.sort((a: any, b: any) => {
        if (a.status === 'serving' && b.status !== 'serving') return -1;
        if (b.status === 'serving' && a.status !== 'serving') return 1;
        
        if (a.status === 'waiting' && b.status !== 'waiting') return -1;
        if (b.status === 'waiting' && a.status !== 'waiting') return 1;
        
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
      setActiveAppts(withSlots);
      
      setTopByCategory(top || []);
    } catch (e) {
      // silent
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onJoinByCode = async () => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    setCodeLoading(true);
    try {
      const svc = await apiRequest(`/services/by-code/${c}`, { method: 'GET' }, token);
      setCode('');
      router.push(`/service/${svc.service_id}`);
    } catch {
      Alert.alert('Invalid code', 'No service found for this code. Please check and try again.');
    } finally {
      setCodeLoading(false);
    }
  };

  const filtered = cat === 'all' ? services : services.filter((s) => s.category === cat);

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.loadingBox}>
          <ActivityIndicator size="large" color={COLORS.primary} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={COLORS.primary} />}
      >
        <View style={styles.topBrandRow}>
          <View style={styles.brandFrame}>
            <SwiqLogo size={64} shadow testID="home-brand-logo" />
          </View>
          <View style={styles.brandTitleWrap}>
            <Text style={styles.brandTitleSm}>SWIQ</Text>
            <Text style={styles.brandTagSm}>Skip the wait</Text>
          </View>
          <TouchableOpacity onPress={() => router.push('/scan')} style={styles.brandScanBtn} testID="discover-scan-shortcut">
            <Ionicons name="qr-code-outline" size={20} color={COLORS.accent} />
          </TouchableOpacity>
          <NotificationBell />
        </View>

        <View style={styles.header}>
          <Text style={styles.hello}>Hi, {user?.name?.split(' ')[0] || 'there'}</Text>
          <Text style={styles.heroTitle}>Skip the wait.{'\n'}Live your queue.</Text>
        </View>

        {/* ACTIVE QUEUE SLIDER */}
        {activeAppts.length > 0 ? (
          <View>
            <Text style={styles.sliderTitle}>YOUR ACTIVE QUEUES</Text>
            <ScrollView 
              horizontal 
              showsHorizontalScrollIndicator={false} 
              snapToInterval={activeAppts.length > 1 ? CARD_WIDTH * 0.88 + SPACING.sm : CARD_WIDTH + SPACING.sm}
              decelerationRate="fast"
              contentContainerStyle={{ gap: SPACING.sm, paddingRight: SPACING.lg }}
            >
              {activeAppts.map((appt) => {
                const svc = services.find(s => s.service_id === appt.service_id);
                const isServing = appt.status === 'serving';
                const isWaiting = appt.status === 'waiting';
                const tokenStr = String(appt.queue_number) || '--';

                return (
                  <TouchableOpacity
                    key={appt.appointment_id}
                    testID={`discover-active-banner-${appt.appointment_id}`}
                    onPress={() => router.push('/queue')}
                    style={[
                      styles.activeBanner,
                      { width: activeAppts.length > 1 ? CARD_WIDTH * 0.88 : CARD_WIDTH },
                      isServing && styles.activeBannerHero
                    ]}
                    activeOpacity={0.88}
                  >
                    {/* Background Service Image */}
                    {svc?.image_url && (
                      <Image source={{ uri: svc.image_url }} style={styles.activeBannerBg} resizeMode="cover" />
                    )}
                    
                    {/* Dark Gradient / Solid Overlay to make text legible */}
                    <View style={styles.activeBannerOverlay}>
                      <View style={{ flex: 1 }}>
                        {isServing ? (
                          <Text style={[styles.activeCaption, { color: '#BFF0C9' }]}>IT&apos;S YOUR TURN · NOW</Text>
                        ) : isWaiting ? (
                          <Text style={[styles.activeCaption, { color: '#FFE680' }]}>YOU ARE IN QUEUE</Text>
                        ) : (
                          <Text style={[styles.activeCaption, { color: '#B8C5CB' }]}>SCHEDULED</Text>
                        )}
                        <Text style={styles.activeService} numberOfLines={1}>{svc?.name || 'Service'}</Text>

                        <View style={styles.activeLiveStatusHeader}>
                          <View style={[styles.activeLiveDot, !isServing && !isWaiting && { backgroundColor: '#B8C5CB' }]} />
                          <Text style={[styles.activeLiveStatusTitle, !isServing && !isWaiting && { color: '#B8C5CB' }]}>
                            {isServing || isWaiting ? 'LIVE STATUS' : 'UPCOMING'}
                          </Text>
                        </View>
                        <View style={styles.activeMetricsRow}>
                          <View style={styles.activeMetric}>
                            <Text style={styles.activeMetricLabel}>TOKEN</Text>
                            <Text style={styles.activeMetricValue}>#{tokenStr}</Text>
                          </View>
                          <View style={styles.activeMetricDivider} />
                          <View style={styles.activeMetric}>
                            <Text style={styles.activeMetricLabel}>{appt.scheduled_time ? 'TIME' : 'TYPE'}</Text>
                            <Text style={styles.activeMetricValue}>
                              {appt.scheduled_time ? to12h(appt.scheduled_time) : 'Live'}
                            </Text>
                          </View>
                        </View>
                      </View>
                      <Ionicons name="arrow-forward-circle" size={44} color={COLORS.surface} />
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {topByCategory.length > 0 ? (
          <View testID="home-top-cards">
            <View style={styles.topHead}>
              <Ionicons name="trophy" size={14} color={COLORS.accent} />
              <Text style={styles.topHeadText}>#1 IN EACH CATEGORY</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {topByCategory.map((t) => (
                <TouchableOpacity
                  key={t.service_id}
                  testID={`top-card-${t.category}`}
                  onPress={() => router.push(`/service/${t.service_id}`)}
                  style={styles.topCard}
                >
                  <Image source={{ uri: t.image_url }} style={styles.topImage} />
                  <View style={styles.topOverlay}>
                    <View style={styles.topBadge}>
                      <Ionicons name="trophy" size={10} color="#fff" />
                      <Text style={styles.topBadgeText}>#1 · {String(t.category || '').toUpperCase()}</Text>
                    </View>
                    <Text style={styles.topName} numberOfLines={1}>{t.name}</Text>
                    <Text style={styles.topProv} numberOfLines={1}>{t.provider_name || t.location}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.codeBox}>
          <Ionicons name="key-outline" size={20} color={COLORS.accent} />
          <TextInput
            testID="discover-code-input"
            value={code}
            onChangeText={(t) => setCode(t.toUpperCase())}
            placeholder="Enter provider code (e.g. CLN4A82)"
            placeholderTextColor={COLORS.textMuted}
            autoCapitalize="characters"
            style={styles.codeInput}
            onSubmitEditing={onJoinByCode}
          />
          <TouchableOpacity
            testID="discover-code-submit"
            style={[styles.codeBtn, (!code || codeLoading) && { opacity: 0.5 }]}
            onPress={onJoinByCode}
            disabled={!code || codeLoading}
          >
            {codeLoading ? <ActivityIndicator color="#fff" size="small" /> : (
              <Text style={styles.codeBtnText}>Go</Text>
            )}
          </TouchableOpacity>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={styles.catRow}
          testID="discover-categories-scroll"
        >
          {CATEGORIES.map((c) => (
            <TouchableOpacity
              key={c.key}
              testID={`discover-cat-${c.key}`}
              onPress={() => setCat(c.key)}
              style={[styles.catPill, cat === c.key && styles.catPillActive]}
            >
              <Ionicons
                name={c.icon}
                size={16}
                color={cat === c.key ? '#fff' : COLORS.textMain}
              />
              <Text style={[styles.catPillText, cat === c.key && styles.catPillTextActive]}>
                {c.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={{ gap: SPACING.md }}>
          {filtered.map((s) => {
            const b = getServiceStatusInfo(s.status);
            return (
              <TouchableOpacity
                key={s.service_id}
                testID={`discover-service-${s.service_id}`}
                onPress={() => router.push(`/service/${s.service_id}`)}
                style={styles.serviceCard}
                activeOpacity={0.85}
              >
                <Image source={{ uri: s.image_url }} style={styles.serviceImage} />
                <View style={styles.serviceBody}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={styles.serviceCat}>{s.category.toUpperCase()}</Text>
                    <View style={[styles.pill, { backgroundColor: b.bg, borderColor: b.fg + '33' }]}>
                      <View style={[styles.dot, { backgroundColor: b.fg }]} />
                      <Text style={[styles.pillText, { color: b.fg }]}>{b.label}</Text>
                    </View>
                  </View>
                  <Text style={styles.serviceName}>{s.name}</Text>
                  <Text style={styles.serviceSub}>{s.provider_name} · {s.location || 'Walk-in'}</Text>
                  <View style={styles.serviceFooter}>
                    <Text style={styles.serviceAvg}>~{s.avg_minutes_per_person} min/person</Text>
                    {s.client_code ? (
                      <View style={styles.codeTag}>
                        <Ionicons name="key" size={10} color={COLORS.accent} />
                        <Text style={styles.codeTagText}>{s.client_code}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.background },
  loadingBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container: { padding: SPACING.lg, gap: SPACING.lg, paddingBottom: SPACING.xl * 2 },
  topBrandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    marginTop: -4,
    marginBottom: -4,
  },
  brandFrame: {
    padding: 5,
    borderRadius: 20,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  brandTitleWrap: { flex: 1, gap: 2 },
  brandTitleSm: {
    fontSize: 22, fontWeight: '900', color: COLORS.primary, letterSpacing: -0.5,
  },
  brandTagSm: {
    fontSize: 11, color: COLORS.accent, letterSpacing: 1.8, fontWeight: '700',
  },
  brandScanBtn: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: COLORS.surface,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: COLORS.border,
  },
  header: { gap: SPACING.sm },
  hello: { fontSize: 14, letterSpacing: 1, color: COLORS.textMuted, textTransform: 'uppercase' },
  heroTitle: { fontSize: 34, fontWeight: '300', color: COLORS.primary, letterSpacing: -1, lineHeight: 40 },
  sliderTitle: { fontSize: 11, letterSpacing: 2, color: COLORS.textMuted, fontWeight: '700', marginBottom: 2 },
  activeBanner: {
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.card,
    overflow: 'hidden',
    height: 140, 
    position: 'relative',
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  activeBannerBg: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    width: '100%',
    height: '100%',
  },
  activeBannerOverlay: {
    flex: 1,
    flexDirection: 'row',
    padding: SPACING.lg,
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: 'rgba(12, 27, 41, 0.75)', 
  },
  activeBannerHero: { backgroundColor: '#B8860B' }, 
  activeCaption: { color: '#B8C5CB', fontSize: 11, letterSpacing: 1.5, fontWeight: '700' },
  activeService: { color: '#fff', fontSize: 17, fontWeight: '600', marginTop: 6 },
  activeLiveStatusHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: 12, marginBottom: 2,
  },
  activeLiveDot: {
    width: 7, height: 7, borderRadius: 4,
    backgroundColor: '#7BE495',
  },
  activeLiveStatusTitle: {
    fontSize: 10, fontWeight: '800', letterSpacing: 1.8,
    color: '#BFE6CC',
  },
  activeMetricsRow: {
    flexDirection: 'row', alignItems: 'center', marginTop: 6,
    backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 14, paddingVertical: 8, paddingHorizontal: 4,
  },
  activeMetric: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 2 },
  activeMetricLabel: { color: '#C9D7DE', fontSize: 9, letterSpacing: 1.2, fontWeight: '700' },
  activeMetricValue: { color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: -0.5 },
  activeMetricDivider: { width: 1, height: 28, backgroundColor: 'rgba(255,255,255,0.25)' },
  topHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, marginBottom: 6 },
  topHeadText: { fontSize: 11, letterSpacing: 1.5, fontWeight: '800', color: COLORS.accent },
  topCard: {
    width: 220, height: 120, borderRadius: RADIUS.card, overflow: 'hidden',
    backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  topImage: { width: '100%', height: '100%', position: 'absolute' },
  topOverlay: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    padding: 10, backgroundColor: 'rgba(12,27,41,0.78)',
    gap: 3,
  },
  topBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: COLORS.accent,
    alignSelf: 'flex-start',
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10,
    marginBottom: 3,
  },
  topBadgeText: { color: '#fff', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  topName: { color: '#fff', fontSize: 13, fontWeight: '700' },
  topProv: { color: '#D5DCE0', fontSize: 10 },
  catRow: { gap: SPACING.sm, paddingRight: SPACING.lg, paddingVertical: 4 },
  catPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  catPillActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary, shadowOpacity: 0.2, elevation: 2 },
  catPillText: { fontSize: 13, color: COLORS.textMain, fontWeight: '500' },
  catPillTextActive: { color: '#fff' },
  serviceCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
    shadowColor: COLORS.textMain,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
  },
  serviceImage: { width: '100%', height: 160 },
  serviceBody: { padding: SPACING.md, gap: 6 },
  serviceCat: { fontSize: 10, letterSpacing: 1.5, color: COLORS.textMuted, fontWeight: '600' },
  serviceName: { fontSize: 20, fontWeight: '500', color: COLORS.textMain, marginTop: 4 },
  serviceSub: { fontSize: 13, color: COLORS.textMuted },
  serviceAvg: { fontSize: 12, color: COLORS.accent, fontWeight: '500' },
  serviceFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  codeTag: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: RADIUS.pill, backgroundColor: COLORS.surfaceMuted,
  },
  codeTagText: { fontSize: 11, color: COLORS.accent, fontWeight: '700', letterSpacing: 0.5 },
  codeBox: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.sm,
    padding: SPACING.sm, paddingLeft: SPACING.md,
    backgroundColor: COLORS.surface, borderRadius: RADIUS.pill,
    borderWidth: 1, borderColor: COLORS.border,
  },
  codeInput: { flex: 1, fontSize: 14, color: COLORS.textMain, paddingVertical: 10, letterSpacing: 1 },
  codeBtn: { backgroundColor: COLORS.primary, paddingHorizontal: SPACING.md, paddingVertical: 10, borderRadius: RADIUS.pill, minWidth: 50, alignItems: 'center' },
  codeBtnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: RADIUS.pill, borderWidth: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { fontSize: 11, fontWeight: '600' },
});