import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  TextInput,
  ScrollView,
  StyleSheet,
  SafeAreaView,
  Switch,
  ActivityIndicator,
} from 'react-native';
import { COLORS, FONTS } from '../theme';
import {
  VoiceSettings,
  DEFAULT_VOICE_SETTINGS,
  loadVoiceSettings,
  saveVoiceSettings,
  AlignmentAssistantContext,
  ChatTurn,
  VoiceAppAction,
  VoiceRecordingSession,
  startVoiceRecording,
  transcribeAudioFile,
  askMechanicAI,
  speakText,
  stopSpeaking,
  hasSttConfigured,
  GeminiVoiceName,
  VoiceEngine,
  BrainProvider,
} from '../services/aiVoiceService';

export type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Props {
  visible: boolean;
  onClose: () => void;
  context: AlignmentAssistantContext;
  onAction?: (action: VoiceAppAction) => void;
  startListeningImmediately?: boolean;
  initialOpenSettings?: boolean;
  onPhaseChange?: (phase: VoicePhase) => void;
}

const GEMINI_VOICES: GeminiVoiceName[] = ['Kore', 'Puck', 'Aoede', 'Charon', 'Fenrir'];

export default function VoiceAssistantModal({
  visible,
  onClose,
  context,
  onAction,
  startListeningImmediately = false,
  initialOpenSettings = false,
  onPhaseChange,
}: Props) {
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [showSettings, setShowSettings] = useState(initialOpenSettings);
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [textInput, setTextInput] = useState('');
  const [meterDb, setMeterDb] = useState(-60);
  const [speechDetected, setSpeechDetected] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recordingRef = useRef<VoiceRecordingSession | null>(null);
  const interactionIdRef = useRef<string | null>(null);
  const loopActiveRef = useRef(false);
  const mountedRef = useRef(true);
  const scrollRef = useRef<ScrollView | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  function updatePhase(next: VoicePhase) {
    setPhase(next);
    onPhaseChange?.(next);
  }

  useEffect(() => {
    mountedRef.current = true;
    loadVoiceSettings().then((loaded) => {
      if (mountedRef.current) setSettings(loaded);
    });
    return () => {
      mountedRef.current = false;
      loopActiveRef.current = false;
      recordingRef.current?.cancel().catch(() => {});
      stopSpeaking().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (visible) {
      setShowSettings(initialOpenSettings);
      if (startListeningImmediately && !initialOpenSettings) {
        loopActiveRef.current = true;
        beginListeningTurn();
      }
    } else {
      loopActiveRef.current = false;
      recordingRef.current?.cancel().catch(() => {});
      recordingRef.current = null;
      updatePhase('idle');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialOpenSettings]);

  function appendTurn(turn: ChatTurn) {
    setTurns((prev) => [...prev, turn]);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
  }

  async function beginListeningTurn() {
    setErrorMsg(null);
    await stopSpeaking();
    if (recordingRef.current) {
      await recordingRef.current.cancel();
      recordingRef.current = null;
    }

    if (!hasSttConfigured(settingsRef.current)) {
      loopActiveRef.current = false;
      updatePhase('idle');
      setErrorMsg(
        'Voice STT needs a Deepgram (recommended), Gemini, or OpenAI API key in Voice Settings (⚙). You can still type below!'
      );
      return;
    }

    try {
      updatePhase('listening');
      setSpeechDetected(false);
      const session = await startVoiceRecording({
        autoStopOnSilence: true,
        onMetering: (db, speaking) => {
          if (!mountedRef.current) return;
          setMeterDb(db);
          setSpeechDetected(speaking);
        },
        onAutoSilenceStop: async (res) => {
          recordingRef.current = null;
          if (!mountedRef.current) return;
          await processRecordedAudio(res.uri, res.hadSpeech);
        },
      });
      recordingRef.current = session;
    } catch (e: any) {
      loopActiveRef.current = false;
      updatePhase('idle');
      setErrorMsg(e?.message ?? 'Could not start microphone.');
    }
  }

  async function stopListeningManually() {
    const session = recordingRef.current;
    if (!session) return;
    recordingRef.current = null;
    const res = await session.stop();
    await processRecordedAudio(res.uri, true);
  }

  async function processRecordedAudio(uri: string | null, hadSpeech: boolean) {
    if (!uri || !hadSpeech) {
      updatePhase('idle');
      loopActiveRef.current = false;
      if (!hadSpeech) {
        setErrorMsg('No speech detected. Tap the mic to speak again.');
      }
      return;
    }

    try {
      updatePhase('thinking');
      const transcript = await transcribeAudioFile(uri, settingsRef.current);
      if (!transcript) {
        updatePhase('idle');
        setErrorMsg('Could not understand audio. Try speaking closer to the mic.');
        return;
      }
      await handleUserMessage(transcript);
    } catch (e: any) {
      updatePhase('idle');
      loopActiveRef.current = false;
      setErrorMsg(e?.message ?? 'Transcription error');
    }
  }

  async function handleUserMessage(userText: string) {
    const trimmed = userText.trim();
    if (!trimmed) return;
    setErrorMsg(null);

    appendTurn({
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: Date.now(),
    });

    updatePhase('thinking');
    try {
      const response = await askMechanicAI(
        trimmed,
        contextRef.current,
        settingsRef.current,
        {
          previousInteractionId: interactionIdRef.current,
          history: turns,
        }
      );

      interactionIdRef.current = response.interactionId;

      appendTurn({
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: response.replyText,
        timestamp: Date.now(),
        action: response.action,
      });

      if (response.action.type !== 'NONE') {
        onAction?.(response.action);
      }

      // Speak reply with Barge-In enabled!
      updatePhase('speaking');
      let bargedIn = false;
      const ttsResult = await speakText(response.replyText, settingsRef.current, {
        onBargeIn: () => {
          bargedIn = true;
          if (!mountedRef.current) return;
          loopActiveRef.current = true;
          beginListeningTurn();
        },
      });

      if (!mountedRef.current) return;

      if (!ttsResult.interrupted && !bargedIn) {
        if (loopActiveRef.current && settingsRef.current.autoListenAfterReply) {
          await beginListeningTurn();
        } else {
          updatePhase('idle');
        }
      }
    } catch (e: any) {
      updatePhase('idle');
      loopActiveRef.current = false;
      setErrorMsg(e?.message ?? 'AI response failed');
    }
  }

  async function handleBargeInTap() {
    await stopSpeaking();
    loopActiveRef.current = true;
    await beginListeningTurn();
  }

  async function handleStopAll() {
    loopActiveRef.current = false;
    if (recordingRef.current) {
      await recordingRef.current.cancel();
      recordingRef.current = null;
    }
    await stopSpeaking();
    updatePhase('idle');
  }

  function updateSetting<K extends keyof VoiceSettings>(key: K, value: VoiceSettings[K]) {
    const next = { ...settings, [key]: value };
    setSettings(next);
    saveVoiceSettings(next);
  }

  const quickPrompts = [
    context.phoneDiagnostic && !context.phoneDiagnostic.isValid
      ? 'How do I fix my phone position?'
      : 'Check front left wheel directly',
    context.results ? 'Diagnose my alignment & what to fix first' : 'Set up my lifted Trail Boss Z71',
    context.screen === 'wheel_detail'
      ? 'Walk me through the next adjustment turn by turn'
      : 'Calibrate driveway first',
  ];

  const meterPercent = Math.max(5, Math.min(100, ((meterDb + 60) / 55) * 100));

  const voiceBadge =
    settings.voiceEngine === 'deepgram'
      ? 'Deepgram Nova-3 + Wade (flux-wade-en)'
      : settings.voiceEngine === 'gemini'
      ? `Gemini 3.8 TTS (${settings.voiceName}) + 3.5 Transcribe`
      : settings.voiceEngine === 'openai'
      ? 'OpenAI Whisper + TTS-1'
      : 'Device Speech (Offline)';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.flex1}>
            <Text style={styles.headerTitle}>Wade — Trail Boss AI Mechanic</Text>
            <Text style={styles.headerSub}>{voiceBadge}</Text>
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity style={styles.iconBtn} onPress={() => setShowSettings((s) => !s)}>
              <Text style={styles.iconBtnText}>{showSettings ? 'Chat' : '⚙ Keys'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={() => {
                handleStopAll();
                onClose();
              }}
            >
              <Text style={styles.closeBtnText}>Done</Text>
            </TouchableOpacity>
          </View>
        </View>

        {context.phoneDiagnostic && !context.phoneDiagnostic.isValid && (
          <View style={styles.diagAlert}>
            <Text style={styles.diagAlertTitle}>
              ⚠️ Phone Placement: {context.phoneDiagnostic.headline}
            </Text>
            <Text style={styles.diagAlertFix}>{context.phoneDiagnostic.fixInstruction}</Text>
          </View>
        )}

        {showSettings ? (
          <ScrollView contentContainerStyle={styles.settingsScroll} keyboardShouldPersistTaps="handled">
            <Text style={styles.sectionLabel}>VOICE ENGINE (STT + TTS)</Text>
            <View style={styles.chipRow}>
              {(
                [
                  { id: 'deepgram', label: 'Deepgram (Wade)' },
                  { id: 'gemini', label: 'Gemini' },
                  { id: 'openai', label: 'OpenAI' },
                  { id: 'device', label: 'Device TTS' },
                ] as { id: VoiceEngine; label: string }[]
              ).map((p) => (
                <TouchableOpacity
                  key={p.id}
                  style={[styles.choiceChip, settings.voiceEngine === p.id && styles.choiceChipActive]}
                  onPress={() => updateSetting('voiceEngine', p.id)}
                >
                  <Text
                    style={[
                      styles.choiceChipText,
                      settings.voiceEngine === p.id && styles.choiceChipTextActive,
                    ]}
                  >
                    {p.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>Deepgram API Key (Nova-3 STT + Wade Voice)</Text>
              <TextInput
                style={styles.keyInput}
                value={settings.deepgramApiKey}
                onChangeText={(v) => {
                  const next: VoiceSettings = {
                    ...settings,
                    deepgramApiKey: v.trim(),
                    voiceEngine: v.trim() ? 'deepgram' : settings.voiceEngine,
                  };
                  setSettings(next);
                  saveVoiceSettings(next);
                }}
                placeholder="Paste Deepgram API key here…"
                placeholderTextColor={COLORS.textDim}
                autoCapitalize="none"
                secureTextEntry
              />
              <Text style={styles.keyHint}>
                Tip: You can also put EXPO_PUBLIC_DEEPGRAM_API_KEY=... in a .env file in the project root.
              </Text>
            </View>

            <Text style={styles.sectionLabel}>AI MECHANIC BRAIN (CONVERSATION & CONTROL)</Text>
            <View style={styles.chipRow}>
              {(
                [
                  { id: 'auto', label: 'Auto (Saves Credits)' },
                  { id: 'deepgram_agent', label: 'Deepgram Agent' },
                  { id: 'offline', label: 'Trail Boss Built-In' },
                  { id: 'gemini', label: 'Gemini 4' },
                  { id: 'openai', label: 'OpenAI' },
                ] as { id: BrainProvider; label: string }[]
              ).map((b) => (
                <TouchableOpacity
                  key={b.id}
                  style={[styles.choiceChip, settings.brainProvider === b.id && styles.choiceChipActive]}
                  onPress={() => updateSetting('brainProvider', b.id)}
                >
                  <Text
                    style={[
                      styles.choiceChipText,
                      settings.brainProvider === b.id && styles.choiceChipTextActive,
                    ]}
                  >
                    {b.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.keyHint}>
              Using Deepgram Agent or Trail Boss Built-In uses ZERO Gemini credits — only your Deepgram key is needed.
            </Text>

            {(settings.voiceEngine === 'gemini' || settings.brainProvider === 'gemini') && (
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Gemini API Key (Optional)</Text>
                <TextInput
                  style={styles.keyInput}
                  value={settings.geminiApiKey}
                  onChangeText={(v) => updateSetting('geminiApiKey', v.trim())}
                  placeholder="AIza..."
                  placeholderTextColor={COLORS.textDim}
                  autoCapitalize="none"
                  secureTextEntry
                />
                <Text style={styles.fieldLabel}>Gemini Voice</Text>
                <View style={styles.chipRow}>
                  {GEMINI_VOICES.map((v) => (
                    <TouchableOpacity
                      key={v}
                      style={[
                        styles.choiceChip,
                        settings.voiceName === v && styles.choiceChipActive,
                      ]}
                      onPress={() => updateSetting('voiceName', v)}
                    >
                      <Text
                        style={[
                          styles.choiceChipText,
                          settings.voiceName === v && styles.choiceChipTextActive,
                        ]}
                      >
                        {v}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            {(settings.voiceEngine === 'openai' || settings.brainProvider === 'openai') && (
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>OpenAI API Key (Optional)</Text>
                <TextInput
                  style={styles.keyInput}
                  value={settings.openaiApiKey}
                  onChangeText={(v) => updateSetting('openaiApiKey', v.trim())}
                  placeholder="sk-..."
                  placeholderTextColor={COLORS.textDim}
                  autoCapitalize="none"
                  secureTextEntry
                />
              </View>
            )}

            <View style={styles.settingRow}>
              <View style={styles.flex1}>
                <Text style={styles.settingTitle}>Voice Barge-In (VAD)</Text>
                <Text style={styles.settingDesc}>
                  Interrupt Wade mid-sentence automatically when you start speaking
                </Text>
              </View>
              <Switch
                value={settings.bargeInMode === 'vad'}
                onValueChange={(val) => updateSetting('bargeInMode', val ? 'vad' : 'tap')}
              />
            </View>

            <View style={styles.settingRow}>
              <View style={styles.flex1}>
                <Text style={styles.settingTitle}>Continuous Hands-Free Loop</Text>
                <Text style={styles.settingDesc}>
                  Automatically re-open mic after Wade finishes replying
                </Text>
              </View>
              <Switch
                value={settings.autoListenAfterReply}
                onValueChange={(val) => updateSetting('autoListenAfterReply', val)}
              />
            </View>

            <View style={styles.settingRow}>
              <View style={styles.flex1}>
                <Text style={styles.settingTitle}>Auto-Speak Steps & Alerts</Text>
                <Text style={styles.settingDesc}>
                  Speak step instructions and phone placement fixes aloud automatically
                </Text>
              </View>
              <Switch
                value={settings.autoSpeakSteps}
                onValueChange={(val) => updateSetting('autoSpeakSteps', val)}
              />
            </View>
          </ScrollView>
        ) : (
          <>
            <ScrollView
              ref={scrollRef}
              style={styles.chatScroll}
              contentContainerStyle={styles.chatContent}
            >
              {turns.length === 0 && (
                <View style={styles.emptyState}>
                  <Text style={styles.emptyTitle}>What do you want to do first?</Text>
                  <Text style={styles.emptyBody}>
                    Tell Wade what you want to work on — you can go in any order, skip steps, calibrate first, or jump straight to one wheel on your 2021 Trail Boss Z71. Speak anytime to barge in.
                  </Text>
                  <View style={styles.quickCol}>
                    {quickPrompts.map((p) => (
                      <TouchableOpacity
                        key={p}
                        style={styles.quickChip}
                        onPress={() => handleUserMessage(p)}
                      >
                        <Text style={styles.quickChipText}>💬 {p}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}

              {turns.map((t) => (
                <View
                  key={t.id}
                  style={[
                    styles.bubble,
                    t.role === 'user' ? styles.userBubble : styles.assistantBubble,
                  ]}
                >
                  <Text style={styles.bubbleRole}>
                    {t.role === 'user' ? 'YOU' : 'WADE (AI MECHANIC)'}
                  </Text>
                  <Text style={styles.bubbleText}>{t.text}</Text>
                  {t.action && t.action.type !== 'NONE' && (
                    <Text style={styles.actionBadge}>⚡ App Control: {t.action.type}</Text>
                  )}
                </View>
              ))}
            </ScrollView>

            {errorMsg && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            )}

            <View style={styles.voiceDeck}>
              {phase === 'listening' && (
                <View style={styles.meterContainer}>
                  <View style={styles.meterTrack}>
                    <View
                      style={[
                        styles.meterFill,
                        {
                          width: `${meterPercent}%`,
                          backgroundColor: speechDetected ? COLORS.good : COLORS.accent,
                        },
                      ]}
                    />
                  </View>
                  <Text style={styles.meterLabel}>
                    {speechDetected
                      ? 'Hearing you… (auto-sends on pause)'
                      : 'Listening… tell Wade what you want to do'}
                  </Text>
                </View>
              )}

              <View style={styles.voiceBtnRow}>
                {phase === 'idle' && (
                  <TouchableOpacity
                    style={styles.talkBtn}
                    onPress={() => {
                      loopActiveRef.current = true;
                      beginListeningTurn();
                    }}
                  >
                    <Text style={styles.talkBtnText}>🎙️ TALK TO WADE (HANDS-FREE)</Text>
                  </TouchableOpacity>
                )}

                {phase === 'listening' && (
                  <>
                    <TouchableOpacity style={styles.sendVoiceBtn} onPress={stopListeningManually}>
                      <Text style={styles.talkBtnText}>✓ SEND SPEECH</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.stopBtn} onPress={handleStopAll}>
                      <Text style={styles.stopBtnText}>Cancel</Text>
                    </TouchableOpacity>
                  </>
                )}

                {phase === 'thinking' && (
                  <View style={styles.thinkingRow}>
                    <ActivityIndicator color={COLORS.accent} />
                    <Text style={styles.thinkingText}>Wade is thinking…</Text>
                    <TouchableOpacity style={styles.stopBtn} onPress={handleStopAll}>
                      <Text style={styles.stopBtnText}>Stop</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {phase === 'speaking' && (
                  <>
                    <TouchableOpacity style={styles.bargeInBtn} onPress={handleBargeInTap}>
                      <Text style={styles.talkBtnText}>⚡ BARGE IN & SPEAK</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.stopBtn} onPress={handleStopAll}>
                      <Text style={styles.stopBtnText}>Mute</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>

              <View style={styles.inputRow}>
                <TextInput
                  style={styles.textInput}
                  value={textInput}
                  onChangeText={setTextInput}
                  placeholder="Or type a question / command…"
                  placeholderTextColor={COLORS.textDim}
                  returnKeyType="send"
                  onSubmitEditing={() => {
                    const txt = textInput;
                    setTextInput('');
                    handleUserMessage(txt);
                  }}
                />
                <TouchableOpacity
                  style={styles.sendTextBtn}
                  onPress={() => {
                    const txt = textInput;
                    setTextInput('');
                    handleUserMessage(txt);
                  }}
                >
                  <Text style={styles.sendTextBtnLabel}>Send</Text>
                </TouchableOpacity>
              </View>
            </View>
          </>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  headerTitle: { color: COLORS.text, fontSize: 17, fontWeight: '800' },
  headerSub: { color: COLORS.accent, fontSize: 11, fontFamily: FONTS.mono, marginTop: 2 },
  headerActions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  iconBtn: {
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  iconBtnText: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  closeBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  closeBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  diagAlert: {
    backgroundColor: COLORS.warningBg,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.warning,
    gap: 4,
  },
  diagAlertTitle: { color: COLORS.warning, fontSize: 13, fontWeight: '800' },
  diagAlertFix: { color: COLORS.text, fontSize: 12, lineHeight: 17 },
  chatScroll: { flex: 1 },
  chatContent: { padding: 16, gap: 12 },
  emptyState: { paddingVertical: 20, gap: 14 },
  emptyTitle: { color: COLORS.text, fontSize: 20, fontWeight: '800', textAlign: 'center' },
  emptyBody: { color: COLORS.textDim, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  quickCol: { gap: 8, marginTop: 6 },
  quickChip: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    padding: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  quickChipText: { color: COLORS.text, fontSize: 13, fontWeight: '600' },
  bubble: { borderRadius: 12, padding: 12, maxWidth: '88%', gap: 4 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: '#22305a' },
  assistantBubble: { alignSelf: 'flex-start', backgroundColor: COLORS.surface },
  bubbleRole: { color: COLORS.textDim, fontSize: 10, fontFamily: FONTS.mono, fontWeight: '700' },
  bubbleText: { color: COLORS.text, fontSize: 14, lineHeight: 20 },
  actionBadge: { color: COLORS.good, fontSize: 11, fontFamily: FONTS.mono, marginTop: 4 },
  errorBox: {
    backgroundColor: COLORS.badBg,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.bad,
  },
  errorText: { color: COLORS.bad, fontSize: 12 },
  voiceDeck: {
    backgroundColor: COLORS.surface,
    padding: 14,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  meterContainer: { gap: 6 },
  meterTrack: { height: 6, backgroundColor: COLORS.border, borderRadius: 3, overflow: 'hidden' },
  meterFill: { height: '100%', borderRadius: 3 },
  meterLabel: { color: COLORS.textDim, fontSize: 12, textAlign: 'center' },
  voiceBtnRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  talkBtn: {
    flex: 1,
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    padding: 15,
    alignItems: 'center',
  },
  sendVoiceBtn: {
    flex: 1,
    backgroundColor: COLORS.good,
    borderRadius: 12,
    padding: 15,
    alignItems: 'center',
  },
  bargeInBtn: {
    flex: 1,
    backgroundColor: COLORS.warning,
    borderRadius: 12,
    padding: 15,
    alignItems: 'center',
  },
  talkBtnText: { color: '#fff', fontSize: 14, fontWeight: '800', letterSpacing: 0.6 },
  stopBtn: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 15,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  stopBtnText: { color: COLORS.textDim, fontSize: 13, fontWeight: '700' },
  thinkingRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  thinkingText: { flex: 1, color: COLORS.textDim, fontSize: 13 },
  inputRow: { flexDirection: 'row', gap: 8 },
  textInput: {
    flex: 1,
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: COLORS.text,
    fontSize: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  sendTextBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  sendTextBtnLabel: { color: '#fff', fontWeight: '700', fontSize: 13 },
  settingsScroll: { padding: 18, gap: 14 },
  sectionLabel: {
    color: COLORS.textDim,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.5,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: {
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  choiceChipActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  choiceChipText: { color: COLORS.textDim, fontSize: 12, fontWeight: '700' },
  choiceChipTextActive: { color: '#fff' },
  fieldGroup: { gap: 8 },
  fieldLabel: { color: COLORS.textDim, fontSize: 13, marginTop: 2 },
  keyInput: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 8,
    padding: 12,
    color: COLORS.text,
    fontFamily: FONTS.mono,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  keyHint: { color: COLORS.textDim, fontSize: 11, lineHeight: 16 },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    gap: 12,
  },
  flex1: { flex: 1, gap: 2 },
  settingTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  settingDesc: { color: COLORS.textDim, fontSize: 12, lineHeight: 16 },
});
