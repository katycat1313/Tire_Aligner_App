import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  Switch,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { RootStackParamList } from '../../App';
import {
  WheelOrientation,
  calculateCamber,
  wheelForwardHeading,
  normalizeAngle,
} from '../utils/alignmentMath';
import {
  startSensor,
  stopSensor,
  subscribeToLiveOrientation,
} from '../utils/sensorUtils';
import { diagnosePhonePosition } from '../utils/phonePositionDiagnostics';
import { AlignmentSpec } from '../constants/vehicleSpecs';
import {
  getToeAdjustmentGuide,
  getCamberAdjustmentGuide,
  getCasterAdjustmentGuide,
  getQuickBrief,
  AdjustmentGuide,
  WheelPosition,
} from '../constants/adjustmentGuide';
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
import { LiveTargetSlider } from '../components/VisualAlignmentWidgets';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'WheelDetail'>;
  route: RouteProp<RootStackParamList, 'WheelDetail'>;
};

type FixMode = 'choose' | 'guided' | 'brief';
type AlignmentIssue = 'toe' | 'camber' | 'caster';

function wheelKeyToPosition(key: string): WheelPosition {
  const map: Record<string, WheelPosition> = {
    frontLeft: 'frontLeft',
    frontRight: 'frontRight',
    rearLeft: 'rearLeft',
    rearRight: 'rearRight',
  };
  return map[key] ?? 'frontLeft';
}

export default function WheelDetailScreen({ navigation, route }: Props) {
  const { wheelKey, wheelData, vehicleProfile, specs, baseline, rawWheelOrientation } =
    route.params;
  const [fixMode, setFixMode] = useState<FixMode>('choose');
  const [selectedIssue, setSelectedIssue] = useState<AlignmentIssue | null>(null);
  const [guidedStep, setGuidedStep] = useState(0);
  const [liveMonitorActive, setLiveMonitorActive] = useState(false);
  const [liveOrientation, setLiveOrientation] = useState<WheelOrientation | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const liveSubRef = useRef<{ remove: () => void } | null>(null);
  const announcedInSpecRef = useRef(false);

  const isFront = wheelKey.includes('front');
  const isLeft = wheelKey.includes('Left');
  const position = wheelKeyToPosition(wheelKey);

  const toeSpec = isFront ? specs.frontToePerWheel : specs.rearToePerWheel;
  const camberSpec = isFront ? specs.frontCamber : specs.rearCamber;

  function getStatus(value: number, spec: AlignmentSpec): 'good' | 'warning' | 'bad' {
    const diff = Math.abs(value - spec.target);
    if (diff <= spec.tolerance) return 'good';
    if (diff <= spec.tolerance * 1.75) return 'warning';
    return 'bad';
  }

  const toeStatus = getStatus(wheelData.toe, toeSpec);
  const camberStatus = getStatus(wheelData.camber, camberSpec);
  const casterStatus =
    wheelData.caster != null ? getStatus(wheelData.caster, specs.frontCaster) : null;

  const issues: AlignmentIssue[] = [];
  if (toeStatus !== 'good') issues.push('toe');
  if (camberStatus !== 'good') issues.push('camber');
  if (casterStatus && casterStatus !== 'good') issues.push('caster');
  // Allow inspecting/fixing toe or camber even when in spec
  const selectableIssues: AlignmentIssue[] =
    issues.length > 0 ? issues : ['toe', 'camber'];

  useEffect(() => {
    loadVoiceSettings().then(setVoiceSettings);
    return () => {
      liveSubRef.current?.remove();
      stopSensor();
      deactivateKeepAwake().catch(() => {});
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    if (liveMonitorActive) {
      activateKeepAwakeAsync().catch(() => {});
      startSensor();
      announcedInSpecRef.current = false;
      liveSubRef.current = subscribeToLiveOrientation((o) => setLiveOrientation(o));
    } else {
      liveSubRef.current?.remove();
      liveSubRef.current = null;
      stopSensor();
      deactivateKeepAwake().catch(() => {});
    }
  }, [liveMonitorActive]);

  const effectiveBaseline = baseline ?? { alpha: 0, beta: 0, gamma: 0 };
  const liveCamber = liveOrientation
    ? calculateCamber(liveOrientation, effectiveBaseline, isLeft)
    : null;

  const liveToe = (() => {
    if (!liveOrientation || !rawWheelOrientation) return null;
    const prevForward = wheelForwardHeading(rawWheelOrientation, isLeft);
    const nowForward = wheelForwardHeading(liveOrientation, isLeft);
    const delta = normalizeAngle(nowForward - prevForward);
    // Left wheel: turning right (+delta) adds toe-in; Right wheel: turning left (-delta) adds toe-in
    return wheelData.toe + (isLeft ? delta : -delta);
  })();

  const liveDiagnostic = liveMonitorActive
    ? diagnosePhonePosition(liveOrientation, 'wheel_upright', { baseline })
    : null;

  // Live milestone speech when user dials wheel into spec during Live Monitor!
  useEffect(() => {
    if (!liveMonitorActive || !liveDiagnostic?.isValid || !voiceSettings.autoSpeakSteps) return;
    const checkVal =
      selectedIssue === 'camber'
        ? liveCamber
        : liveToe;
    const checkSpec =
      selectedIssue === 'camber' ? camberSpec : toeSpec;
    if (checkVal == null) return;

    if (Math.abs(checkVal - checkSpec.target) <= checkSpec.tolerance && !announcedInSpecRef.current) {
      announcedInSpecRef.current = true;
      say(
        `Right on target! Live reading is ${checkVal.toFixed(2)} degrees, inside spec. Hold the adjuster steady and torque down the nut.`
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveCamber, liveToe, liveMonitorActive]);

  async function say(text: string) {
    setIsSpeaking(true);
    try {
      await speakText(text, voiceSettings);
    } finally {
      setIsSpeaking(false);
    }
  }

  function getGuide(issue: AlignmentIssue): AdjustmentGuide {
    switch (issue) {
      case 'toe':
        return getToeAdjustmentGuide(position, wheelData.toe - toeSpec.target);
      case 'camber':
        return getCamberAdjustmentGuide(position, wheelData.camber - camberSpec.target);
      case 'caster':
        return getCasterAdjustmentGuide(
          position,
          (wheelData.caster ?? 0) - specs.frontCaster.target
        );
    }
  }

  function getCurrentValue(issue: AlignmentIssue): number {
    switch (issue) {
      case 'toe':
        return wheelData.toe;
      case 'camber':
        return wheelData.camber;
      case 'caster':
        return wheelData.caster ?? 0;
    }
  }

  function getTarget(issue: AlignmentIssue): number {
    switch (issue) {
      case 'toe':
        return toeSpec.target;
      case 'camber':
        return camberSpec.target;
      case 'caster':
        return specs.frontCaster.target;
    }
  }

  const statusColor = (s: 'good' | 'warning' | 'bad') =>
    ({ good: COLORS.good, warning: COLORS.warning, bad: COLORS.bad }[s]);

  const wheelLabel = wheelKey
    .replace('frontLeft', 'Front Left')
    .replace('frontRight', 'Front Right')
    .replace('rearLeft', 'Rear Left')
    .replace('rearRight', 'Rear Right');

  const activeGuide = selectedIssue ? getGuide(selectedIssue) : null;
  const activeStepObj = activeGuide ? activeGuide.steps[guidedStep] : undefined;

  function handleVoiceAction(action: VoiceAppAction) {
    switch (action.type) {
      case 'START_LIVE_FIX':
        setLiveMonitorActive(true);
        break;
      case 'NEXT_STEP':
        if (fixMode === 'guided' && activeGuide && guidedStep < activeGuide.steps.length - 1) {
          const nextIdx = guidedStep + 1;
          setGuidedStep(nextIdx);
          if (voiceSettings.autoSpeakSteps) {
            say(`Step ${nextIdx + 1}: ${activeGuide.steps[nextIdx].instruction}`);
          }
        }
        break;
      case 'PREV_STEP':
        if (fixMode === 'guided' && guidedStep > 0) {
          setGuidedStep(guidedStep - 1);
        }
        break;
      case 'REPEAT_STEP':
        if (activeStepObj) say(activeStepObj.instruction);
        break;
      default:
        break;
    }
  }

  const liveMonitorCard = (
    <View style={styles.liveBox}>
      <View style={styles.liveHeader}>
        <View style={styles.flex1}>
          <Text style={styles.liveTitle}>LIVE ADJUSTMENT MONITOR (CLAMP &amp; TURN)</Text>
          <Text style={styles.liveSub}>
            Clamp the jig on this wheel while turning the adjuster to watch live angles
          </Text>
        </View>
        <Switch value={liveMonitorActive} onValueChange={setLiveMonitorActive} />
      </View>

      {liveMonitorActive && liveDiagnostic && (
        <>
          <Text
            style={[
              styles.liveDiag,
              { color: liveDiagnostic.isValid ? COLORS.good : COLORS.warning },
            ]}
          >
            {liveDiagnostic.isValid ? '✓ ' : '⚠️ '}
            {liveDiagnostic.headline}
          </Text>
          <View style={styles.liveNumbersRow}>
            <View style={styles.liveNumCol}>
              <Text style={styles.liveNumLabel}>LIVE CAMBER</Text>
              <Text
                style={[
                  styles.liveNumVal,
                  {
                    color:
                      liveCamber != null && getStatus(liveCamber, camberSpec) === 'good'
                        ? COLORS.good
                        : COLORS.warning,
                  },
                ]}
              >
                {liveCamber != null ? `${liveCamber.toFixed(2)}°` : '--'}
              </Text>
              <Text style={styles.liveNumTarget}>Target {camberSpec.target.toFixed(2)}°</Text>
            </View>
            {liveToe != null && (
              <View style={styles.liveNumCol}>
                <Text style={styles.liveNumLabel}>LIVE TOE EST.</Text>
                <Text
                  style={[
                    styles.liveNumVal,
                    {
                      color:
                        getStatus(liveToe, toeSpec) === 'good' ? COLORS.good : COLORS.warning,
                    },
                  ]}
                >
                  {liveToe.toFixed(2)}°
                </Text>
                <Text style={styles.liveNumTarget}>
                  ~{(Math.abs(liveToe - toeSpec.target) / 0.08).toFixed(1)} qtr-turns left
                </Text>
              </View>
            )}
          </View>
          {liveCamber != null && (
            <LiveTargetSlider
              label="Camber Live Target"
              value={liveCamber}
              target={camberSpec.target}
              tolerance={camberSpec.tolerance}
            />
          )}
          {liveToe != null && (
            <LiveTargetSlider
              label="Toe Live Target"
              value={liveToe}
              target={toeSpec.target}
              tolerance={toeSpec.tolerance}
            />
          )}
        </>
      )}
    </View>
  );

  // ── GUIDED FIX VIEW ──────────────────────────────────────────────────────────
  if (fixMode === 'guided' && selectedIssue && activeGuide && activeStepObj) {
    const isLast = guidedStep === activeGuide.steps.length - 1;

    return (
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text
            style={styles.backLink}
            onPress={() => {
              setFixMode('choose');
              setGuidedStep(0);
            }}
          >
            ← Back to issues
          </Text>

          <Text style={styles.heading}>{wheelLabel}</Text>
          <Text style={styles.subheading}>{selectedIssue.toUpperCase()} CONVERSATIONAL FIX</Text>

          {liveMonitorCard}

          <View style={styles.componentCard}>
            <Text style={styles.componentLabel}>COMPONENT</Text>
            <Text style={styles.componentName}>{activeGuide.component}</Text>
            <View style={styles.toolsRow}>
              {activeGuide.toolsNeeded.map((t) => (
                <View key={t} style={styles.toolChip}>
                  <Text style={styles.toolText}>{t}</Text>
                </View>
              ))}
            </View>
            <Text style={styles.timeEstimate}>⏱ Est. {activeGuide.estimatedTimeMinutes} min</Text>
          </View>

          <View style={styles.stepHeader}>
            <Text style={styles.stepCounter}>
              Step {guidedStep + 1} of {activeGuide.steps.length}
            </Text>
            <TouchableOpacity
              style={styles.speakStepBtn}
              onPress={() =>
                say(
                  `Step ${guidedStep + 1}. ${activeStepObj.instruction}${
                    activeStepObj.warning ? ` Warning: ${activeStepObj.warning}` : ''
                  }`
                )
              }
            >
              <Text style={styles.speakStepText}>🔊 Speak Step</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.stepCard}>
            <Text style={styles.stepText}>{activeStepObj.instruction}</Text>
            {activeStepObj.warning && (
              <View style={styles.warningCard}>
                <Text style={styles.warningText}>⚠️ {activeStepObj.warning}</Text>
              </View>
            )}
          </View>

          {activeGuide.note && (
            <View style={styles.noteCard}>
              <Text style={styles.noteText}>💡 {activeGuide.note}</Text>
            </View>
          )}

          <View style={styles.btnRow}>
            {!isLast ? (
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => {
                  const nextIdx = guidedStep + 1;
                  setGuidedStep(nextIdx);
                  if (voiceSettings.autoSpeakSteps) {
                    say(`Step ${nextIdx + 1}. ${activeGuide.steps[nextIdx].instruction}`);
                  }
                }}
              >
                <Text style={styles.primaryBtnText}>NEXT STEP →</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: COLORS.good }]}
                onPress={() => navigation.goBack()}
              >
                <Text style={styles.primaryBtnText}>DONE — GO BACK TO RESULTS</Text>
              </TouchableOpacity>
            )}
            {guidedStep > 0 && (
              <TouchableOpacity style={styles.backBtn} onPress={() => setGuidedStep(guidedStep - 1)}>
                <Text style={styles.backBtnText}>← Previous Step</Text>
              </TouchableOpacity>
            )}
          </View>
        </ScrollView>

        <VoiceDockBar
          context={{
            screen: 'wheel_detail',
            vehicleProfile,
            baseline,
            phoneDiagnostic: liveDiagnostic,
            activeWheel: position,
            activeFixIssue: selectedIssue,
            activeFixStepIndex: guidedStep,
            activeFixStepText: activeStepObj.instruction,
            liveWheelAngles: {
              camberDeg: liveCamber ?? undefined,
              toeDeltaDeg: liveToe ?? undefined,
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

  // ── QUICK BRIEF VIEW ─────────────────────────────────────────────────────────
  if (fixMode === 'brief') {
    const briefsText = selectableIssues
      .map((issue) =>
        getQuickBrief(issue, position, getCurrentValue(issue), getTarget(issue), '°')
      )
      .join(' ');

    return (
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.backLink} onPress={() => setFixMode('choose')}>
            ← Back
          </Text>
          <View style={styles.briefHeaderRow}>
            <View>
              <Text style={styles.heading}>{wheelLabel}</Text>
              <Text style={styles.subheading}>QUICK BRIEF</Text>
            </View>
            <TouchableOpacity style={styles.speakStepBtn} onPress={() => say(briefsText)}>
              <Text style={styles.speakStepText}>🔊 Read Brief</Text>
            </TouchableOpacity>
          </View>

          {liveMonitorCard}

          {selectableIssues.map((issue) => (
            <View key={issue} style={styles.briefCard}>
              <Text style={styles.briefIssueLabel}>{issue.toUpperCase()}</Text>
              <Text style={styles.briefText}>
                {getQuickBrief(issue, position, getCurrentValue(issue), getTarget(issue), '°')}
              </Text>
            </View>
          ))}

          <TouchableOpacity style={styles.primaryBtn} onPress={() => navigation.goBack()}>
            <Text style={styles.primaryBtnText}>← BACK TO RESULTS</Text>
          </TouchableOpacity>
        </ScrollView>

        <VoiceDockBar
          context={{
            screen: 'wheel_detail',
            vehicleProfile,
            baseline,
            phoneDiagnostic: liveDiagnostic,
            activeWheel: position,
            liveWheelAngles: {
              camberDeg: liveCamber ?? undefined,
              toeDeltaDeg: liveToe ?? undefined,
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

  // ── CHOOSE MODE VIEW ─────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.backLink} onPress={() => navigation.goBack()}>
          ← Back
        </Text>
        <Text style={styles.heading}>{wheelLabel}</Text>
        <Text style={styles.subheading}>
          {issues.length > 0 ? 'ISSUES FOUND' : 'WHEEL IN SPEC — READY FOR FINE TUNING'}
        </Text>

        {liveMonitorCard}

        {selectableIssues.map((issue) => {
          const current = getCurrentValue(issue);
          const target = getTarget(issue);
          const error = current - target;
          const status =
            issue === 'toe'
              ? toeStatus
              : issue === 'camber'
              ? camberStatus
              : casterStatus ?? 'good';

          return (
            <View key={issue} style={styles.issueCard}>
              <View style={styles.issueHeader}>
                <Text style={styles.issueType}>{issue.toUpperCase()}</Text>
                <View style={[styles.issueBadge, { backgroundColor: `${statusColor(status)}22` }]}>
                  <Text style={[styles.issueBadgeText, { color: statusColor(status) }]}>
                    {status === 'good' ? 'IN SPEC' : status === 'warning' ? 'CLOSE' : 'OUT OF SPEC'}
                  </Text>
                </View>
              </View>
              <Text style={styles.issueValues}>
                Current:{' '}
                <Text style={{ color: statusColor(status), fontFamily: FONTS.mono }}>
                  {current.toFixed(2)}°
                </Text>
                {'  '}Target:{' '}
                <Text style={{ color: COLORS.text, fontFamily: FONTS.mono }}>
                  {target.toFixed(2)}°
                </Text>
                {'  '}Error:{' '}
                <Text style={{ color: statusColor(status), fontFamily: FONTS.mono }}>
                  {error >= 0 ? '+' : ''}
                  {error.toFixed(2)}°
                </Text>
              </Text>
            </View>
          );
        })}

        <Text style={styles.chooseLabel}>HOW WOULD YOU LIKE TO FIX THIS?</Text>

        <View style={styles.choiceCard}>
          <Text style={styles.choiceTitle}>Guided Voice + Step-by-Step Fix</Text>
          <Text style={styles.choiceDesc}>
            Conversational walkthrough with Wade, tool list, torque specs, and live sensor target tracking.
          </Text>
          {selectableIssues.map((issue) => (
            <TouchableOpacity
              key={issue}
              style={styles.issueSelectBtn}
              onPress={() => {
                setSelectedIssue(issue);
                setFixMode('guided');
                setGuidedStep(0);
                if (voiceSettings.autoSpeakSteps) {
                  const g = getGuide(issue);
                  say(`Starting ${issue} fix on ${wheelLabel}. Step 1: ${g.steps[0].instruction}`);
                }
              }}
            >
              <Text style={styles.issueSelectText}>
                Fix {issue.charAt(0).toUpperCase() + issue.slice(1)} →
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity style={styles.briefBtn} onPress={() => setFixMode('brief')}>
          <Text style={styles.briefBtnTitle}>Skip — Quick Brief Summary</Text>
          <Text style={styles.briefBtnDesc}>
            Short summary of adjustments and turn directions.
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <VoiceDockBar
        context={{
          screen: 'wheel_detail',
          vehicleProfile,
          baseline,
          phoneDiagnostic: liveDiagnostic,
          activeWheel: position,
          liveWheelAngles: {
            camberDeg: liveCamber ?? undefined,
            toeDeltaDeg: liveToe ?? undefined,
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
  scroll: { padding: 20, gap: 14 },
  backLink: { color: COLORS.accent, fontSize: 14, marginBottom: 4 },
  heading: { fontSize: 26, fontWeight: '800', color: COLORS.text },
  subheading: { fontSize: 11, color: COLORS.textDim, letterSpacing: 2, fontFamily: FONTS.mono },
  liveBox: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  liveHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex1: { flex: 1, gap: 2 },
  liveTitle: { fontSize: 10, fontWeight: '800', color: COLORS.accent, letterSpacing: 1.2 },
  liveSub: { fontSize: 11, color: COLORS.textDim, lineHeight: 15 },
  liveDiag: { fontSize: 12, fontWeight: '700' },
  liveNumbersRow: { flexDirection: 'row', gap: 12 },
  liveNumCol: {
    flex: 1,
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    padding: 10,
    alignItems: 'center',
    gap: 2,
  },
  liveNumLabel: { fontSize: 10, color: COLORS.textDim, fontWeight: '700' },
  liveNumVal: { fontSize: 20, fontFamily: FONTS.mono, fontWeight: '800' },
  liveNumTarget: { fontSize: 10, color: COLORS.textDim, fontFamily: FONTS.mono },
  issueCard: { backgroundColor: COLORS.surface, borderRadius: 12, padding: 14, gap: 8 },
  issueHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  issueType: { color: COLORS.text, fontSize: 16, fontWeight: '800' },
  issueBadge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  issueBadgeText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  issueValues: { color: COLORS.textDim, fontSize: 13, lineHeight: 20 },
  chooseLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textDim,
    letterSpacing: 2,
    marginTop: 6,
  },
  choiceCard: { backgroundColor: COLORS.surface, borderRadius: 14, padding: 16, gap: 12 },
  choiceTitle: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  choiceDesc: { color: COLORS.textDim, fontSize: 13, lineHeight: 19 },
  issueSelectBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 10,
    padding: 14,
    alignItems: 'center',
  },
  issueSelectText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  briefBtn: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 6,
  },
  briefBtnTitle: { color: COLORS.text, fontSize: 16, fontWeight: '700' },
  briefBtnDesc: { color: COLORS.textDim, fontSize: 13, lineHeight: 18 },
  componentCard: { backgroundColor: COLORS.surface, borderRadius: 14, padding: 16, gap: 10 },
  componentLabel: { fontSize: 10, fontWeight: '700', color: COLORS.textDim, letterSpacing: 2 },
  componentName: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  toolsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toolChip: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  toolText: { color: COLORS.textDim, fontSize: 12 },
  timeEstimate: { color: COLORS.accent, fontSize: 13, fontFamily: FONTS.mono },
  stepHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stepCounter: { color: COLORS.textDim, fontSize: 13, fontFamily: FONTS.mono },
  speakStepBtn: {
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  speakStepText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  stepCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 20,
    gap: 14,
    minHeight: 110,
    justifyContent: 'center',
  },
  stepText: { color: COLORS.text, fontSize: 17, lineHeight: 26 },
  warningCard: {
    backgroundColor: COLORS.warningBg,
    borderRadius: 8,
    padding: 12,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.warning,
  },
  warningText: { color: COLORS.warning, fontSize: 13, lineHeight: 18 },
  noteCard: { backgroundColor: COLORS.infoBg, borderRadius: 10, padding: 14 },
  noteText: { color: COLORS.textDim, fontSize: 13, lineHeight: 19 },
  btnRow: { gap: 12 },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#fff', fontWeight: '800', fontSize: 15, letterSpacing: 1 },
  backBtn: { padding: 14, alignItems: 'center' },
  backBtnText: { color: COLORS.textDim, fontSize: 14 },
  briefHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  briefCard: { backgroundColor: COLORS.surface, borderRadius: 14, padding: 16, gap: 8 },
  briefIssueLabel: { fontSize: 11, fontWeight: '700', color: COLORS.accent, letterSpacing: 2 },
  briefText: { color: COLORS.text, fontSize: 14, lineHeight: 22 },
});
