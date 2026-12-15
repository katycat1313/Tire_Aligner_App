import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { COLORS, FONTS } from '../theme';
import {
  AlignmentAssistantContext,
  VoiceAppAction,
  stopSpeaking,
} from '../services/aiVoiceService';
import VoiceAssistantModal, { VoicePhase } from './VoiceAssistantModal';

interface Props {
  context: AlignmentAssistantContext;
  onAction?: (action: VoiceAppAction) => void;
  autoSpeakEnabled: boolean;
  onToggleAutoSpeak: () => void;
  isSpeakingExternal?: boolean;
}

export default function VoiceDockBar({
  context,
  onAction,
  autoSpeakEnabled,
  onToggleAutoSpeak,
  isSpeakingExternal = false,
}: Props) {
  const [modalVisible, setModalVisible] = useState(false);
  const [startMic, setStartMic] = useState(false);
  const [modalPhase, setModalPhase] = useState<VoicePhase>('idle');

  const speakingNow = isSpeakingExternal || modalPhase === 'speaking';

  async function handleBargeInFromBar() {
    await stopSpeaking();
    setStartMic(true);
    setModalVisible(true);
  }

  return (
    <>
      <View style={styles.bar}>
        <TouchableOpacity
          style={styles.muteBtn}
          onPress={onToggleAutoSpeak}
        >
          <Text style={styles.muteBtnText}>
            {autoSpeakEnabled ? '🔊 Voice On' : '🔇 Muted'}
          </Text>
        </TouchableOpacity>

        {speakingNow ? (
          <TouchableOpacity style={styles.bargeBtn} onPress={handleBargeInFromBar}>
            <Text style={styles.talkText}>⚡ BARGE IN & TALK</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.talkBtn}
            onPress={() => {
              setStartMic(true);
              setModalVisible(true);
            }}
          >
            <Text style={styles.talkText}>🎙️ TALK TO MECHANIC</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.chatBtn}
          onPress={() => {
            setStartMic(false);
            setModalVisible(true);
          }}
        >
          <Text style={styles.chatBtnText}>💬</Text>
        </TouchableOpacity>
      </View>

      <VoiceAssistantModal
        visible={modalVisible}
        onClose={() => {
          setModalVisible(false);
          setStartMic(false);
        }}
        context={context}
        onAction={onAction}
        startListeningImmediately={startMic}
        onPhaseChange={setModalPhase}
      />
    </>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  muteBtn: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  muteBtnText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  talkBtn: {
    flex: 1,
    backgroundColor: COLORS.accent,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  bargeBtn: {
    flex: 1,
    backgroundColor: COLORS.warning,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  talkText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '800',
    fontFamily: FONTS.mono,
    letterSpacing: 0.5,
  },
  chatBtn: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chatBtnText: { fontSize: 15 },
});
