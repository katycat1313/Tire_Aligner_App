import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList } from '../../App';
import {
  AlignmentResults,
  calculateTapeMeasureTotalToeDeg,
} from '../utils/alignmentMath';
import {
  getTireOuterDiameterInches,
  degreesToLinearInches,
  degreesToLinearMM,
} from '../constants/vehicleSpecs';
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
import { TruckWheelMap } from '../components/VisualAlignmentWidgets';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Results'>;
  route: RouteProp<RootStackParamList, 'Results'>;
};

type WheelKey = 'frontLeft' | 'frontRight' | 'rearLeft' | 'rearRight';

const WHEEL_LABELS: Record<WheelKey, string> = {
  frontLeft: 'Front Left',
  frontRight: 'Front Right',
  rearLeft: 'Rear Left',
  rearRight: 'Rear Right',
};

export default function ResultsScreen({ navigation, route }: Props) {
  const { results, vehicleProfile, baseline, rawOrientations } = route.params;
  const specs = vehicleProfile.specs;
  const tireDiaInches = getTireOuterDiameterInches(vehicleProfile);

  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [tapeFrontIn, setTapeFrontIn] = useState('');
  const [tapeRearIn, setTapeRearIn] = useState('');

  const tapeFrontNum = parseFloat(tapeFrontIn);
  const tapeRearNum = parseFloat(tapeRearIn);
  const tapeTotalToeDeg =
    !Number.isNaN(tapeFrontNum) && !Number.isNaN(tapeRearNum)
      ? calculateTapeMeasureTotalToeDeg(tapeFrontNum, tapeRearNum, tireDiaInches)
      : null;

  const allWheels: WheelKey[] = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'];

  useEffect(() => {
    loadVoiceSettings().then((s) => {
      setVoiceSettings(s);
      if (s.autoSpeakSteps) {
        readDiagnosisSummary(s);
      }
    });
    return () => {
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function getStatus(value: number, target: number, tolerance: number): 'good' | 'warning' | 'bad' {
    const diff = Math.abs(value - target);
    if (diff <= tolerance) return 'good';
    if (diff <= tolerance * 1.75) return 'warning';
    return 'bad';
  }

  function overallStatus(): 'good' | 'warning' | 'bad' {
    const statuses: string[] = [];
    for (const key of allWheels) {
      const data = results[key];
      const isFront = key.includes('front');
      const toeSpec = isFront ? specs.frontToePerWheel : specs.rearToePerWheel;
      const camberSpec = isFront ? specs.frontCamber : specs.rearCamber;
      statuses.push(getStatus(data.toe, toeSpec.target, toeSpec.tolerance));
      statuses.push(getStatus(data.camber, camberSpec.target, camberSpec.tolerance));
      if (data.caster != null) {
        statuses.push(getStatus(data.caster, specs.frontCaster.target, specs.frontCaster.tolerance));
      }
    }
    if (statuses.includes('bad')) return 'bad';
    if (statuses.includes('warning')) return 'warning';
    return 'good';
  }

  function buildSpokenSummary(): string {
    const badWheels: string[] = [];
    for (const key of allWheels) {
      const d = results[key];
      const isFront = key.includes('front');
      const toeS = getStatus(
        d.toe,
        isFront ? specs.frontToePerWheel.target : specs.rearToePerWheel.target,
        isFront ? specs.frontToePerWheel.tolerance : specs.rearToePerWheel.tolerance
      );
      const camS = getStatus(
        d.camber,
        isFront ? specs.frontCamber.target : specs.rearCamber.target,
        isFront ? specs.frontCamber.tolerance : specs.rearCamber.tolerance
      );
      if (toeS !== 'good' || camS !== 'good') {
        badWheels.push(WHEEL_LABELS[key]);
      }
    }

    if (badWheels.length === 0) {
      return `All four wheels are in spec. Front total toe is ${results.frontTotalToe.toFixed(
        2
      )} degrees, and cross camber is ${results.frontCrossCamber.toFixed(2)} degrees.`;
    }
    return `Alignment needs adjustment on ${badWheels.join(', ')}. Front total toe is ${results.frontTotalToe.toFixed(
      2
    )} degrees. Tap any wheel or ask me how to fix it first.`;
  }

  async function readDiagnosisSummary(settingsOverride?: VoiceSettings) {
    setIsSpeaking(true);
    try {
      await speakText(buildSpokenSummary(), settingsOverride ?? voiceSettings);
    } finally {
      setIsSpeaking(false);
    }
  }

  function openWheel(key: WheelKey) {
    stopSpeaking();
    navigation.navigate('WheelDetail', {
      wheelKey: key,
      wheelData: results[key],
      vehicleProfile,
      specs,
      baseline,
      rawWheelOrientation: rawOrientations?.[key],
    });
  }

  function handleVoiceAction(action: VoiceAppAction) {
    if (action.type === 'OPEN_FIX') {
      openWheel(action.wheel);
    } else if (action.type === 'REPEAT_STEP') {
      readDiagnosisSummary();
    } else if (action.type === 'NAVIGATE_SETUP') {
      stopSpeaking();
      navigation.navigate('VehicleSetup', { vehicleProfile });
    } else if (action.type === 'NAVIGATE_CALIBRATION') {
      stopSpeaking();
      navigation.navigate('Calibration', { vehicleProfile });
    } else if (action.type === 'NAVIGATE_QUICK_WHEEL') {
      stopSpeaking();
      navigation.navigate('MeasurementFlow', {
        vehicleProfile,
        baseline,
        quickWheel: action.wheel,
      });
    }
  }

  const overall = overallStatus();
  const overallConfig = {
    good: { color: COLORS.good, bg: COLORS.goodBg, emoji: '✓', label: 'IN SPEC' },
    warning: { color: COLORS.warning, bg: COLORS.warningBg, emoji: '!', label: 'CLOSE TO LIMIT' },
    bad: { color: COLORS.bad, bg: COLORS.badBg, emoji: '✕', label: 'NEEDS ADJUSTMENT' },
  }[overall];

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.heading}>Alignment Results</Text>
        <Text style={styles.subheading}>
          {specs.name} • {tireDiaInches.toFixed(1)}&quot; Tire OD
        </Text>

        {/* Overall status banner */}
        <View style={[styles.statusBanner, { backgroundColor: overallConfig.bg }]}>
          <Text style={[styles.statusEmoji, { color: overallConfig.color }]}>{overallConfig.emoji}</Text>
          <View style={styles.flex1}>
            <Text style={[styles.statusLabel, { color: overallConfig.color }]}>{overallConfig.label}</Text>
            <Text style={styles.statusSub}>Tap Talk to Mechanic to walk through any fix hands-free</Text>
          </View>
          <TouchableOpacity style={styles.speakSummaryBtn} onPress={() => readDiagnosisSummary()}>
            <Text style={styles.speakSummaryText}>🔊 Read</Text>
          </TouchableOpacity>
        </View>

        {/* Visual 4-Wheel Status Map */}
        <TruckWheelMap
          statuses={{
            frontLeft:
              getStatus(results.frontLeft.toe, specs.frontToePerWheel.target, specs.frontToePerWheel.tolerance) === 'good' &&
              getStatus(results.frontLeft.camber, specs.frontCamber.target, specs.frontCamber.tolerance) === 'good'
                ? 'good'
                : 'bad',
            frontRight:
              getStatus(results.frontRight.toe, specs.frontToePerWheel.target, specs.frontToePerWheel.tolerance) === 'good' &&
              getStatus(results.frontRight.camber, specs.frontCamber.target, specs.frontCamber.tolerance) === 'good'
                ? 'good'
                : 'bad',
            rearLeft:
              getStatus(results.rearLeft.toe, specs.rearToePerWheel.target, specs.rearToePerWheel.tolerance) === 'good' &&
              getStatus(results.rearLeft.camber, specs.rearCamber.target, specs.rearCamber.tolerance) === 'good'
                ? 'good'
                : 'bad',
            rearRight:
              getStatus(results.rearRight.toe, specs.rearToePerWheel.target, specs.rearToePerWheel.tolerance) === 'good' &&
              getStatus(results.rearRight.camber, specs.rearCamber.target, specs.rearCamber.tolerance) === 'good'
                ? 'good'
                : 'bad',
          }}
          labels={{
            frontLeft: `${results.frontLeft.toe.toFixed(2)}°T\n${results.frontLeft.camber.toFixed(1)}°C`,
            frontRight: `${results.frontRight.toe.toFixed(2)}°T\n${results.frontRight.camber.toFixed(1)}°C`,
            rearLeft: `${results.rearLeft.toe.toFixed(2)}°T\n${results.rearLeft.camber.toFixed(1)}°C`,
            rearRight: `${results.rearRight.toe.toFixed(2)}°T\n${results.rearRight.camber.toFixed(1)}°C`,
          }}
        />

        {/* Axle Cross-Metrics Card */}
        <View style={styles.summaryCard}>
          <Text style={styles.summaryTitle}>AXLE & PULL DIAGNOSTICS</Text>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Front Total Toe</Text>
            <Text style={styles.summaryVal}>
              {results.frontTotalToe >= 0 ? '+' : ''}
              {results.frontTotalToe.toFixed(2)}° (
              {degreesToLinearInches(results.frontTotalToe, tireDiaInches).toFixed(2)}&quot;)
            </Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Front Cross-Camber (L − R)</Text>
            <Text
              style={[
                styles.summaryVal,
                Math.abs(results.frontCrossCamber) > 0.5 ? { color: COLORS.warning } : null,
              ]}
            >
              {results.frontCrossCamber >= 0 ? '+' : ''}
              {results.frontCrossCamber.toFixed(2)}°
            </Text>
          </View>
          {results.frontCrossCaster != null && (
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Front Cross-Caster (L − R)</Text>
              <Text
                style={[
                  styles.summaryVal,
                  Math.abs(results.frontCrossCaster) > 0.6 ? { color: COLORS.warning } : null,
                ]}
              >
                {results.frontCrossCaster >= 0 ? '+' : ''}
                {results.frontCrossCaster.toFixed(2)}°
              </Text>
            </View>
          )}
        </View>

        {/* Thrust Angle Card */}
        <ThrustAngleCard
          thrustAngle={results.thrustAngle}
          hasCenterlineRef={results.hasCenterlineRef}
        />

        {/* Optional Tape-Measure Toe Cross-Check */}
        <View style={styles.summaryCard}>
          <Text style={styles.summaryTitle}>TAPE-MEASURE TOE CROSS-CHECK (OPTIONAL)</Text>
          <Text style={styles.tapeHint}>
            Measure across the front vs rear tread of your front tires (bypasses any magnetic rotor interference):
          </Text>
          <View style={styles.tapeRow}>
            <View style={styles.flex1}>
              <Text style={styles.tapeLabel}>Front Edge (in)</Text>
              <TextInput
                style={styles.tapeInput}
                keyboardType="decimal-pad"
                value={tapeFrontIn}
                onChangeText={setTapeFrontIn}
                placeholder="e.g. 68.125"
                placeholderTextColor={COLORS.textDim}
              />
            </View>
            <View style={styles.flex1}>
              <Text style={styles.tapeLabel}>Rear Edge (in)</Text>
              <TextInput
                style={styles.tapeInput}
                keyboardType="decimal-pad"
                value={tapeRearIn}
                onChangeText={setTapeRearIn}
                placeholder="e.g. 68.250"
                placeholderTextColor={COLORS.textDim}
              />
            </View>
          </View>
          {tapeTotalToeDeg != null && (
            <Text style={styles.tapeResult}>
              Tape-Measure Total Front Toe: {tapeTotalToeDeg >= 0 ? '+' : ''}
              {tapeTotalToeDeg.toFixed(2)}° ({(tapeRearNum - tapeFrontNum).toFixed(3)}&quot;{' '}
              {tapeTotalToeDeg >= 0 ? 'toe-in' : 'toe-out'})
            </Text>
          )}
        </View>

        {allWheels.map((key) => {
          const data = results[key];
          const isFront = key.includes('front');
          const toeSpec = isFront ? specs.frontToePerWheel : specs.rearToePerWheel;
          const camberSpec = isFront ? specs.frontCamber : specs.rearCamber;

          const toeStatus = getStatus(data.toe, toeSpec.target, toeSpec.tolerance);
          const camberStatus = getStatus(data.camber, camberSpec.target, camberSpec.tolerance);
          const casterStatus =
            data.caster != null
              ? getStatus(data.caster, specs.frontCaster.target, specs.frontCaster.tolerance)
              : null;

          const hasIssue =
            toeStatus !== 'good' ||
            camberStatus !== 'good' ||
            casterStatus === 'bad' ||
            casterStatus === 'warning';

          return (
            <View key={key} style={styles.wheelCard}>
              <View style={styles.wheelHeader}>
                <Text style={styles.wheelTitle}>{WHEEL_LABELS[key]}</Text>
                <TouchableOpacity
                  style={hasIssue ? styles.fixBtn : styles.okFixBtn}
                  onPress={() => openWheel(key)}
                >
                  <Text style={hasIssue ? styles.fixBtnText : styles.okFixBtnText}>
                    {hasIssue ? 'FIX →' : '✓ INSPECT'}
                  </Text>
                </TouchableOpacity>
              </View>

              <MeasRow
                label="Toe"
                value={data.toe}
                target={toeSpec.target}
                status={toeStatus}
                linearLabel={`${degreesToLinearInches(data.toe, tireDiaInches).toFixed(3)}" / ${degreesToLinearMM(
                  data.toe,
                  tireDiaInches
                ).toFixed(1)}mm`}
              />
              <MeasRow
                label="Camber"
                value={data.camber}
                target={camberSpec.target}
                status={camberStatus}
              />
              {data.caster != null && casterStatus != null && (
                <MeasRow
                  label={
                    data.casterUsedMeasuredSweep
                      ? `Caster (${data.measuredSweepLeftDeg?.toFixed(0)}°/${data.measuredSweepRightDeg?.toFixed(0)}° sweep)`
                      : 'Caster'
                  }
                  value={data.caster}
                  target={specs.frontCaster.target}
                  status={casterStatus}
                />
              )}
            </View>
          );
        })}

        {specs.notes.length > 0 && (
          <View style={styles.notesCard}>
            <Text style={styles.notesTitle}>NOTES FOR YOUR SETUP</Text>
            {specs.notes.map((note, i) => (
              <Text key={i} style={styles.noteText}>
                • {note}
              </Text>
            ))}
          </View>
        )}

        <TouchableOpacity style={styles.restartBtn} onPress={() => navigation.navigate('Welcome')}>
          <Text style={styles.restartBtnText}>Start New Session</Text>
        </TouchableOpacity>
      </ScrollView>

      <VoiceDockBar
        context={{
          screen: 'results',
          vehicleProfile,
          baseline,
          results,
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

interface MeasRowProps {
  label: string;
  value: number;
  target: number;
  status: 'good' | 'warning' | 'bad';
  linearLabel?: string;
}

function ThrustAngleCard({
  thrustAngle,
  hasCenterlineRef,
}: {
  thrustAngle: number;
  hasCenterlineRef: boolean;
}) {
  const abs = Math.abs(thrustAngle);
  const status: 'good' | 'warning' | 'bad' =
    abs <= 0.25 ? 'good' : abs <= 0.5 ? 'warning' : 'bad';
  const color = { good: COLORS.good, warning: COLORS.warning, bad: COLORS.bad }[status];
  const bgColor = { good: COLORS.goodBg, warning: COLORS.warningBg, bad: COLORS.badBg }[status];

  const direction = !hasCenterlineRef
    ? 'No frame-rail reference captured'
    : thrustAngle === 0
    ? 'Centered'
    : thrustAngle > 0
    ? `${abs.toFixed(2)}° right of centerline`
    : `${abs.toFixed(2)}° left of centerline`;

  const statusText = !hasCenterlineRef
    ? 'Capture Frame Rail during Calibration for exact thrust angle'
    : {
        good: 'Within spec — no dog-tracking',
        warning: 'Marginal — monitor tire wear',
        bad: 'Out of spec — vehicle will dog-track',
      }[status];

  const MAX_RANGE = 2.0;
  const needlePercent = Math.min(Math.max((thrustAngle + MAX_RANGE) / (MAX_RANGE * 2), 0), 1);

  return (
    <View style={[thrustStyles.card, { borderColor: hasCenterlineRef ? color : COLORS.border }]}>
      <View style={thrustStyles.header}>
        <Text style={thrustStyles.title}>THRUST ANGLE</Text>
        <View style={[thrustStyles.badge, { backgroundColor: bgColor }]}>
          <Text style={[thrustStyles.badgeText, { color }]}>
            {!hasCenterlineRef
              ? 'NO FRAME REF'
              : status === 'good'
              ? '✓ GOOD'
              : status === 'warning'
              ? '! MARGINAL'
              : '✕ OUT OF SPEC'}
          </Text>
        </View>
      </View>

      <View style={thrustStyles.gaugeContainer}>
        <View style={thrustStyles.gaugeTrack}>
          <View style={[thrustStyles.gaugeZone, { flex: 1, backgroundColor: COLORS.badBg }]} />
          <View style={[thrustStyles.gaugeZone, { flex: 0.5, backgroundColor: COLORS.warningBg }]} />
          <View style={[thrustStyles.gaugeZone, { flex: 1, backgroundColor: COLORS.goodBg }]} />
          <View style={[thrustStyles.gaugeZone, { flex: 0.5, backgroundColor: COLORS.warningBg }]} />
          <View style={[thrustStyles.gaugeZone, { flex: 1, backgroundColor: COLORS.badBg }]} />
        </View>
        <View style={thrustStyles.centerLine} />
        <View
          style={[
            thrustStyles.needle,
            { left: `${needlePercent * 100}%`, backgroundColor: color },
          ]}
        />
        <View style={thrustStyles.gaugeLabels}>
          <Text style={thrustStyles.gaugeLabel}>-2°</Text>
          <Text style={thrustStyles.gaugeLabel}>-0.5°</Text>
          <Text style={[thrustStyles.gaugeLabelCenter, { color }]}>0°</Text>
          <Text style={thrustStyles.gaugeLabel}>+0.5°</Text>
          <Text style={thrustStyles.gaugeLabel}>+2°</Text>
        </View>
      </View>

      <Text style={[thrustStyles.value, { color }]}>
        {hasCenterlineRef ? `${thrustAngle >= 0 ? '+' : ''}${thrustAngle.toFixed(2)}°` : '--'}
      </Text>
      <Text style={thrustStyles.direction}>{direction}</Text>
      <Text style={[thrustStyles.statusText, { color }]}>{statusText}</Text>

      {hasCenterlineRef && status !== 'good' && (
        <View style={thrustStyles.fixNote}>
          <Text style={thrustStyles.fixNoteTitle}>HOW TO FIX THRUST ANGLE</Text>
          <Text style={thrustStyles.fixNoteText}>
            Thrust angle is corrected by adjusting rear toe.{' '}
            {thrustAngle > 0
              ? 'The rear axle is pushing right — toe-in the rear left wheel or toe-out the rear right wheel slightly.'
              : 'The rear axle is pushing left — toe-in the rear right wheel or toe-out the rear left wheel slightly.'}
          </Text>
        </View>
      )}
    </View>
  );
}

const thrustStyles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 10,
    borderWidth: 1,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 11, fontWeight: '700', color: COLORS.textDim, letterSpacing: 2 },
  badge: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  gaugeContainer: { position: 'relative', height: 40, justifyContent: 'center' },
  gaugeTrack: { flexDirection: 'row', height: 16, borderRadius: 8, overflow: 'hidden' },
  gaugeZone: { height: '100%' },
  centerLine: {
    position: 'absolute',
    left: '50%',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: COLORS.textDim,
    opacity: 0.5,
  },
  needle: {
    position: 'absolute',
    width: 4,
    height: 24,
    borderRadius: 2,
    top: -4,
    marginLeft: -2,
  },
  gaugeLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  gaugeLabel: { color: COLORS.textDim, fontSize: 9, fontFamily: FONTS.mono },
  gaugeLabelCenter: { fontSize: 9, fontFamily: FONTS.mono, fontWeight: '700' },
  value: { fontSize: 30, fontFamily: FONTS.mono, fontWeight: '800', textAlign: 'center' },
  direction: { color: COLORS.textDim, fontSize: 13, textAlign: 'center' },
  statusText: { fontSize: 13, fontWeight: '700', textAlign: 'center' },
  fixNote: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    padding: 12,
    gap: 6,
    marginTop: 4,
  },
  fixNoteTitle: { fontSize: 10, fontWeight: '700', color: COLORS.textDim, letterSpacing: 1.5 },
  fixNoteText: { color: COLORS.textDim, fontSize: 13, lineHeight: 19 },
});

function MeasRow({ label, value, target, status, linearLabel }: MeasRowProps) {
  const color = { good: COLORS.good, warning: COLORS.warning, bad: COLORS.bad }[status];
  const error = value - target;

  return (
    <View style={styles.measRow}>
      <View>
        <Text style={styles.measLabel}>{label}</Text>
        {linearLabel && <Text style={styles.linearLabel}>{linearLabel}</Text>}
      </View>
      <View style={styles.measRight}>
        <Text style={[styles.measValue, { color }]}>{value.toFixed(2)}°</Text>
        <Text style={styles.measTarget}>
          target {target.toFixed(2)}° ({error >= 0 ? '+' : ''}
          {error.toFixed(2)}°)
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { padding: 20, gap: 14 },
  heading: { fontSize: 26, fontWeight: '800', color: COLORS.text },
  subheading: { fontSize: 12, color: COLORS.accent, fontFamily: FONTS.mono },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    padding: 14,
    gap: 12,
  },
  flex1: { flex: 1 },
  statusEmoji: { fontSize: 28, fontWeight: '800' },
  statusLabel: { fontSize: 18, fontWeight: '800', letterSpacing: 1 },
  statusSub: { fontSize: 11, color: COLORS.textDim, marginTop: 2 },
  speakSummaryBtn: {
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  speakSummaryText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  summaryCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 8,
  },
  summaryTitle: { fontSize: 11, fontWeight: '700', color: COLORS.textDim, letterSpacing: 1.5 },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  summaryLabel: { color: COLORS.textDim, fontSize: 13 },
  summaryVal: { color: COLORS.text, fontSize: 14, fontFamily: FONTS.mono, fontWeight: '700' },
  tapeHint: { color: COLORS.textDim, fontSize: 12, lineHeight: 17 },
  tapeRow: { flexDirection: 'row', gap: 10 },
  tapeLabel: { color: COLORS.textDim, fontSize: 11, marginBottom: 4 },
  tapeInput: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 8,
    padding: 10,
    color: COLORS.text,
    fontFamily: FONTS.mono,
    fontSize: 14,
  },
  tapeResult: {
    color: COLORS.accent,
    fontFamily: FONTS.mono,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 4,
  },
  wheelCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  wheelHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  wheelTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  fixBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  fixBtnText: { color: '#fff', fontWeight: '800', fontSize: 12, letterSpacing: 1 },
  okFixBtn: {
    backgroundColor: COLORS.goodBg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  okFixBtnText: { color: COLORS.good, fontWeight: '700', fontSize: 11 },
  measRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  measLabel: { color: COLORS.textDim, fontSize: 14 },
  linearLabel: { color: COLORS.textDim, fontSize: 11, fontFamily: FONTS.mono },
  measRight: { alignItems: 'flex-end' },
  measValue: { fontSize: 20, fontFamily: FONTS.mono, fontWeight: '700' },
  measTarget: { fontSize: 11, color: COLORS.textDim, fontFamily: FONTS.mono, marginTop: 2 },
  notesCard: {
    backgroundColor: COLORS.infoBg,
    borderRadius: 14,
    padding: 16,
    gap: 8,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.info,
  },
  notesTitle: { fontSize: 11, fontWeight: '700', color: COLORS.info, letterSpacing: 1.5 },
  noteText: { color: COLORS.textDim, fontSize: 13, lineHeight: 19 },
  restartBtn: { padding: 16, alignItems: 'center', marginBottom: 12 },
  restartBtnText: { color: COLORS.textDim, fontSize: 15 },
});
