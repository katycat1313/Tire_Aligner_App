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
  Switch,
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
  isLiveWindowSteady,
  CapturePhase,
} from '../utils/sensorUtils';
import {
  averageOrientations,
  WheelOrientation,
  computeFullAlignment,
  AlignmentResults,
  calculateCamber,
  normalizeAngle,
} from '../utils/alignmentMath';
import {
  diagnosePhonePosition,
  MeasurementExpectedPose,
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
import { TruckWheelMap, LevelBubbleGauge } from '../components/VisualAlignmentWidgets';
import { WheelPosition } from '../constants/adjustmentGuide';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'MeasurementFlow'>;
  route: RouteProp<RootStackParamList, 'MeasurementFlow'>;
};

type StepId =
  | 'rl_camber_toe'
  | 'rr_camber_toe'
  | 'fl_camber_toe'
  | 'fr_camber_toe'
  | 'fl_caster_left'
  | 'fl_caster_right'
  | 'fr_caster_left'
  | 'fr_caster_right';

interface Step {
  id: StepId;
  shortLabel: string;
  title: string;
  subtitle: string;
  instructions: string[];
  jigPosition: string;
  isLeftSide: boolean;
  expectedPose: MeasurementExpectedPose;
  casterNote?: string;
}

const STEPS: Step[] = [
  {
    id: 'rl_camber_toe',
    shortLabel: 'RL',
    title: 'Rear Left Wheel',
    subtitle: 'Camber & Toe Reference',
    jigPosition: '🚗\n↖ HERE',
    isLeftSide: true,
    expectedPose: 'wheel_upright',
    instructions: [
      'Clamp the jig firmly to the rear LEFT wheel rim.',
      'Place your phone in the jig tray, screen facing OUTWARD (away from truck), top edge UP.',
      'Hold the jig steady against the metal rim — do not press on the tire sidewall.',
      'Tap CAPTURE when the placement check turns green.',
    ],
  },
  {
    id: 'rr_camber_toe',
    shortLabel: 'RR',
    title: 'Rear Right Wheel',
    subtitle: 'Camber & Toe Reference',
    jigPosition: '🚗\n↗ HERE',
    isLeftSide: false,
    expectedPose: 'wheel_upright',
    instructions: [
      'Move to the rear RIGHT wheel.',
      'Clamp the jig firmly to the rear right wheel rim.',
      'Phone upright in tray, screen facing OUTWARD.',
      'Hold steady, then tap CAPTURE.',
    ],
  },
  {
    id: 'fl_camber_toe',
    shortLabel: 'FL',
    title: 'Front Left Wheel',
    subtitle: 'Camber & Toe',
    jigPosition: '🚗\n↙ HERE',
    isLeftSide: true,
    expectedPose: 'wheel_upright',
    instructions: [
      'Steering wheel must be CENTERED (straight ahead).',
      'Clamp the jig to the front LEFT wheel.',
      'Phone upright in tray, screen facing OUTWARD.',
      'Hold steady, tap CAPTURE.',
    ],
  },
  {
    id: 'fr_camber_toe',
    shortLabel: 'FR',
    title: 'Front Right Wheel',
    subtitle: 'Camber & Toe',
    jigPosition: '🚗\n↘ HERE',
    isLeftSide: false,
    expectedPose: 'wheel_upright',
    instructions: [
      'Keep steering wheel CENTERED.',
      'Move to front RIGHT wheel.',
      'Phone upright in tray, screen facing OUTWARD.',
      'Hold steady, tap CAPTURE.',
    ],
  },
  {
    id: 'fl_caster_left',
    shortLabel: 'FL-L',
    title: 'Front Left — Caster Step 1',
    subtitle: 'Steer LEFT (20° or full lock)',
    jigPosition: '↩️ STEER LEFT',
    isLeftSide: true,
    expectedPose: 'caster_steer_left',
    casterNote:
      'The app measures your actual steering sweep angle automatically — stop at 20° or turn to full lock.',
    instructions: [
      'Have your helper hold the jig on the front LEFT wheel.',
      'Turn the steering wheel LEFT (at least 20° or to full left lock) and hold.',
      'Keep the jig flat against the wheel rim face.',
      'Tap CAPTURE when the sweep angle turns green.',
    ],
  },
  {
    id: 'fl_caster_right',
    shortLabel: 'FL-R',
    title: 'Front Left — Caster Step 2',
    subtitle: 'Steer RIGHT (20° or full lock)',
    jigPosition: '↪️ STEER RIGHT',
    isLeftSide: true,
    expectedPose: 'caster_steer_right',
    instructions: [
      'Jig stays on front LEFT wheel.',
      'Turn the steering wheel RIGHT (at least 20° or to full right lock) and hold.',
      'Hold the jig firmly in the same position on the rim.',
      'Tap CAPTURE when the sweep angle turns green.',
    ],
  },
  {
    id: 'fr_caster_left',
    shortLabel: 'FR-L',
    title: 'Front Right — Caster Step 1',
    subtitle: 'Steer LEFT (20° or full lock)',
    jigPosition: '↩️ STEER LEFT',
    isLeftSide: false,
    expectedPose: 'caster_steer_left',
    instructions: [
      'Move jig to front RIGHT wheel.',
      'Turn the steering wheel LEFT (at least 20° or to full left lock) and hold.',
      'Hold the jig firmly against the wheel rim face.',
      'Tap CAPTURE when the sweep angle turns green.',
    ],
  },
  {
    id: 'fr_caster_right',
    shortLabel: 'FR-R',
    title: 'Front Right — Caster Step 2',
    subtitle: 'Steer RIGHT (20° or full lock)',
    jigPosition: '↪️ STEER RIGHT',
    isLeftSide: false,
    expectedPose: 'caster_steer_right',
    instructions: [
      'Jig stays on front RIGHT wheel.',
      'Turn the steering wheel RIGHT (at least 20° or to full right lock) and hold.',
      'Hold the jig firmly against the rim.',
      'Tap CAPTURE when the sweep angle turns green.',
    ],
  },
];

interface CapturedData {
  rl?: WheelOrientation;
  rr?: WheelOrientation;
  fl?: WheelOrientation;
  fr?: WheelOrientation;
  flCasterLeft?: WheelOrientation;
  flCasterRight?: WheelOrientation;
  frCasterLeft?: WheelOrientation;
  frCasterRight?: WheelOrientation;
}

const QUICK_STEP_INDEX: Record<WheelPosition, number> = {
  rearLeft: 0,
  rearRight: 1,
  frontLeft: 2,
  frontRight: 3,
};

export default function MeasurementFlowScreen({ navigation, route }: Props) {
  const {
    vehicleProfile,
    baseline = { alpha: 0, beta: 0, gamma: 0 },
    frameRailCenterlineHeading,
    quickWheel,
    initialStepIndex,
  } = route.params;

  const startIdx = quickWheel
    ? QUICK_STEP_INDEX[quickWheel]
    : initialStepIndex ?? 0;

  const [stepIndex, setStepIndex] = useState(startIdx);
  const [capturing, setCapturing] = useState(false);
  const [captureSubPhase, setCaptureSubPhase] = useState<CapturePhase>('sampling');
  const [progress, setProgress] = useState(0);
  const [captured, setCaptured] = useState<CapturedData>({});
  const [liveOrientation, setLiveOrientation] = useState<WheelOrientation | null>(null);
  const [autoCapture, setAutoCapture] = useState(false);
  const [isSteadyNow, setIsSteadyNow] = useState(false);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const progressAnim = useRef(new Animated.Value(0)).current;
  const liveWindowRef = useRef<WheelOrientation[]>([]);
  const steadySinceRef = useRef<number | null>(null);
  const capturingRef = useRef(false);
  const lastSpokenAlertRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const stepCooldownUntilRef = useRef<number>(0);

  const step = STEPS[stepIndex];
  const totalSteps = STEPS.length;

  const straightAlphaForStep =
    step.id === 'fl_caster_left' || step.id === 'fl_caster_right'
      ? captured.fl?.alpha
      : step.id === 'fr_caster_left' || step.id === 'fr_caster_right'
      ? captured.fr?.alpha
      : undefined;

  const diagnostic: PhonePositionDiagnostic = diagnosePhonePosition(
    liveOrientation,
    step.expectedPose,
    { straightWheelAlpha: straightAlphaForStep, baseline }
  );

  useEffect(() => {
    activateKeepAwakeAsync().catch(() => {});
    startSensor();
    loadVoiceSettings().then(setVoiceSettings);

    const sub = subscribeToLiveOrientation((o) => {
      setLiveOrientation(o);
      liveWindowRef.current = [...liveWindowRef.current.slice(-14), o];
      const check = isLiveWindowSteady(liveWindowRef.current);
      setIsSteadyNow(check.steady);
    });

    return () => {
      deactivateKeepAwake().catch(() => {});
      sub.remove();
      stopSensor();
      stopSpeaking();
    };
  }, []);

  // Announce each step automatically when stepping through
  useEffect(() => {
    liveWindowRef.current = [];
    steadySinceRef.current = null;
    stepCooldownUntilRef.current = Date.now() + 2500;
    if (voiceSettings.autoSpeakSteps && !capturing) {
      say(`${step.title}. ${step.instructions[0]} ${step.instructions[1]}`, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepIndex]);

  // Speak phone placement corrections when user holds/clamps phone incorrectly
  useEffect(() => {
    if (capturing || diagnostic.isValid || !voiceSettings.autoSpeakSteps) return;
    if (diagnostic.code === 'NO_GRAVITY') return;
    if (Date.now() < stepCooldownUntilRef.current) return;

    const now = Date.now();
    if (
      diagnostic.code !== lastSpokenAlertRef.current.code ||
      now - lastSpokenAlertRef.current.at > 9000
    ) {
      lastSpokenAlertRef.current = { code: diagnostic.code, at: now };
      say(diagnostic.spokenAlert, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diagnostic.code, capturing, voiceSettings.autoSpeakSteps]);

  // Hands-free Auto-Capture when steady & properly positioned
  useEffect(() => {
    if (!autoCapture || capturing || !diagnostic.isValid || !isSteadyNow) {
      steadySinceRef.current = null;
      return;
    }
    if (Date.now() < stepCooldownUntilRef.current) return;

    if (steadySinceRef.current == null) {
      steadySinceRef.current = Date.now();
      return;
    }
    if (Date.now() - steadySinceRef.current >= 900) {
      steadySinceRef.current = null;
      if (voiceSettings.autoSpeakSteps) {
        say('Steady. Capturing now.', true);
      }
      handleCapture(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCapture, capturing, diagnostic.isValid, isSteadyNow, liveOrientation]);

  async function say(text: string, fastDevice = false) {
    setIsSpeaking(true);
    try {
      await speakText(text, voiceSettings, { forceDeviceTts: fastDevice });
    } finally {
      setIsSpeaking(false);
    }
  }

  function saveStepReading(orientation: WheelOrientation): CapturedData {
    const newCaptured = { ...captured };
    switch (step.id) {
      case 'rl_camber_toe':
        newCaptured.rl = orientation;
        break;
      case 'rr_camber_toe':
        newCaptured.rr = orientation;
        break;
      case 'fl_camber_toe':
        newCaptured.fl = orientation;
        break;
      case 'fr_camber_toe':
        newCaptured.fr = orientation;
        break;
      case 'fl_caster_left':
        newCaptured.flCasterLeft = orientation;
        break;
      case 'fl_caster_right':
        newCaptured.flCasterRight = orientation;
        break;
      case 'fr_caster_left':
        newCaptured.frCasterLeft = orientation;
        break;
      case 'fr_caster_right':
        newCaptured.frCasterRight = orientation;
        break;
    }
    return newCaptured;
  }

  function advanceAfterCapture(newCaptured: CapturedData) {
    setCaptured(newCaptured);

    // If user jumped directly into Single-Wheel Quick Mode, open WheelDetail right away!
    if (quickWheel) {
      const orient =
        quickWheel === 'frontLeft'
          ? newCaptured.fl
          : quickWheel === 'frontRight'
          ? newCaptured.fr
          : quickWheel === 'rearLeft'
          ? newCaptured.rl
          : newCaptured.rr;
      if (orient) {
        const isLeft = quickWheel.includes('Left');
        const camber = calculateCamber(orient, baseline, isLeft);
        stopSpeaking();
        navigation.navigate('WheelDetail', {
          wheelKey: quickWheel,
          wheelData: { camber, toe: 0 },
          vehicleProfile,
          specs: vehicleProfile.specs,
          baseline,
          rawWheelOrientation: orient,
        });
        return;
      }
    }

    if (stepIndex === totalSteps - 1) {
      finalize(newCaptured);
    } else {
      setStepIndex(stepIndex + 1);
    }
  }

  async function handleCapture(skipSettle = false) {
    if (capturingRef.current) return;

    if (!diagnostic.isValid && diagnostic.severity === 'error') {
      if (voiceSettings.autoSpeakSteps) say(diagnostic.spokenAlert, true);
      Alert.alert(
        'Incorrect Phone Placement',
        `${diagnostic.headline}\n\n${diagnostic.fixInstruction}`
      );
      return;
    }

    capturingRef.current = true;
    setCapturing(true);
    setProgress(0);
    progressAnim.setValue(0);

    try {
      const result = await captureSamples((p, subPhase) => {
        setCaptureSubPhase(subPhase);
        setProgress(p);
        Animated.timing(progressAnim, {
          toValue: p,
          duration: 80,
          useNativeDriver: false,
        }).start();
      }, skipSettle);

      const measurement = averageOrientations(result.samples);
      capturingRef.current = false;
      setCapturing(false);

      if (measurement.quality.rating === 'poor') {
        if (voiceSettings.autoSpeakSteps) {
          say('Reading was unstable. Hold the jig steadier against the wheel rim and retake.', true);
        }
        Alert.alert(
          'Low Quality Reading',
          `${measurement.quality.message} (camber jitter ±${measurement.stdDevCamber.toFixed(
            2
          )}°, ${measurement.validSampleCount}/${measurement.sampleCount} samples kept).`,
          [
            { text: 'Retake', style: 'cancel' },
            {
              text: 'Keep Anyway',
              onPress: () => advanceAfterCapture(saveStepReading(measurement.orientation)),
            },
          ]
        );
        return;
      }

      if (voiceSettings.autoSpeakSteps) {
        const liveCamber = calculateCamber(measurement.orientation, baseline, step.isLeftSide);
        say(
          `${step.title} captured, ${measurement.quality.rating} quality. Camber ${liveCamber.toFixed(
            1
          )} degrees.`,
          true
        );
      }

      advanceAfterCapture(saveStepReading(measurement.orientation));
    } catch (e: any) {
      capturingRef.current = false;
      setCapturing(false);
      Alert.alert('Capture Failed', e.message);
    }
  }

  function finalize(data: CapturedData) {
    // Allow partial results if user skipped some steps, filling unmeasured wheels with baseline neutral
    const neutral = baseline;
    const rl = data.rl ?? neutral;
    const rr = data.rr ?? neutral;
    const fl = data.fl ?? rl;
    const fr = data.fr ?? rr;

    if (!data.rl && !data.rr && !data.fl && !data.fr) {
      Alert.alert('No Measurements Yet', 'Capture at least one wheel before viewing results.');
      return;
    }

    const results: AlignmentResults = computeFullAlignment(
      rl,
      rr,
      fl,
      fr,
      baseline,
      data.flCasterLeft,
      data.flCasterRight,
      data.frCasterLeft,
      data.frCasterRight,
      20,
      frameRailCenterlineHeading
    );

    stopSpeaking();
    navigation.navigate('Results', {
      results,
      vehicleProfile,
      baseline,
      rawOrientations: {
        frontLeft: fl,
        frontRight: fr,
        rearLeft: rl,
        rearRight: rr,
      },
    });
  }

  function handleVoiceAction(action: VoiceAppAction) {
    switch (action.type) {
      case 'CAPTURE':
        handleCapture(false);
        break;
      case 'NEXT_STEP':
      case 'SKIP_STEP':
        if (stepIndex < totalSteps - 1) setStepIndex(stepIndex + 1);
        else finalize(captured);
        break;
      case 'PREV_STEP':
        if (stepIndex > 0) setStepIndex(stepIndex - 1);
        break;
      case 'REPEAT_STEP':
        say(`${step.title}. ${step.instructions.join(' ')}`, true);
        break;
      case 'FINISH_MEASUREMENT':
        finalize(captured);
        break;
      case 'TOGGLE_AUTO_CAPTURE':
        setAutoCapture((prev) => !prev);
        break;
      case 'NAVIGATE_SETUP':
        stopSpeaking();
        navigation.navigate('VehicleSetup', { vehicleProfile });
        break;
      case 'NAVIGATE_CALIBRATION':
        stopSpeaking();
        navigation.navigate('Calibration', { vehicleProfile });
        break;
      case 'NAVIGATE_QUICK_WHEEL':
        setStepIndex(QUICK_STEP_INDEX[action.wheel]);
        break;
      default:
        break;
    }
  }

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  const liveCamber = liveOrientation
    ? calculateCamber(liveOrientation, baseline, step.isLeftSide)
    : null;
  const liveSteerDelta =
    liveOrientation && straightAlphaForStep != null
      ? normalizeAngle(liveOrientation.alpha - straightAlphaForStep)
      : null;

  const diagColor =
    diagnostic.severity === 'error'
      ? COLORS.bad
      : diagnostic.severity === 'warning'
      ? COLORS.warning
      : COLORS.good;
  const diagBg =
    diagnostic.severity === 'error'
      ? COLORS.badBg
      : diagnostic.severity === 'warning'
      ? COLORS.warningBg
      : COLORS.goodBg;

  return (
    <SafeAreaView style={styles.container}>
      {/* Progress bar & nonlinear step jump strip */}
      <View style={styles.progressHeader}>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${(stepIndex / totalSteps) * 100}%` }]} />
        </View>
        <Text style={styles.progressText}>
          {stepIndex + 1} / {totalSteps}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.jumpStrip}
        contentContainerStyle={styles.jumpStripContent}
      >
        {STEPS.map((s, idx) => {
          const isDone =
            (s.id === 'rl_camber_toe' && Boolean(captured.rl)) ||
            (s.id === 'rr_camber_toe' && Boolean(captured.rr)) ||
            (s.id === 'fl_camber_toe' && Boolean(captured.fl)) ||
            (s.id === 'fr_camber_toe' && Boolean(captured.fr)) ||
            (s.id === 'fl_caster_left' && Boolean(captured.flCasterLeft)) ||
            (s.id === 'fl_caster_right' && Boolean(captured.flCasterRight)) ||
            (s.id === 'fr_caster_left' && Boolean(captured.frCasterLeft)) ||
            (s.id === 'fr_caster_right' && Boolean(captured.frCasterRight));
          const active = idx === stepIndex;
          return (
            <TouchableOpacity
              key={s.id}
              style={[
                styles.jumpChip,
                isDone && styles.jumpChipDone,
                active && styles.jumpChipActive,
              ]}
              onPress={() => !capturing && setStepIndex(idx)}
            >
              <Text
                style={[
                  styles.jumpChipText,
                  (active || isDone) && { color: '#fff' },
                ]}
              >
                {isDone ? `✓ ${s.shortLabel}` : s.shortLabel}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.scroll}>
        {step.casterNote && (
          <View style={styles.noteCard}>
            <Text style={styles.noteText}>ℹ️ {step.casterNote}</Text>
          </View>
        )}

        <Text style={styles.stepTitle}>{step.title}</Text>
        <Text style={styles.stepSubtitle}>{step.subtitle}</Text>

        {/* Visual Top-Down Truck Wheel Map */}
        <TruckWheelMap
          activeWheel={
            step.id.startsWith('rl')
              ? 'rearLeft'
              : step.id.startsWith('rr')
              ? 'rearRight'
              : step.id.startsWith('fl')
              ? 'frontLeft'
              : 'frontRight'
          }
          steerDeg={
            liveSteerDelta != null
              ? liveSteerDelta
              : step.expectedPose === 'caster_steer_left'
              ? -24
              : step.expectedPose === 'caster_steer_right'
              ? 24
              : 0
          }
          statuses={{
            rearLeft: captured.rl ? 'done' : step.id.startsWith('rl') ? 'active' : 'idle',
            rearRight: captured.rr ? 'done' : step.id.startsWith('rr') ? 'active' : 'idle',
            frontLeft:
              captured.fl && captured.flCasterLeft && captured.flCasterRight
                ? 'done'
                : step.id.startsWith('fl')
                ? 'active'
                : 'idle',
            frontRight:
              captured.fr && captured.frCasterLeft && captured.frCasterRight
                ? 'done'
                : step.id.startsWith('fr')
                ? 'active'
                : 'idle',
          }}
        />

        {/* Live Phone Placement Diagnostic Card */}
        <View style={[styles.diagCard, { backgroundColor: diagBg, borderLeftColor: diagColor }]}>
          <Text style={[styles.diagHeadline, { color: diagColor }]}>
            {diagnostic.isValid ? '✓ ' : '⚠️ '}
            {diagnostic.headline}
          </Text>
          <Text style={styles.diagInstruction}>{diagnostic.fixInstruction}</Text>
        </View>

        {/* Visual Spirit Level + Live Sensor Readout */}
        {liveOrientation && (
          <>
            <LevelBubbleGauge
              xDeg={diagnostic.metrics.inPlaneTiltDeg}
              yDeg={liveCamber ?? 0}
              maxRangeDeg={18}
              goodThresholdDeg={6}
              title="JIG ALIGNMENT BULLSEYE"
              xLabel="Jig Clocking"
              yLabel="Camber Tilt"
              isValid={diagnostic.isValid}
            />
            <View style={styles.liveCard}>
            <View style={styles.liveMetric}>
              <Text style={styles.liveMetricLabel}>LIVE CAMBER</Text>
              <Text style={styles.liveMetricVal}>
                {liveCamber != null ? `${liveCamber >= 0 ? '+' : ''}${liveCamber.toFixed(2)}°` : '--'}
              </Text>
            </View>
            {liveSteerDelta != null ? (
              <View style={styles.liveMetric}>
                <Text style={styles.liveMetricLabel}>STEER SWEEP</Text>
                <Text
                  style={[
                    styles.liveMetricVal,
                    { color: Math.abs(liveSteerDelta) >= 18 ? COLORS.good : COLORS.warning },
                  ]}
                >
                  {Math.abs(liveSteerDelta).toFixed(1)}° {liveSteerDelta < 0 ? 'L' : 'R'}
                </Text>
              </View>
            ) : (
              <View style={styles.liveMetric}>
                <Text style={styles.liveMetricLabel}>JIG CLOCK</Text>
                <Text style={styles.liveMetricVal}>
                  {diagnostic.metrics.inPlaneTiltDeg.toFixed(1)}°
                </Text>
              </View>
            )}
            <View style={styles.liveMetric}>
              <Text style={styles.liveMetricLabel}>STABILITY</Text>
              <Text
                style={[
                  styles.liveMetricVal,
                  { color: isSteadyNow ? COLORS.good : COLORS.warning },
                ]}
              >
                {isSteadyNow ? 'STEADY' : 'MOVING'}
              </Text>
            </View>
          </View>
          </>
        )}

        {/* Hands-Free Auto-Capture Toggle */}
        <View style={styles.autoRow}>
          <View style={styles.flex1}>
            <Text style={styles.autoTitle}>Hands-Free Auto-Capture</Text>
            <Text style={styles.autoDesc}>
              Captures automatically when placement is valid and held steady
            </Text>
          </View>
          <Switch value={autoCapture} onValueChange={setAutoCapture} />
        </View>

        <View style={styles.instructionsCard}>
          {step.instructions.map((inst, i) => (
            <View key={i} style={styles.instRow}>
              <View style={styles.instNum}>
                <Text style={styles.instNumText}>{i + 1}</Text>
              </View>
              <Text style={styles.instText}>{inst}</Text>
            </View>
          ))}
        </View>

        {capturing && (
          <View style={styles.captureCard}>
            <Text style={styles.captureLabel}>
              {captureSubPhase === 'settling'
                ? 'Settling tap vibration…'
                : `Sampling… ${Math.round(progress * 100)}%`}
            </Text>
            <View style={styles.captureTrack}>
              <Animated.View style={[styles.captureFill, { width: progressWidth }]} />
            </View>
            <Text style={styles.captureHint}>Hold the jig steady against the rim!</Text>
          </View>
        )}

        <View style={styles.btnRow}>
          {!capturing && (
            <>
              <TouchableOpacity style={styles.captureBtn} onPress={() => handleCapture(false)}>
                <Text style={styles.captureBtnText}>
                  {quickWheel
                    ? '⬡  CAPTURE & OPEN LIVE FIX'
                    : stepIndex === totalSteps - 1
                    ? '⬡  CAPTURE & FINISH'
                    : '⬡  CAPTURE'}
                </Text>
              </TouchableOpacity>

              <View style={styles.skipRow}>
                {stepIndex > 0 && (
                  <TouchableOpacity
                    style={styles.smallBtn}
                    onPress={() => setStepIndex(stepIndex - 1)}
                  >
                    <Text style={styles.backBtnText}>← Back</Text>
                  </TouchableOpacity>
                )}
                {stepIndex < totalSteps - 1 && (
                  <TouchableOpacity
                    style={styles.smallBtn}
                    onPress={() => setStepIndex(stepIndex + 1)}
                  >
                    <Text style={styles.backBtnText}>Skip Step →</Text>
                  </TouchableOpacity>
                )}
                {(captured.rl || captured.rr || captured.fl || captured.fr) && (
                  <TouchableOpacity
                    style={styles.smallBtn}
                    onPress={() => finalize(captured)}
                  >
                    <Text style={[styles.backBtnText, { color: COLORS.accent }]}>
                      Finish Now →
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </>
          )}
        </View>
      </ScrollView>

      <VoiceDockBar
        context={{
          screen: 'measurement',
          stepTitle: step.title,
          stepSubtitle: step.subtitle,
          stepInstructions: step.instructions,
          vehicleProfile,
          baseline,
          phoneDiagnostic: diagnostic,
          liveWheelAngles: {
            camberDeg: liveCamber ?? undefined,
            toeDeltaDeg: liveSteerDelta ?? undefined,
          },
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

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 12,
  },
  progressTrack: {
    flex: 1,
    height: 6,
    backgroundColor: COLORS.border,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: COLORS.accent, borderRadius: 3 },
  progressText: { color: COLORS.textDim, fontSize: 12, fontFamily: FONTS.mono, minWidth: 40 },
  jumpStrip: { maxHeight: 42 },
  jumpStripContent: { paddingHorizontal: 16, gap: 8, alignItems: 'center' },
  jumpChip: {
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  jumpChipDone: { backgroundColor: '#1b4f33', borderColor: COLORS.good },
  jumpChipActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  jumpChipText: { color: COLORS.textDim, fontSize: 11, fontFamily: FONTS.mono, fontWeight: '700' },
  skipRow: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 4 },
  smallBtn: { padding: 10 },
  scroll: { padding: 20, gap: 14 },
  noteCard: {
    backgroundColor: COLORS.infoBg,
    borderRadius: 10,
    padding: 12,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.info,
  },
  noteText: { color: COLORS.info, fontSize: 13, lineHeight: 18 },
  stepTitle: { fontSize: 25, fontWeight: '800', color: COLORS.text },
  stepSubtitle: { fontSize: 13, color: COLORS.accent, fontFamily: FONTS.mono },
  diagCard: {
    borderRadius: 12,
    padding: 14,
    borderLeftWidth: 4,
    gap: 4,
  },
  diagHeadline: { fontSize: 14, fontWeight: '800' },
  diagInstruction: { color: COLORS.text, fontSize: 13, lineHeight: 18 },
  liveCard: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    justifyContent: 'space-between',
  },
  liveMetric: { alignItems: 'center', flex: 1, gap: 4 },
  liveMetricLabel: { fontSize: 10, color: COLORS.textDim, fontWeight: '700', letterSpacing: 1 },
  liveMetricVal: { fontSize: 16, color: COLORS.text, fontFamily: FONTS.mono, fontWeight: '800' },
  autoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 12,
    gap: 12,
  },
  flex1: { flex: 1, gap: 2 },
  autoTitle: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  autoDesc: { color: COLORS.textDim, fontSize: 11 },
  instructionsCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  instRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  instNum: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  instNumText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  instText: { flex: 1, color: COLORS.text, fontSize: 14, lineHeight: 20 },
  captureCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 12,
    alignItems: 'center',
  },
  captureLabel: { color: COLORS.text, fontSize: 17, fontWeight: '700' },
  captureTrack: {
    width: '100%',
    height: 10,
    backgroundColor: COLORS.border,
    borderRadius: 5,
    overflow: 'hidden',
  },
  captureFill: { height: '100%', backgroundColor: COLORS.accent, borderRadius: 5 },
  captureHint: { color: COLORS.textDim, fontSize: 12, fontStyle: 'italic' },
  btnRow: { gap: 10 },
  captureBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
  },
  captureBtnText: { color: '#fff', fontWeight: '800', fontSize: 16, letterSpacing: 1 },
  backBtn: { padding: 12, alignItems: 'center' },
  backBtnText: { color: COLORS.textDim, fontSize: 14 },
});
