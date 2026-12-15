import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  Animated,
  Alert,
  Platform,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { RootStackParamList } from '../../App';
import {
  startSensor,
  stopSensor,
  captureSamples,
  subscribeToLiveOrientation,
  checkSensorAvailability,
} from '../utils/sensorUtils';
import {
  averageOrientations,
  WheelOrientation,
  WheelMeasurement,
  wheelForwardHeading,
} from '../utils/alignmentMath';
import {
  diagnosePhonePosition,
  PhonePositionDiagnostic,
} from '../utils/phonePositionDiagnostics';
import {
  VoiceSettings,
  DEFAULT_VOICE_SETTINGS,
  loadVoiceSettings,
  saveVoiceSettings,
  speakText,
  stopSpeaking,
  VoiceAppAction,
} from '../services/aiVoiceService';
import VoiceDockBar from '../components/VoiceDockBar';
import { LevelBubbleGauge } from '../components/VisualAlignmentWidgets';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Calibration'>;
  route: RouteProp<RootStackParamList, 'Calibration'>;
};

export default function CalibrationScreen({ navigation, route }: Props) {
  const { vehicleProfile } = route.params;
  const [phase, setPhase] = useState<
    'instructions' | 'live' | 'capturing' | 'done' | 'frame_live' | 'frame_capturing'
  >('instructions');
  const [liveOrientation, setLiveOrientation] = useState<WheelOrientation | null>(null);
  const [captureProgress, setCaptureProgress] = useState(0);
  const [captureSubPhase, setCaptureSubPhase] = useState<'settling' | 'sampling'>('sampling');
  const [baseline, setBaseline] = useState<WheelOrientation | null>(null);
  const [baselineMeasurement, setBaselineMeasurement] = useState<WheelMeasurement | null>(null);
  const [frameCenterline, setFrameCenterline] = useState<number | undefined>(undefined);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const progressAnim = useRef(new Animated.Value(0)).current;
  const liveSubRef = useRef<{ remove: () => void } | null>(null);
  const lastSpokenAlertRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const expectedPose =
    phase === 'frame_live' || phase === 'frame_capturing' ? 'frame_rail' : 'calibration_ground';
  const diagnostic: PhonePositionDiagnostic | null =
    phase === 'live' || phase === 'frame_live'
      ? diagnosePhonePosition(liveOrientation, expectedPose)
      : null;

  useEffect(() => {
    activateKeepAwakeAsync().catch(() => {});
    loadVoiceSettings().then((s) => {
      setVoiceSettings(s);
      if (s.autoSpeakSteps) {
        say(
          'Surface calibration. Lay the jig flat on the ground next to your truck with the screen facing up and the top edge pointing toward the front bumper.'
        );
      }
    });
    return () => {
      deactivateKeepAwake().catch(() => {});
      liveSubRef.current?.remove();
      liveSubRef.current = null;
      stopSensor();
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Speak placement diagnostic warnings automatically when incorrect phone posture persists
  useEffect(() => {
    if (!diagnostic || diagnostic.isValid || !voiceSettings.autoSpeakSteps) return;
    if (diagnostic.code === 'NO_GRAVITY') return;

    const now = Date.now();
    if (
      diagnostic.code !== lastSpokenAlertRef.current.code ||
      now - lastSpokenAlertRef.current.at > 9000
    ) {
      lastSpokenAlertRef.current = { code: diagnostic.code, at: now };
      say(diagnostic.spokenAlert, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diagnostic?.code, voiceSettings.autoSpeakSteps]);

  async function say(text: string, fastDevice = false) {
    setIsSpeaking(true);
    try {
      await speakText(text, voiceSettings, { forceDeviceTts: fastDevice });
    } finally {
      setIsSpeaking(false);
    }
  }

  async function startLivePreview(targetPhase: 'live' | 'frame_live' = 'live') {
    const avail = await checkSensorAvailability();
    if (!avail.motion && Platform.OS !== 'web') {
      Alert.alert(
        'Sensor Unavailable',
        'DeviceMotion is not available on this device. Make sure motion permissions are granted in Settings.'
      );
      return;
    }
    liveSubRef.current?.remove();
    startSensor();
    setPhase(targetPhase);
    liveSubRef.current = subscribeToLiveOrientation((o) => setLiveOrientation(o));

    if (voiceSettings.autoSpeakSteps) {
      if (targetPhase === 'live') {
        say('Hold the phone flat on the ground pointing forward, then tap Capture Baseline.', true);
      } else {
        say('Press the jig upright against the driver-side frame rail or rocker sill, then tap Capture.', true);
      }
    }
  }

  async function captureBaseline() {
    const check = diagnosePhonePosition(liveOrientation, 'calibration_ground');
    if (!check.isValid && check.severity === 'error') {
      if (voiceSettings.autoSpeakSteps) say(check.spokenAlert, true);
      Alert.alert('Fix Phone Position', `${check.headline}\n\n${check.fixInstruction}`);
      return;
    }

    liveSubRef.current?.remove();
    liveSubRef.current = null;
    setPhase('capturing');
    setCaptureProgress(0);
    progressAnim.setValue(0);

    try {
      const result = await captureSamples((p, subPhase) => {
        setCaptureSubPhase(subPhase);
        setCaptureProgress(p);
        Animated.timing(progressAnim, {
          toValue: p,
          duration: 80,
          useNativeDriver: false,
        }).start();
      });

      const averaged = averageOrientations(result.samples);
      if (averaged.quality.rating === 'poor') {
        if (voiceSettings.autoSpeakSteps) {
          say('That reading had too much movement. Please keep the phone flat and still, and capture again.', true);
        }
        Alert.alert(
          'Unstable Reading',
          `${averaged.quality.message}. Keep the phone flat on the driveway and retake.`,
          [{ text: 'Retake', onPress: () => startLivePreview('live') }]
        );
        return;
      }

      setBaseline(averaged.orientation);
      setBaselineMeasurement(averaged);
      setPhase('done');

      if (voiceSettings.autoSpeakSteps) {
        const cross = averaged.orientation.groundCrossSlope ?? averaged.orientation.gamma;
        say(
          `Calibration complete. Driveway cross-slope is ${cross.toFixed(1)} degrees. Quality is ${averaged.quality.rating}.`,
          true
        );
      }
    } catch (e: any) {
      Alert.alert('Capture Failed', e.message);
      startLivePreview('live');
    }
  }

  async function captureFrameRail() {
    const check = diagnosePhonePosition(liveOrientation, 'frame_rail');
    if (!check.isValid && check.severity === 'error') {
      if (voiceSettings.autoSpeakSteps) say(check.spokenAlert, true);
      Alert.alert('Fix Phone Position', `${check.headline}\n\n${check.fixInstruction}`);
      return;
    }

    liveSubRef.current?.remove();
    liveSubRef.current = null;
    setPhase('frame_capturing');
    setCaptureProgress(0);
    progressAnim.setValue(0);

    try {
      const result = await captureSamples((p, subPhase) => {
        setCaptureSubPhase(subPhase);
        setCaptureProgress(p);
        Animated.timing(progressAnim, {
          toValue: p,
          duration: 80,
          useNativeDriver: false,
        }).start();
      });

      const averaged = averageOrientations(result.samples);
      const heading = wheelForwardHeading(averaged.orientation, true);
      setFrameCenterline(heading);
      setPhase('done');

      if (voiceSettings.autoSpeakSteps) {
        say('Frame rail reference captured. Thrust angle will now be referenced to your truck frame.', true);
      }
    } catch (e: any) {
      Alert.alert('Capture Failed', e.message);
      startLivePreview('frame_live');
    }
  }

  function proceed() {
    if (!baseline) return;
    liveSubRef.current?.remove();
    liveSubRef.current = null;
    stopSpeaking();
    navigation.navigate('MeasurementFlow', {
      vehicleProfile,
      baseline,
      frameRailCenterlineHeading: frameCenterline,
    });
  }

  function handleVoiceAction(action: VoiceAppAction) {
    if (action.type === 'CAPTURE') {
      if (phase === 'instructions') startLivePreview('live');
      else if (phase === 'live') captureBaseline();
      else if (phase === 'frame_live') captureFrameRail();
    } else if (action.type === 'NEXT_STEP' && phase === 'done') {
      proceed();
    } else if (action.type === 'RETAKE') {
      startLivePreview('live');
    }
  }

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  const diagColor =
    diagnostic?.severity === 'error'
      ? COLORS.bad
      : diagnostic?.severity === 'warning'
      ? COLORS.warning
      : COLORS.good;
  const diagBg =
    diagnostic?.severity === 'error'
      ? COLORS.badBg
      : diagnostic?.severity === 'warning'
      ? COLORS.warningBg
      : COLORS.goodBg;

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {phase === 'instructions' && (
          <View style={styles.content}>
            <Text style={styles.heading}>Surface Calibration</Text>
            <Text style={styles.body}>
              Measures your driveway&apos;s left-to-right cross-slope using the 3D gravity vector so camber is accurate even on an uneven surface.
            </Text>

            <View style={styles.stepsCard}>
              {[
                "Park your truck on the surface you'll use for the full alignment.",
                'Place your 3D-printed jig flat on the ground next to the truck.',
                'Set your phone into the jig tray, screen facing UP, with the TOP EDGE pointing toward the FRONT of the truck.',
                'Let go and keep it still, then tap Capture Baseline.',
              ].map((step, i) => (
                <View key={i} style={styles.stepRow}>
                  <View style={styles.stepNum}>
                    <Text style={styles.stepNumText}>{i + 1}</Text>
                  </View>
                  <Text style={styles.stepText}>{step}</Text>
                </View>
              ))}
            </View>

            <View style={styles.warningCard}>
              <Text style={styles.warningText}>
                ⚠️ Top edge of phone MUST point toward the front bumper so left-right cross-slope is compensated accurately.
              </Text>
            </View>

            <TouchableOpacity style={styles.primaryBtn} onPress={() => startLivePreview('live')}>
              <Text style={styles.primaryBtnText}>BEGIN CALIBRATION</Text>
            </TouchableOpacity>
          </View>
        )}

        {(phase === 'live' || phase === 'capturing' || phase === 'frame_live' || phase === 'frame_capturing') && (
          <View style={styles.content}>
            <Text style={styles.heading}>
              {phase === 'live'
                ? 'Place Flat on Ground'
                : phase === 'frame_live'
                ? 'Hold Against Driver Frame Rail'
                : 'Capturing…'}
            </Text>

            {diagnostic && (phase === 'live' || phase === 'frame_live') && (
              <View style={[styles.diagCard, { backgroundColor: diagBg, borderLeftColor: diagColor }]}>
                <Text style={[styles.diagTitle, { color: diagColor }]}>
                  {diagnostic.isValid ? '✓ ' : '⚠️ '}
                  {diagnostic.headline}
                </Text>
                <Text style={styles.diagFix}>{diagnostic.fixInstruction}</Text>
              </View>
            )}

            {liveOrientation && (phase === 'live' || phase === 'frame_live') && (
              <>
                <LevelBubbleGauge
                  xDeg={
                    phase === 'live'
                      ? liveOrientation.groundCrossSlope ?? liveOrientation.gamma
                      : liveOrientation.beta
                  }
                  yDeg={
                    phase === 'live'
                      ? liveOrientation.groundForeSlope ?? liveOrientation.beta
                      : liveOrientation.gamma
                  }
                  maxRangeDeg={15}
                  goodThresholdDeg={5}
                  title={phase === 'live' ? 'DRIVEWAY LEVEL BUBBLE' : 'FRAME RAIL VERTICAL BUBBLE'}
                  xLabel={phase === 'live' ? 'Left/Right' : 'Clocking'}
                  yLabel={phase === 'live' ? 'Front/Rear' : 'Tilt'}
                  isValid={Boolean(diagnostic?.isValid)}
                />
                <View style={styles.liveCard}>
                  <Text style={styles.liveTitle}>LIVE 3D GRAVITY & HEADING</Text>
                  <AngleRow
                    label="Cross-Slope (Left ↔ Right)"
                    value={liveOrientation.groundCrossSlope ?? liveOrientation.gamma}
                  />
                  <AngleRow
                    label="Fore-Aft Slope (Front ↔ Rear)"
                    value={liveOrientation.groundForeSlope ?? liveOrientation.beta}
                  />
                  <AngleRow label="Heading (α)" value={liveOrientation.alpha} />
                  <Text style={styles.liveHint}>
                    Wait for the green placement check above, then tap Capture.
                  </Text>
                </View>
              </>
            )}

            {(phase === 'capturing' || phase === 'frame_capturing') && (
              <View style={styles.progressContainer}>
                <Text style={styles.progressLabel}>
                  {captureSubPhase === 'settling'
                    ? 'Settling tap vibration…'
                    : `Collecting samples… ${Math.round(captureProgress * 100)}%`}
                </Text>
                <View style={styles.progressTrack}>
                  <Animated.View style={[styles.progressFill, { width: progressWidth }]} />
                </View>
              </View>
            )}

            {phase === 'live' && (
              <TouchableOpacity style={styles.primaryBtn} onPress={captureBaseline}>
                <Text style={styles.primaryBtnText}>CAPTURE BASELINE</Text>
              </TouchableOpacity>
            )}

            {phase === 'frame_live' && (
              <>
                <TouchableOpacity style={styles.primaryBtn} onPress={captureFrameRail}>
                  <Text style={styles.primaryBtnText}>CAPTURE FRAME RAIL</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryBtn} onPress={() => setPhase('done')}>
                  <Text style={styles.secondaryBtnText}>Skip Frame Rail</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        )}

        {phase === 'done' && baseline && (
          <View style={styles.content}>
            <View style={styles.successIcon}>
              <Text style={styles.successEmoji}>✓</Text>
            </View>
            <Text style={styles.heading}>Calibration Complete</Text>
            <Text style={styles.body}>
              Surface baseline captured ({baselineMeasurement?.validSampleCount ?? 0}/
              {baselineMeasurement?.sampleCount ?? 0} clean samples,{' '}
              {baselineMeasurement?.quality.rating ?? 'good'} confidence).
            </Text>

            <View style={styles.liveCard}>
              <Text style={styles.liveTitle}>SURFACE BASELINE</Text>
              <AngleRow
                label="Driveway Cross-Slope"
                value={baseline.groundCrossSlope ?? baseline.gamma}
              />
              <AngleRow
                label="Fore-Aft Slope"
                value={baseline.groundForeSlope ?? baseline.beta}
              />
              <AngleRow label="Reference Heading (α)" value={baseline.alpha} />
            </View>

            {/* Optional Frame Rail Reference for Exact Thrust Angle */}
            <View style={styles.optionalCard}>
              <Text style={styles.optionalTitle}>
                {frameCenterline != null
                  ? '✓ FRAME RAIL CENTERLINE CAPTURED'
                  : 'OPTIONAL: FRAME RAIL REFERENCE'}
              </Text>
              <Text style={styles.optionalBody}>
                {frameCenterline != null
                  ? `Centerline locked at ${frameCenterline.toFixed(1)}°. Thrust angle and individual rear toe will be referenced to your truck frame.`
                  : 'Want true Thrust Angle (dog-tracking check)? Hold the jig upright against a straight driver-side frame rail or rocker sill for 2.5 seconds.'}
              </Text>
              <TouchableOpacity
                style={styles.outlineBtn}
                onPress={() => startLivePreview('frame_live')}
              >
                <Text style={styles.outlineBtnText}>
                  {frameCenterline != null ? 'Retake Frame Rail' : 'Capture Frame Rail (Optional)'}
                </Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity style={styles.primaryBtn} onPress={proceed}>
              <Text style={styles.primaryBtnText}>START MEASURING WHEELS →</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setPhase('instructions')}>
              <Text style={styles.secondaryBtnText}>Redo Calibration</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>

      <VoiceDockBar
        context={{
          screen: 'calibration',
          stepTitle: 'Surface Calibration',
          stepSubtitle: phase,
          vehicleProfile,
          baseline: baseline ?? undefined,
          phoneDiagnostic: diagnostic,
        }}
        onAction={handleVoiceAction}
        autoSpeakEnabled={voiceSettings.autoSpeakSteps}
        isSpeakingExternal={isSpeaking}
        onToggleAutoSpeak={() => {
          const next = { ...voiceSettings, autoSpeakSteps: !voiceSettings.autoSpeakSteps };
          setVoiceSettings(next);
          saveVoiceSettings(next);
          if (!next.autoSpeakSteps) stopSpeaking();
        }}
      />
    </SafeAreaView>
  );
}

function AngleRow({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.angleRow}>
      <Text style={styles.angleLabel}>{label}</Text>
      <Text style={styles.angleValue}>{value.toFixed(2)}°</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { flexGrow: 1, padding: 24, justifyContent: 'center' },
  content: { gap: 18 },
  heading: { fontSize: 24, fontWeight: '800', color: COLORS.text },
  body: { fontSize: 15, color: COLORS.textDim, lineHeight: 22 },
  stepsCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 14,
  },
  stepRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  stepNum: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  stepNumText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  stepText: { flex: 1, color: COLORS.text, fontSize: 14, lineHeight: 20 },
  warningCard: {
    backgroundColor: COLORS.warningBg,
    borderRadius: 10,
    padding: 14,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.warning,
  },
  warningText: { color: COLORS.warning, fontSize: 13, lineHeight: 18 },
  diagCard: {
    borderRadius: 12,
    padding: 14,
    borderLeftWidth: 4,
    gap: 4,
  },
  diagTitle: { fontSize: 14, fontWeight: '800' },
  diagFix: { color: COLORS.text, fontSize: 13, lineHeight: 18 },
  liveCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  liveTitle: { fontSize: 11, fontWeight: '700', color: COLORS.textDim, letterSpacing: 1.5 },
  angleRow: { flexDirection: 'row', justifyContent: 'space-between' },
  angleLabel: { color: COLORS.textDim, fontSize: 14 },
  angleValue: { color: COLORS.text, fontSize: 16, fontFamily: FONTS.mono, fontWeight: '700' },
  liveHint: { color: COLORS.textDim, fontSize: 12, marginTop: 4, fontStyle: 'italic' },
  progressContainer: { gap: 12 },
  progressLabel: { color: COLORS.text, fontSize: 16, textAlign: 'center' },
  progressTrack: {
    height: 8,
    backgroundColor: COLORS.border,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: COLORS.accent, borderRadius: 4 },
  successIcon: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: COLORS.goodBg,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  successEmoji: { fontSize: 34, color: COLORS.good },
  optionalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  optionalTitle: { color: COLORS.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.2 },
  optionalBody: { color: COLORS.textDim, fontSize: 13, lineHeight: 18 },
  outlineBtn: {
    borderRadius: 10,
    padding: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  outlineBtnText: { color: COLORS.accent, fontWeight: '700', fontSize: 13 },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#fff', fontWeight: '800', fontSize: 15, letterSpacing: 1.2 },
  secondaryBtn: { padding: 12, alignItems: 'center' },
  secondaryBtnText: { color: COLORS.textDim, fontSize: 14 },
});
