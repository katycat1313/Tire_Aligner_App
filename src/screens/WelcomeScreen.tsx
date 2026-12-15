import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  StatusBar,
  ScrollView,
  Platform,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Audio } from 'expo-av';
import { DeviceMotion } from 'expo-sensors';
import { RootStackParamList } from '../../App';
import { DEFAULT_VEHICLE_PROFILE, VehicleProfile, getLiftAdjustedSpecs, TRAILBOSS_2021_FACTORY } from '../constants/vehicleSpecs';
import { computeFullAlignment } from '../utils/alignmentMath';
import { WheelPosition } from '../constants/adjustmentGuide';
import {
  VoiceSettings,
  DEFAULT_VOICE_SETTINGS,
  loadVoiceSettings,
  saveVoiceSettings,
  speakText,
  stopSpeaking,
  VoiceAppAction,
  hasSttConfigured,
} from '../services/aiVoiceService';
import VoiceAssistantModal from '../components/VoiceAssistantModal';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Welcome'>;
  route: RouteProp<RootStackParamList, 'Welcome'>;
};

const QUICK_WHEELS: { key: WheelPosition; label: string }[] = [
  { key: 'frontLeft', label: 'Front Left' },
  { key: 'frontRight', label: 'Front Right' },
  { key: 'rearLeft', label: 'Rear Left' },
  { key: 'rearRight', label: 'Rear Right' },
];

export default function WelcomeScreen({ navigation, route }: Props) {
  const profile: VehicleProfile = route.params?.vehicleProfile ?? DEFAULT_VEHICLE_PROFILE;

  const [micGranted, setMicGranted] = useState<boolean | null>(null);
  const [motionAvailable, setMotionAvailable] = useState<boolean | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [assistantVisible, setAssistantVisible] = useState(false);
  const [openKeySettings, setOpenKeySettings] = useState(false);
  const [startMicOnOpen, setStartMicOnOpen] = useState(false);

  useEffect(() => {
    bootstrapPermissionsAndGreet();
    return () => {
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function requestAllPermissions() {
    if (Platform.OS === 'web') {
      setMotionAvailable(true);
      setMicGranted(true);
      return;
    }

    try {
      const audioPerm = await Audio.requestPermissionsAsync();
      setMicGranted(audioPerm.status === 'granted');
    } catch {
      setMicGranted(false);
    }

    try {
      const dmAvail = await DeviceMotion.isAvailableAsync();
      setMotionAvailable(dmAvail);
    } catch {
      setMotionAvailable(false);
    }
  }

  async function bootstrapPermissionsAndGreet() {
    await requestAllPermissions();
    const settings = await loadVoiceSettings();
    setVoiceSettings(settings);

    if (settings.autoSpeakSteps) {
      speakText(
        "Hey, I'm Wade, your alignment mechanic for your 2021 Trail Boss Z71. Permissions are ready. Tell me what you want to do first — we can calibrate your driveway, set up your lift and tires, check a single wheel, or run a full four-wheel alignment in any order.",
        settings
      );
    }
  }

  function handleAssistantAction(action: VoiceAppAction) {
    setAssistantVisible(false);
    stopSpeaking();

    switch (action.type) {
      case 'NAVIGATE_SETUP':
        navigation.navigate('VehicleSetup', { vehicleProfile: profile });
        break;
      case 'NAVIGATE_CALIBRATION':
        navigation.navigate('Calibration', { vehicleProfile: profile });
        break;
      case 'NAVIGATE_MEASUREMENT':
        navigation.navigate('MeasurementFlow', {
          vehicleProfile: profile,
          baseline: { alpha: 0, beta: 0, gamma: 0 },
          initialStepIndex: action.startStepIndex ?? 0,
        });
        break;
      case 'NAVIGATE_QUICK_WHEEL':
        navigation.navigate('MeasurementFlow', {
          vehicleProfile: profile,
          baseline: { alpha: 0, beta: 0, gamma: 0 },
          quickWheel: action.wheel,
        });
        break;
      default:
        break;
    }
  }

  const sttReady = hasSttConfigured(voiceSettings);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Text style={styles.logo}>⬡</Text>
          <Text style={styles.title}>ALIGNMENT PRO</Text>
          <Text style={styles.subtitle}>2021 Chevy Trail Boss Z71 • Voice-Controlled</Text>
        </View>

        {/* Permissions Status Card */}
        <View style={styles.permCard}>
          <View style={styles.permHeader}>
            <Text style={styles.permTitle}>DEVICE PERMISSIONS & VOICE</Text>
            <TouchableOpacity onPress={requestAllPermissions}>
              <Text style={styles.permRefresh}>Re-check</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.permRow}>
            <Text style={styles.permBadge}>
              {motionAvailable === true
                ? '✓ Motion Sensors Ready'
                : motionAvailable === false
                ? '⚠️ Motion Sensor Unavailable'
                : '… Checking Motion'}
            </Text>
            <Text style={styles.permBadge}>
              {micGranted === true
                ? '✓ Mic Granted'
                : micGranted === false
                ? '⚠️ Mic Denied (Tap Re-check)'
                : '… Checking Mic'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.keyBanner}
            onPress={() => {
              setStartMicOnOpen(false);
              setOpenKeySettings(true);
              setAssistantVisible(true);
            }}
          >
            <Text style={styles.keyBannerText}>
              {sttReady
                ? `🎙️ Voice Ready (${voiceSettings.voiceEngine === 'deepgram' ? 'Deepgram Wade' : voiceSettings.voiceEngine}) — Tap to edit keys`
                : '🔑 Add Deepgram API Key (Wade Voice + Nova-3 STT) →'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Assistant Primary Entry — Ask User What They Want To Do */}
        <TouchableOpacity
          style={styles.assistantHeroBtn}
          onPress={() => {
            stopSpeaking();
            setOpenKeySettings(false);
            setStartMicOnOpen(true);
            setAssistantVisible(true);
          }}
        >
          <Text style={styles.assistantHeroTitle}>🎙️ TELL WADE WHAT YOU WANT TO DO</Text>
          <Text style={styles.assistantHeroSub}>
            Go in any order or skip anything — e.g. &quot;Check front left wheel&quot;, &quot;Set up lift specs&quot;, or &quot;Full alignment&quot;
          </Text>
        </TouchableOpacity>

        {/* Nonlinear Feature Shortcuts (Any Order) */}
        <Text style={styles.sectionLabel}>OR JUMP DIRECTLY TO ANY STEP (ANY ORDER)</Text>

        <View style={styles.grid}>
          <TouchableOpacity
            style={styles.featureCard}
            onPress={() => {
              stopSpeaking();
              navigation.navigate('VehicleSetup', { vehicleProfile: profile });
            }}
          >
            <Text style={styles.featureIcon}>🚙</Text>
            <Text style={styles.featureLabel}>1. Trail Boss Setup</Text>
            <Text style={styles.featureDesc}>
              {profile.liftHeightInches}&quot; lift • {profile.tireSizeWidth}/{profile.tireSizeAspect}R
              {profile.tireRimSize}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.featureCard}
            onPress={() => {
              stopSpeaking();
              navigation.navigate('Calibration', { vehicleProfile: profile });
            }}
          >
            <Text style={styles.featureIcon}>📐</Text>
            <Text style={styles.featureLabel}>2. Surface Calibration</Text>
            <Text style={styles.featureDesc}>Driveway slope &amp; frame rail</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={styles.fullFlowBtn}
          onPress={() => {
            stopSpeaking();
            navigation.navigate('MeasurementFlow', {
              vehicleProfile: profile,
              baseline: { alpha: 0, beta: 0, gamma: 0 },
            });
          }}
        >
          <Text style={styles.fullFlowBtnText}>START FULL 4-WHEEL ALIGNMENT (SKIPPABLE) →</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.demoBtn}
          onPress={() => {
            stopSpeaking();
            const demoProfile: VehicleProfile = {
              ...profile,
              liftHeightInches: 2,
              spacerThicknessMM: 25,
              tireSizeWidth: 285,
              tireSizeAspect: 70,
              tireRimSize: 18,
              specs: getLiftAdjustedSpecs(TRAILBOSS_2021_FACTORY, 2, 25, {
                isAdditionalAboveFactory2In: true,
                ucaType: 'stock',
                hasCamBoltKit: true,
              }),
            };
            const baseline = { alpha: 0, beta: 0.2, gamma: 0, groundCrossSlope: 0.3 };
            const rl = { alpha: 270.12, beta: 0, gamma: -0.3 };
            const rr = { alpha: 89.88, beta: 0, gamma: 0.3 };
            const fl = { alpha: 269.72, beta: 0, gamma: -1.65 };
            const fr = { alpha: 89.95, beta: 0, gamma: -0.95 };
            const results = computeFullAlignment(
              rl,
              rr,
              fl,
              fr,
              baseline,
              { alpha: 238, beta: 0, gamma: 0.25 },
              { alpha: 301, beta: 0, gamma: -3.2 },
              { alpha: 59, beta: 0, gamma: -3.35 },
              { alpha: 122, beta: 0, gamma: 0.45 },
              20,
              0.0
            );
            navigation.navigate('Results', {
              results,
              vehicleProfile: demoProfile,
              baseline,
              rawOrientations: {
                frontLeft: fl,
                frontRight: fr,
                rearLeft: rl,
                rearRight: rr,
              },
            });
          }}
        >
          <Text style={styles.demoBtnText}>📸 PREVIEW SAMPLE RESULTS (PORTFOLIO DEMO)</Text>
        </TouchableOpacity>

        {/* Direct Single-Wheel Quick Check & Live Fix */}
        <View style={styles.quickWheelCard}>
          <Text style={styles.quickWheelTitle}>QUICK SINGLE-WHEEL CHECK &amp; LIVE FIX</Text>
          <Text style={styles.quickWheelDesc}>
            Skip straight to measuring &amp; fixing one wheel without running all 8 steps:
          </Text>
          <View style={styles.quickWheelGrid}>
            {QUICK_WHEELS.map((w) => (
              <TouchableOpacity
                key={w.key}
                style={styles.quickWheelBtn}
                onPress={() => {
                  stopSpeaking();
                  navigation.navigate('MeasurementFlow', {
                    vehicleProfile: profile,
                    baseline: { alpha: 0, beta: 0, gamma: 0 },
                    quickWheel: w.key,
                  });
                }}
              >
                <Text style={styles.quickWheelBtnText}>{w.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <TouchableOpacity
          style={styles.muteRow}
          onPress={() => {
            const next = { ...voiceSettings, autoSpeakSteps: !voiceSettings.autoSpeakSteps };
            setVoiceSettings(next);
            saveVoiceSettings(next);
            if (!next.autoSpeakSteps) stopSpeaking();
          }}
        >
          <Text style={styles.muteRowText}>
            {voiceSettings.autoSpeakSteps ? '🔊 Auto-Speak Guidance: ON' : '🔇 Auto-Speak Guidance: OFF'}
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <VoiceAssistantModal
        visible={assistantVisible}
        onClose={() => {
          setAssistantVisible(false);
          loadVoiceSettings().then(setVoiceSettings);
        }}
        context={{
          screen: 'welcome',
          vehicleProfile: profile,
        }}
        onAction={handleAssistantAction}
        startListeningImmediately={startMicOnOpen}
        initialOpenSettings={openKeySettings}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { padding: 20, gap: 14 },
  header: { alignItems: 'center', paddingTop: 14, paddingBottom: 6 },
  logo: { fontSize: 44, marginBottom: 4 },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: COLORS.text,
    letterSpacing: 3,
    fontFamily: FONTS.mono,
  },
  subtitle: { fontSize: 12, color: COLORS.accent, marginTop: 4, fontFamily: FONTS.mono },
  permCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  permHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  permTitle: { fontSize: 10, fontWeight: '700', color: COLORS.textDim, letterSpacing: 1.5 },
  permRefresh: { color: COLORS.accent, fontSize: 12, fontWeight: '700' },
  permRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  permBadge: { color: COLORS.text, fontSize: 12, fontWeight: '600' },
  keyBanner: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  keyBannerText: { color: COLORS.accent, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  assistantHeroBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 16,
    padding: 18,
    gap: 6,
  },
  assistantHeroTitle: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.6,
    textAlign: 'center',
  },
  assistantHeroSub: {
    color: '#e0e8ff',
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
  },
  sectionLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textDim,
    letterSpacing: 1.5,
    marginTop: 4,
  },
  grid: { flexDirection: 'row', gap: 10 },
  featureCard: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    gap: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  featureIcon: { fontSize: 22 },
  featureLabel: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  featureDesc: { color: COLORS.textDim, fontSize: 11 },
  fullFlowBtn: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  fullFlowBtnText: { color: COLORS.accent, fontWeight: '800', fontSize: 13, letterSpacing: 0.6 },
  demoBtn: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 12,
    padding: 13,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  demoBtnText: { color: COLORS.text, fontWeight: '700', fontSize: 12, letterSpacing: 0.5 },
  quickWheelCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 8,
  },
  quickWheelTitle: { fontSize: 11, fontWeight: '700', color: COLORS.textDim, letterSpacing: 1.4 },
  quickWheelDesc: { fontSize: 12, color: COLORS.textDim, lineHeight: 17 },
  quickWheelGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickWheelBtn: {
    width: '48%',
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    padding: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  quickWheelBtnText: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  muteRow: { padding: 10, alignItems: 'center' },
  muteRowText: { color: COLORS.textDim, fontSize: 12, fontWeight: '600' },
});
