import AsyncStorage from '@react-native-async-storage/async-storage';
import { Audio, InterruptionModeAndroid, InterruptionModeIOS } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';

import {
  AlignmentResults,
  WheelOrientation,
} from '../utils/alignmentMath';
import {
  VehicleProfile,
  getTireOuterDiameterInches,
  degreesToLinearInches,
} from '../constants/vehicleSpecs';
import {
  getToeAdjustmentGuide,
  getCamberAdjustmentGuide,
  getCasterAdjustmentGuide,
  WheelPosition,
} from '../constants/adjustmentGuide';
import { PhonePositionDiagnostic } from '../utils/phonePositionDiagnostics';

export type VoiceEngine = 'deepgram' | 'gemini' | 'openai' | 'device';
export type BrainProvider = 'auto' | 'deepgram_agent' | 'gemini' | 'openai' | 'offline';
export type BargeInMode = 'vad' | 'tap';
export type GeminiVoiceName = 'Kore' | 'Puck' | 'Aoede' | 'Charon' | 'Fenrir';

export interface VoiceSettings {
  voiceEngine: VoiceEngine;
  brainProvider: BrainProvider;
  deepgramApiKey: string;
  geminiApiKey: string;
  openaiApiKey: string;
  deepgramVoice: string; // e.g. 'flux-wade-en'
  voiceName: GeminiVoiceName;
  autoSpeakSteps: boolean;
  bargeInMode: BargeInMode;
  autoListenAfterReply: boolean;
}

const STORAGE_KEY = '@alignment_pro_voice_settings_v2';

const ENV_DEEPGRAM_KEY =
  typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_DEEPGRAM_API_KEY
    ? process.env.EXPO_PUBLIC_DEEPGRAM_API_KEY
    : '';
const ENV_GEMINI_KEY =
  typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_GEMINI_API_KEY
    ? process.env.EXPO_PUBLIC_GEMINI_API_KEY
    : '';
const ENV_OPENAI_KEY =
  typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_OPENAI_API_KEY
    ? process.env.EXPO_PUBLIC_OPENAI_API_KEY
    : '';

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  voiceEngine: ENV_DEEPGRAM_KEY
    ? 'deepgram'
    : ENV_GEMINI_KEY
    ? 'gemini'
    : ENV_OPENAI_KEY
    ? 'openai'
    : 'device',
  brainProvider: 'auto',
  deepgramApiKey: ENV_DEEPGRAM_KEY,
  geminiApiKey: ENV_GEMINI_KEY,
  openaiApiKey: ENV_OPENAI_KEY,
  deepgramVoice: 'flux-wade-en',
  voiceName: 'Kore',
  autoSpeakSteps: true,
  bargeInMode: 'vad',
  autoListenAfterReply: true,
};

export async function loadVoiceSettings(): Promise<VoiceSettings> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    return {
      ...DEFAULT_VOICE_SETTINGS,
      ...parsed,
      deepgramApiKey: parsed.deepgramApiKey || ENV_DEEPGRAM_KEY,
      geminiApiKey: parsed.geminiApiKey || ENV_GEMINI_KEY,
      openaiApiKey: parsed.openaiApiKey || ENV_OPENAI_KEY,
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export async function saveVoiceSettings(settings: VoiceSettings): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

// ─── App Action Protocol for Assistant-Controlled Navigation & Fixing ─────────

export type VoiceAppAction =
  | { type: 'NONE' }
  | { type: 'CAPTURE' }
  | { type: 'NEXT_STEP' }
  | { type: 'PREV_STEP' }
  | { type: 'SKIP_STEP' }
  | { type: 'RETAKE' }
  | { type: 'REPEAT_STEP' }
  | { type: 'TOGGLE_AUTO_CAPTURE' }
  | { type: 'START_LIVE_FIX' }
  | { type: 'FINISH_MEASUREMENT' }
  | { type: 'NAVIGATE_SETUP' }
  | { type: 'NAVIGATE_CALIBRATION' }
  | { type: 'NAVIGATE_MEASUREMENT'; startStepIndex?: number }
  | { type: 'NAVIGATE_QUICK_WHEEL'; wheel: WheelPosition }
  | { type: 'OPEN_FIX'; wheel: WheelPosition };

export interface AlignmentAssistantContext {
  screen: 'welcome' | 'setup' | 'calibration' | 'measurement' | 'results' | 'wheel_detail';
  stepTitle?: string;
  stepSubtitle?: string;
  stepInstructions?: string[];
  vehicleProfile?: VehicleProfile;
  baseline?: WheelOrientation;
  phoneDiagnostic?: PhonePositionDiagnostic | null;
  results?: AlignmentResults;
  activeWheel?: WheelPosition;
  activeFixIssue?: 'toe' | 'camber' | 'caster';
  activeFixStepIndex?: number;
  activeFixStepText?: string;
  liveWheelAngles?: {
    camberDeg?: number;
    toeDeltaDeg?: number;
  };
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
  action?: VoiceAppAction;
}

// ─── Audio Playback, Interruption & Barge-In State ────────────────────────────

let activeSound: Audio.Sound | null = null;
let speechToken = 0;
let activeAbortController: AbortController | null = null;
let bargeInWatcherRecording: Audio.Recording | null = null;
let isCurrentlySpeaking = false;

export function getIsSpeaking(): boolean {
  return isCurrentlySpeaking;
}

async function stopBargeInWatcher(): Promise<void> {
  if (!bargeInWatcherRecording) return;
  const rec = bargeInWatcherRecording;
  bargeInWatcherRecording = null;
  try {
    rec.setOnRecordingStatusUpdate(null);
    await rec.stopAndUnloadAsync();
  } catch {
    // ignore cleanup errors
  }
}

export async function stopSpeaking(): Promise<void> {
  speechToken += 1;
  isCurrentlySpeaking = false;

  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }

  await stopBargeInWatcher();

  try {
    Speech.stop();
  } catch {
    // ignore
  }

  if (activeSound) {
    const sound = activeSound;
    activeSound = null;
    try {
      await sound.stopAsync();
    } catch {
      // ignore
    }
    try {
      await sound.unloadAsync();
    } catch {
      // ignore
    }
  }
}

async function setPlaybackAudioMode(keepMicActiveForBargeIn: boolean): Promise<void> {
  try {
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: keepMicActiveForBargeIn,
      playsInSilentModeIOS: true,
      interruptionModeIOS: InterruptionModeIOS.DuckOthers,
      shouldDuckAndroid: true,
      interruptionModeAndroid: InterruptionModeAndroid.DuckOthers,
      playThroughEarpieceAndroid: false,
      staysActiveInBackground: false,
    });
  } catch {
    // ignore on unsupported platforms
  }
}

async function setRecordingAudioMode(): Promise<void> {
  await Audio.setAudioModeAsync({
    allowsRecordingIOS: true,
    playsInSilentModeIOS: true,
    interruptionModeIOS: InterruptionModeIOS.DoNotMix,
    shouldDuckAndroid: false,
    interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
    playThroughEarpieceAndroid: false,
    staysActiveInBackground: false,
  });
}

async function startBargeInWatcher(onBargeIn: () => void): Promise<void> {
  await stopBargeInWatcher();
  try {
    const perm = await Audio.getPermissionsAsync();
    if (perm.status !== 'granted') return;

    const rec = new Audio.Recording();
    await rec.prepareToRecordAsync({
      ...Audio.RecordingOptionsPresets.LOW_QUALITY,
      isMeteringEnabled: true,
    });
    rec.setProgressUpdateInterval(80);

    let loudFrames = 0;
    let frameCount = 0;
    let baselineSum = 0;
    let noiseFloor = -45;

    rec.setOnRecordingStatusUpdate((status) => {
      if (!isCurrentlySpeaking || !status.isRecording) return;
      const db = status.metering ?? -160;
      frameCount += 1;
      if (frameCount <= 4) {
        baselineSum += db;
        noiseFloor = baselineSum / frameCount;
        return;
      }
      const threshold = Math.max(-18, noiseFloor + 16);
      if (db > threshold) {
        loudFrames += 1;
        if (loudFrames >= 2) {
          onBargeIn();
        }
      } else {
        loudFrames = 0;
      }
    });

    await rec.startAsync();
    bargeInWatcherRecording = rec;
  } catch {
    // Best-effort barge-in watcher
  }
}

async function playAudioFileUri(
  uri: string,
  myToken: number,
  enableVadBargeIn: boolean,
  onBargeIn?: () => void
): Promise<boolean> {
  if (myToken !== speechToken) return false;

  await setPlaybackAudioMode(enableVadBargeIn);
  isCurrentlySpeaking = true;

  if (enableVadBargeIn && onBargeIn) {
    await startBargeInWatcher(async () => {
      if (myToken !== speechToken) return;
      await stopSpeaking();
      onBargeIn();
    });
  }

  return new Promise<boolean>((resolve) => {
    let resolved = false;
    const finish = async (completed: boolean) => {
      if (resolved) return;
      resolved = true;
      isCurrentlySpeaking = false;
      await stopBargeInWatcher();
      resolve(completed);
    };

    Audio.Sound.createAsync({ uri }, { shouldPlay: true })
      .then(({ sound }) => {
        if (myToken !== speechToken) {
          sound.unloadAsync().catch(() => {});
          finish(false);
          return;
        }
        activeSound = sound;
        sound.setOnPlaybackStatusUpdate((status) => {
          if (!status.isLoaded) return;
          if (status.didJustFinish) {
            sound.unloadAsync().catch(() => {});
            if (activeSound === sound) activeSound = null;
            finish(true);
          }
        });
      })
      .catch(() => {
        finish(false);
      });
  });
}

async function speakWithDeviceTts(
  text: string,
  myToken: number,
  enableVadBargeIn: boolean,
  onBargeIn?: () => void
): Promise<boolean> {
  if (myToken !== speechToken) return false;
  await setPlaybackAudioMode(enableVadBargeIn);
  isCurrentlySpeaking = true;

  if (enableVadBargeIn && onBargeIn) {
    await startBargeInWatcher(async () => {
      if (myToken !== speechToken) return;
      await stopSpeaking();
      onBargeIn();
    });
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = async (completed: boolean) => {
      if (settled) return;
      settled = true;
      isCurrentlySpeaking = false;
      await stopBargeInWatcher();
      resolve(completed);
    };

    Speech.speak(text, {
      language: 'en-US',
      rate: Platform.OS === 'ios' ? 1.02 : 1.05,
      pitch: 0.95,
      onDone: () => {
        finish(true);
      },
      onStopped: () => {
        finish(false);
      },
      onError: () => {
        finish(false);
      },
    });
  });
}

/**
 * Speaks text using Deepgram Wade (flux-wade-en), Gemini 3.8 Flash-Lite TTS, or OpenAI TTS-1,
 * falling back cleanly to on-device expo-speech. Supports full VAD & tap barge-in interruption.
 */
export async function speakText(
  text: string,
  settings: VoiceSettings,
  options?: {
    onBargeIn?: () => void;
    forceDeviceTts?: boolean;
  }
): Promise<{ interrupted: boolean }> {
  const clean = text.trim();
  if (!clean) return { interrupted: false };

  await stopSpeaking();
  const myToken = speechToken;
  const controller = new AbortController();
  activeAbortController = controller;

  const enableVadBargeIn = settings.bargeInMode === 'vad' && Boolean(options?.onBargeIn);

  if (!options?.forceDeviceTts && settings.voiceEngine !== 'device') {
    try {
      let audioUri: string | null = null;

      if (settings.voiceEngine === 'deepgram' && settings.deepgramApiKey) {
        audioUri = await generateDeepgramWadeTtsFile(
          clean,
          settings.deepgramApiKey,
          settings.deepgramVoice || 'flux-wade-en',
          controller.signal
        );
      } else if (settings.voiceEngine === 'gemini' && settings.geminiApiKey) {
        audioUri = await generateGeminiTtsFile(
          clean,
          settings.geminiApiKey,
          settings.voiceName,
          controller.signal
        );
      } else if (settings.voiceEngine === 'openai' && settings.openaiApiKey) {
        audioUri = await generateOpenAiTtsFile(
          clean,
          settings.openaiApiKey,
          controller.signal
        );
      }

      if (myToken !== speechToken) {
        return { interrupted: true };
      }

      if (audioUri) {
        const completed = await playAudioFileUri(
          audioUri,
          myToken,
          enableVadBargeIn,
          options?.onBargeIn
        );
        FileSystem.deleteAsync(audioUri, { idempotent: true }).catch(() => {});
        return { interrupted: !completed };
      }
    } catch {
      if (myToken !== speechToken) {
        return { interrupted: true };
      }
    }
  }

  const completed = await speakWithDeviceTts(
    clean,
    myToken,
    enableVadBargeIn,
    options?.onBargeIn
  );
  return { interrupted: !completed };
}

async function generateDeepgramWadeTtsFile(
  text: string,
  apiKey: string,
  voiceModel: string,
  signal: AbortSignal
): Promise<string | null> {
  // Deepgram Flux TTS (Wade = flux-wade-en on /v2/speak)
  let res = await fetch(
    `https://api.deepgram.com/v2/speak?model=${encodeURIComponent(voiceModel)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal,
      body: JSON.stringify({ text }),
    }
  );

  // Graceful fallback to Aura v1/v2 endpoint if the account lacks Flux v2 access
  if (!res.ok) {
    res = await fetch('https://api.deepgram.com/v1/speak?model=aura-2-apollo-en', {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal,
      body: JSON.stringify({ text }),
    });
  }

  if (!res.ok) return null;

  const contentType = res.headers.get('content-type') ?? '';
  const ext = contentType.includes('wav') ? 'wav' : 'mp3';
  const buffer = await res.arrayBuffer();
  const base64 = uint8ToBase64(new Uint8Array(buffer));
  const outUri = `${FileSystem.cacheDirectory}dg_wade_${Date.now()}.${ext}`;
  await FileSystem.writeAsStringAsync(outUri, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return outUri;
}

async function generateGeminiTtsFile(
  text: string,
  apiKey: string,
  voiceName: GeminiVoiceName,
  signal: AbortSignal
): Promise<string | null> {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Api-Revision': '2026-05-20',
    },
    signal,
    body: JSON.stringify({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'user_input',
          content: [
            {
              type: 'text',
              text,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: 'clear, helpful, experienced truck mechanic speaking concisely',
                },
              ],
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice: voiceName }],
      },
    }),
  });

  if (!res.ok) return null;
  const data = await res.json();
  const base64Audio = extractAudioBase64FromInteraction(data);
  if (!base64Audio) return null;

  const outUri = `${FileSystem.cacheDirectory}align_tts_${Date.now()}.wav`;
  await FileSystem.writeAsStringAsync(outUri, base64Audio, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return outUri;
}

function extractAudioBase64FromInteraction(data: any): string | null {
  if (data?.output_audio?.data) return data.output_audio.data;
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const content = Array.isArray(steps[i]?.content) ? steps[i].content : [];
    for (const part of content) {
      if (part?.type === 'audio' && typeof part?.data === 'string') {
        return part.data;
      }
    }
  }
  return null;
}

async function generateOpenAiTtsFile(
  text: string,
  apiKey: string,
  signal: AbortSignal
): Promise<string | null> {
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal,
    body: JSON.stringify({
      model: 'tts-1',
      voice: 'onyx',
      input: text,
      response_format: 'mp3',
    }),
  });

  if (!res.ok) return null;
  const buffer = await res.arrayBuffer();
  const base64 = uint8ToBase64(new Uint8Array(buffer));
  const outUri = `${FileSystem.cacheDirectory}align_tts_${Date.now()}.mp3`;
  await FileSystem.writeAsStringAsync(outUri, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return outUri;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    result += chars[(triple >> 18) & 63];
    result += chars[(triple >> 12) & 63];
    result += i + 1 < bytes.length ? chars[(triple >> 6) & 63] : '=';
    result += i + 2 < bytes.length ? chars[triple & 63] : '=';
  }
  return result;
}

// ─── Voice Recording with Adaptive VAD ────────────────────────────────────────

export interface VoiceRecordingSession {
  stop: () => Promise<{ uri: string | null; hadSpeech: boolean }>;
  cancel: () => Promise<void>;
}

export async function startVoiceRecording(options?: {
  autoStopOnSilence?: boolean;
  onMetering?: (db: number, speechDetected: boolean) => void;
  onAutoSilenceStop?: (result: { uri: string | null; hadSpeech: boolean }) => void;
}): Promise<VoiceRecordingSession> {
  await stopSpeaking();

  const perm = await Audio.requestPermissionsAsync();
  if (perm.status !== 'granted') {
    throw new Error('Microphone permission is required for voice chat.');
  }

  await setRecordingAudioMode();

  const recording = new Audio.Recording();
  await recording.prepareToRecordAsync({
    ...Audio.RecordingOptionsPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  recording.setProgressUpdateInterval(80);

  let finished = false;
  let heardSpeech = false;
  let silenceStartMs: number | null = null;
  let frameCount = 0;
  let floorSum = 0;
  let noiseFloor = -50;
  const startTime = Date.now();

  const finalize = async (): Promise<{ uri: string | null; hadSpeech: boolean }> => {
    if (finished) return { uri: null, hadSpeech: heardSpeech };
    finished = true;
    try {
      recording.setOnRecordingStatusUpdate(null);
      await recording.stopAndUnloadAsync();
      const uri = recording.getURI();
      await setPlaybackAudioMode(false);
      return { uri, hadSpeech: heardSpeech };
    } catch {
      await setPlaybackAudioMode(false);
      return { uri: null, hadSpeech: heardSpeech };
    }
  };

  recording.setOnRecordingStatusUpdate((status) => {
    if (finished || !status.isRecording) return;
    const db = status.metering ?? -160;
    frameCount += 1;

    if (frameCount <= 4) {
      floorSum += db;
      noiseFloor = floorSum / frameCount;
    }

    const speechThreshold = Math.max(-36, Math.min(-18, noiseFloor + 12));
    const isSpeakingNow = db > speechThreshold;

    if (isSpeakingNow) {
      heardSpeech = true;
      silenceStartMs = null;
    } else if (heardSpeech) {
      if (silenceStartMs == null) {
        silenceStartMs = Date.now();
      }
    }

    options?.onMetering?.(db, isSpeakingNow);

    if (options?.autoStopOnSilence) {
      const elapsed = Date.now() - startTime;
      const silenceElapsed = silenceStartMs != null ? Date.now() - silenceStartMs : 0;

      if (
        (heardSpeech && silenceElapsed >= 1050) ||
        (!heardSpeech && elapsed >= 6500) ||
        elapsed >= 16000
      ) {
        finalize().then((res) => options.onAutoSilenceStop?.(res));
      }
    }
  });

  await recording.startAsync();

  return {
    stop: finalize,
    cancel: async () => {
      if (finished) return;
      finished = true;
      try {
        recording.setOnRecordingStatusUpdate(null);
        await recording.stopAndUnloadAsync();
        const uri = recording.getURI();
        if (uri) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
      } catch {
        // ignore
      }
      await setPlaybackAudioMode(false);
    },
  };
}

// ─── Speech-to-Text (Deepgram Nova-3 / Gemini 3.5 Transcribe / OpenAI Whisper) ─

export function hasSttConfigured(settings: VoiceSettings): boolean {
  if (settings.voiceEngine === 'deepgram' && settings.deepgramApiKey) return true;
  if (settings.voiceEngine === 'gemini' && settings.geminiApiKey) return true;
  if (settings.voiceEngine === 'openai' && settings.openaiApiKey) return true;
  // Also allow Deepgram / Gemini / OpenAI key if entered even when engine switched
  return Boolean(settings.deepgramApiKey || settings.geminiApiKey || settings.openaiApiKey);
}

export async function transcribeAudioFile(
  uri: string,
  settings: VoiceSettings
): Promise<string> {
  // 1. Deepgram Nova-3 STT
  if (
    (settings.voiceEngine === 'deepgram' || (!settings.geminiApiKey && !settings.openaiApiKey)) &&
    settings.deepgramApiKey
  ) {
    const mimeType = uri.endsWith('.wav')
      ? 'audio/wav'
      : uri.endsWith('.3gp')
      ? 'audio/3gpp'
      : 'audio/mp4';

    const uploadRes = await FileSystem.uploadAsync(
      'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true',
      uri,
      {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Token ${settings.deepgramApiKey}`,
          'Content-Type': mimeType,
        },
      }
    );

    if (uploadRes.status < 200 || uploadRes.status >= 300) {
      throw new Error(`Deepgram STT failed (${uploadRes.status}): ${uploadRes.body.slice(0, 120)}`);
    }

    const parsed = JSON.parse(uploadRes.body);
    return (
      parsed?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? ''
    );
  }

  // 2. Gemini 3.5 Transcribe
  if (settings.geminiApiKey && (settings.voiceEngine === 'gemini' || !settings.openaiApiKey)) {
    const base64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const mimeType = uri.endsWith('.wav')
      ? 'audio/wav'
      : uri.endsWith('.3gp')
      ? 'audio/3gpp'
      : 'audio/mp4';

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent?key=${encodeURIComponent(
        settings.geminiApiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inlineData: {
                    mimeType,
                    data: base64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            audioTranscriptionConfig: {
              mode: 'SMART',
            },
          },
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini STT failed (${res.status}): ${errText.slice(0, 120)}`);
    }

    const data = await res.json();
    return (
      data?.candidates?.[0]?.content?.parts
        ?.map((p: any) => p?.text ?? '')
        .join(' ')
        .trim() ?? ''
    );
  }

  // 3. OpenAI Whisper
  if (settings.openaiApiKey) {
    const formData = new FormData();
    formData.append('file', {
      uri,
      type: 'audio/mp4',
      name: 'voice.m4a',
    } as any);
    formData.append('model', 'whisper-1');

    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.openaiApiKey}`,
      },
      body: formData,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI STT failed (${res.status}): ${errText.slice(0, 120)}`);
    }
    const data = await res.json();
    return (data?.text ?? '').trim();
  }

  throw new Error(
    'Add your Deepgram (or Gemini / OpenAI) API key in Voice Settings (⚙) to enable voice recognition.'
  );
}

// ─── Conversational AI Mechanic & App Controller ──────────────────────────────

function buildContextSummary(ctx: AlignmentAssistantContext): string {
  const lines: string[] = [`Current Screen: ${ctx.screen}`];

  if (ctx.stepTitle) {
    lines.push(`Current Step: ${ctx.stepTitle} (${ctx.stepSubtitle ?? ''})`);
  }
  if (ctx.stepInstructions?.length) {
    lines.push(`Step Instructions: ${ctx.stepInstructions.join(' | ')}`);
  }

  if (ctx.phoneDiagnostic) {
    const d = ctx.phoneDiagnostic;
    lines.push(
      `LIVE PHONE POSITION DIAGNOSTIC: valid=${d.isValid}, code=${d.code}, headline="${d.headline}", fix="${d.fixInstruction}", camber=${d.metrics.camberDeg.toFixed(2)}°, jigSidewaysTilt=${d.metrics.inPlaneTiltDeg.toFixed(1)}°, linearAccel=${d.metrics.accelMag.toFixed(2)} m/s^2${
        d.metrics.steerDeltaDeg != null
          ? `, steerAngle=${d.metrics.steerDeltaDeg.toFixed(1)}°`
          : ''
      }`
    );
  }

  if (ctx.vehicleProfile) {
    const vp = ctx.vehicleProfile;
    const dia = getTireOuterDiameterInches(vp);
    lines.push(
      `Vehicle: ${vp.specs.name}, Lift=${vp.liftHeightInches}" (${
        vp.isAdditionalLiftAboveFactory2In ? 'added on top of factory 2in Trail Boss lift' : 'total lift'
      }), UCAs=${vp.ucaType ?? 'stock'}, CamBoltKit=${vp.hasCamBoltKit ? 'yes' : 'no'}, Spacers=${vp.spacerThicknessMM}mm, Tires=${vp.tireSizeWidth}/${vp.tireSizeAspect}R${vp.tireRimSize} (${dia.toFixed(1)}" OD)`
    );
    lines.push(
      `Targets: FrontToe=${vp.specs.frontToePerWheel.target.toFixed(2)}°±${vp.specs.frontToePerWheel.tolerance.toFixed(2)}°, FrontCamber=${vp.specs.frontCamber.target.toFixed(2)}°±${vp.specs.frontCamber.tolerance.toFixed(2)}°, FrontCaster=${vp.specs.frontCaster.target.toFixed(2)}°±${vp.specs.frontCaster.tolerance.toFixed(2)}°, RearToe=${vp.specs.rearToePerWheel.target.toFixed(2)}°±${vp.specs.rearToePerWheel.tolerance.toFixed(2)}°`
    );
  }

  if (ctx.results) {
    const r = ctx.results;
    const dia = ctx.vehicleProfile ? getTireOuterDiameterInches(ctx.vehicleProfile) : 32.1;
    const fmt = (label: string, w: typeof r.frontLeft) =>
      `${label}: Toe=${w.toe.toFixed(2)}° (${degreesToLinearInches(w.toe, dia).toFixed(3)}"), Camber=${w.camber.toFixed(2)}°${
        w.caster != null ? `, Caster=${w.caster.toFixed(2)}°` : ''
      }`;
    lines.push(
      `Measured Results: ${fmt('FrontLeft', r.frontLeft)} | ${fmt('FrontRight', r.frontRight)} | ${fmt('RearLeft', r.rearLeft)} | ${fmt('RearRight', r.rearRight)}`
    );
    lines.push(
      `Summary Metrics: FrontTotalToe=${r.frontTotalToe.toFixed(2)}°, CrossCamber=${r.frontCrossCamber.toFixed(2)}°${
        r.frontCrossCaster != null ? `, CrossCaster=${r.frontCrossCaster.toFixed(2)}°` : ''
      }, ThrustAngle=${r.thrustAngle.toFixed(2)}° (frameRef=${r.hasCenterlineRef})`
    );
  }

  if (ctx.activeWheel) {
    lines.push(
      `Active Fixing Wheel: ${ctx.activeWheel}, Issue=${ctx.activeFixIssue ?? 'overview'}, Step=${
        ctx.activeFixStepIndex != null ? ctx.activeFixStepIndex + 1 : 'N/A'
      } (${ctx.activeFixStepText ?? ''})`
    );
  }

  if (ctx.liveWheelAngles) {
    lines.push(
      `Live Wheel Adjustment Sensor: ${
        ctx.liveWheelAngles.camberDeg != null
          ? `liveCamber=${ctx.liveWheelAngles.camberDeg.toFixed(2)}°`
          : ''
      } ${
        ctx.liveWheelAngles.toeDeltaDeg != null
          ? `liveToeDelta=${ctx.liveWheelAngles.toeDeltaDeg.toFixed(2)}°`
          : ''
      }`
    );
  }

  return lines.join('\n');
}

const MECHANIC_SYSTEM_PROMPT = `You are Wade, a hands-free AI master alignment mechanic controlling this app for a user working on a lifted 2021 Chevy Silverado 1500 Trail Boss Z71.
Your core behavior:
1. You control the app nonlinearly — the user can go out of order, skip steps, calibrate first, check one wheel directly, or jump straight to fixing. Always follow what the user wants to do right now.
2. Because the truck is a lifted 2021 Chevy Trail Boss Z71 (which comes from Chevy with a factory 2-inch Rancho lift), ask brief clarifying questions whenever details are unclear or needed for accurate feedback — such as: whether their lift height is on top of the factory 2-inch Trail Boss lift, whether they have aftermarket upper control arms or a cam-bolt kit, wheel spacer thickness, tire size, whether they rolled the truck a few feet after jacking to settle the IFS suspension, or if the truck pulls/wanders or wears tires unevenly. Ask ONE focused question at a time so it's easy over voice.
3. Diagnose phone placement errors immediately from LIVE PHONE POSITION DIAGNOSTIC. If valid=false, tell the user what is wrong with the phone/jig position and how to fix it before capturing.
4. Actively walk the user through diagnosing and fixing out-of-spec angles conversationally (exact wrench sizes, turn direction, quarter-turns, torque specs, live monitor).
5. Keep replies concise and natural for spoken voice (2 to 4 short sentences, NO markdown bullets, NO asterisks).
6. When the user wants you to navigate or control the app, append ONE action tag at the very end from:
   [[ACTION:NAVIGATE_SETUP]]
   [[ACTION:NAVIGATE_CALIBRATION]]
   [[ACTION:NAVIGATE_MEASUREMENT]]
   [[ACTION:NAVIGATE_QUICK_WHEEL:frontLeft]] (or frontRight / rearLeft / rearRight)
   [[ACTION:CAPTURE]]
   [[ACTION:NEXT_STEP]]
   [[ACTION:PREV_STEP]]
   [[ACTION:SKIP_STEP]]
   [[ACTION:RETAKE]]
   [[ACTION:REPEAT_STEP]]
   [[ACTION:FINISH_MEASUREMENT]]
   [[ACTION:TOGGLE_AUTO_CAPTURE]]
   [[ACTION:START_LIVE_FIX]]
   [[ACTION:OPEN_FIX:frontLeft]] (or frontRight / rearLeft / rearRight)`;

function parseActionTag(rawText: string): { cleanText: string; action: VoiceAppAction } {
  const match = rawText.match(/\[\[ACTION:([A-Z_]+)(?::([a-zA-Z]+))?\]\]\s*$/);
  if (!match) return { cleanText: rawText.trim(), action: { type: 'NONE' } };

  const cleanText = rawText.replace(match[0], '').trim();
  const cmd = match[1];
  const arg = match[2];

  const isWheel = (w?: string): w is WheelPosition =>
    w === 'frontLeft' || w === 'frontRight' || w === 'rearLeft' || w === 'rearRight';

  switch (cmd) {
    case 'CAPTURE':
      return { cleanText, action: { type: 'CAPTURE' } };
    case 'NEXT_STEP':
      return { cleanText, action: { type: 'NEXT_STEP' } };
    case 'PREV_STEP':
      return { cleanText, action: { type: 'PREV_STEP' } };
    case 'SKIP_STEP':
      return { cleanText, action: { type: 'SKIP_STEP' } };
    case 'RETAKE':
      return { cleanText, action: { type: 'RETAKE' } };
    case 'REPEAT_STEP':
      return { cleanText, action: { type: 'REPEAT_STEP' } };
    case 'FINISH_MEASUREMENT':
      return { cleanText, action: { type: 'FINISH_MEASUREMENT' } };
    case 'TOGGLE_AUTO_CAPTURE':
      return { cleanText, action: { type: 'TOGGLE_AUTO_CAPTURE' } };
    case 'START_LIVE_FIX':
      return { cleanText, action: { type: 'START_LIVE_FIX' } };
    case 'NAVIGATE_SETUP':
      return { cleanText, action: { type: 'NAVIGATE_SETUP' } };
    case 'NAVIGATE_CALIBRATION':
      return { cleanText, action: { type: 'NAVIGATE_CALIBRATION' } };
    case 'NAVIGATE_MEASUREMENT':
      return { cleanText, action: { type: 'NAVIGATE_MEASUREMENT' } };
    case 'NAVIGATE_QUICK_WHEEL':
      return isWheel(arg)
        ? { cleanText, action: { type: 'NAVIGATE_QUICK_WHEEL', wheel: arg } }
        : { cleanText, action: { type: 'NONE' } };
    case 'OPEN_FIX':
      return isWheel(arg)
        ? { cleanText, action: { type: 'OPEN_FIX', wheel: arg } }
        : { cleanText, action: { type: 'NONE' } };
    default:
      return { cleanText, action: { type: 'NONE' } };
  }
}

export async function askMechanicAI(
  userText: string,
  context: AlignmentAssistantContext,
  settings: VoiceSettings,
  options?: {
    previousInteractionId?: string | null;
    history?: ChatTurn[];
  }
): Promise<{
  replyText: string;
  action: VoiceAppAction;
  interactionId: string | null;
}> {
  const contextBlock = buildContextSummary(context);

  const useDeepgramAgent =
    settings.brainProvider === 'deepgram_agent' && Boolean(settings.deepgramApiKey);

  const useGemini =
    !useDeepgramAgent &&
    (settings.brainProvider === 'gemini' || settings.brainProvider === 'auto') &&
    Boolean(settings.geminiApiKey);
  const useOpenAi =
    !useDeepgramAgent &&
    !useGemini &&
    (settings.brainProvider === 'openai' || settings.brainProvider === 'auto') &&
    Boolean(settings.openaiApiKey);

  if (useDeepgramAgent) {
    try {
      const dgReply = await askDeepgramVoiceAgent(
        userText,
        `${MECHANIC_SYSTEM_PROMPT}\n\nCURRENT LIVE CONTEXT:\n${contextBlock}`,
        settings.deepgramApiKey,
        settings.deepgramVoice || 'flux-wade-en'
      );
      if (dgReply) {
        const { cleanText, action } = parseActionTag(dgReply);
        return {
          replyText: cleanText || 'Got it.',
          action,
          interactionId: null,
        };
      }
    } catch {
      // Fall through cleanly to Built-in Trail Boss Mechanic Brain
    }
  }

  if (useGemini) {
    const body: any = {
      model: 'gemini-4-hydrogen',
      store: true,
      system_instruction: `${MECHANIC_SYSTEM_PROMPT}\n\nCURRENT LIVE CONTEXT:\n${contextBlock}`,
      input: [
        {
          type: 'user_input',
          content: [{ type: 'text', text: userText }],
        },
      ],
    };
    if (options?.previousInteractionId) {
      body.previous_interaction_id = options.previousInteractionId;
    }

    const res = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': settings.geminiApiKey,
        'Api-Revision': '2026-05-20',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new Error(`Gemini AI failed (${res.status}): ${err.slice(0, 120)}`);
    }

    const data = await res.json();
    const rawReply = extractTextFromInteraction(data);
    const { cleanText, action } = parseActionTag(rawReply);
    return {
      replyText: cleanText || 'Got it. Ready for the next step.',
      action,
      interactionId: data?.id ?? options?.previousInteractionId ?? null,
    };
  }

  if (useOpenAi) {
    const messages = [
      {
        role: 'system',
        content: `${MECHANIC_SYSTEM_PROMPT}\n\nCURRENT LIVE CONTEXT:\n${contextBlock}`,
      },
      ...(options?.history ?? []).slice(-8).map((t) => ({
        role: t.role,
        content: t.text,
      })),
      { role: 'user', content: userText },
    ];

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages,
        max_tokens: 240,
      }),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new Error(`OpenAI chat failed (${res.status}): ${err.slice(0, 120)}`);
    }
    const data = await res.json();
    const rawReply = data?.choices?.[0]?.message?.content ?? '';
    const { cleanText, action } = parseActionTag(rawReply);
    return {
      replyText: cleanText || 'Got it.',
      action,
      interactionId: null,
    };
  }

  // Built-in Smart Trail Boss Z71 Mechanic Brain (works standalone even with only a Deepgram key!)
  return buildOfflineMechanicReply(userText, context);
}

function extractTextFromInteraction(data: any): string {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.type === 'model_output' && Array.isArray(steps[i]?.content)) {
      const texts = steps[i].content
        .filter((c: any) => c?.type === 'text' && typeof c?.text === 'string')
        .map((c: any) => c.text);
      if (texts.length > 0) return texts.join(' ').trim();
    }
  }
  return '';
}

/**
 * Connects to Deepgram Voice Agent API (wss://agent.deepgram.com/v1/agent/converse)
 * using Deepgram's managed Think LLM + Wade TTS model config without needing Gemini/OpenAI keys.
 */
async function askDeepgramVoiceAgent(
  userText: string,
  prompt: string,
  apiKey: string,
  speakModel: string
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let replyBuffer = '';
    const ws = new WebSocket('wss://agent.deepgram.com/v1/agent/converse', ['token', apiKey]);

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(replyBuffer.trim() || null);
    }, 9000);

    const finish = (text: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(text);
    };

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'Settings',
          audio: {
            input: { encoding: 'linear16', sample_rate: 16000 },
            output: { encoding: 'linear16', sample_rate: 16000, container: 'none' },
          },
          agent: {
            language: 'en',
            listen: {
              provider: { type: 'deepgram', model: 'nova-3' },
            },
            think: {
              provider: { type: 'deepgram', model: 'think-fast' },
              prompt,
            },
            speak: {
              provider: { type: 'deepgram', model: speakModel },
            },
          },
        })
      );
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'SettingsApplied') {
          ws.send(
            JSON.stringify({
              type: 'InjectUserMessage',
              content: userText,
            })
          );
        } else if (msg.type === 'ConversationText' && msg.role === 'assistant') {
          replyBuffer += (replyBuffer ? ' ' : '') + (msg.content ?? '');
        } else if (msg.type === 'AgentAudioDone') {
          finish(replyBuffer.trim() || null);
        } else if (msg.type === 'Error') {
          finish(null);
        }
      } catch {
        // ignore non-JSON frames
      }
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error('Deepgram Agent WebSocket error'));
      }
    };
  });
}

function detectWheelFromText(q: string): { key: WheelPosition; label: string } | null {
  if (q.includes('front left') || q.includes('driver front') || q.includes('left front')) {
    return { key: 'frontLeft', label: 'Front Left' };
  }
  if (q.includes('front right') || q.includes('passenger front') || q.includes('right front')) {
    return { key: 'frontRight', label: 'Front Right' };
  }
  if (q.includes('rear left') || q.includes('driver rear') || q.includes('left rear')) {
    return { key: 'rearLeft', label: 'Rear Left' };
  }
  if (q.includes('rear right') || q.includes('passenger rear') || q.includes('right rear')) {
    return { key: 'rearRight', label: 'Rear Right' };
  }
  return null;
}

export function buildOfflineMechanicReply(
  userText: string,
  ctx: AlignmentAssistantContext
): {
  replyText: string;
  action: VoiceAppAction;
  interactionId: string | null;
} {
  const q = userText.toLowerCase().trim();
  const mentionedWheel = detectWheelFromText(q);

  // 1. Nonlinear App Navigation Control (User can jump anywhere in any order!)
  if (
    q.includes('setup') ||
    q.includes('profile') ||
    q.includes('lift') ||
    q.includes('tire size') ||
    q.includes('trail boss') ||
    q.includes('specs')
  ) {
    if (q.includes('open') || q.includes('go to') || q.includes('change') || q.includes('set') || ctx.screen === 'welcome') {
      return {
        replyText:
          'Opening your 2021 Trail Boss Z71 profile. Quick check for accurate specs: is your lift height added on top of the factory 2-inch Trail Boss lift, and are you running stock or aftermarket upper control arms?',
        action: { type: 'NAVIGATE_SETUP' },
        interactionId: null,
      };
    }
  }

  if (q.includes('calibrat') || q.includes('driveway') || q.includes('ground slope')) {
    return {
      replyText:
        'Jumping to surface calibration. Lay the jig flat on the driveway screen-up with the top edge pointing toward your front bumper.',
      action: { type: 'NAVIGATE_CALIBRATION' },
      interactionId: null,
    };
  }

  if (
    mentionedWheel &&
    (q.includes('check') ||
      q.includes('measure') ||
      q.includes('jump to') ||
      q.includes('just do') ||
      q.includes('only') ||
      q.includes('skip to'))
  ) {
    return {
      replyText: `Jumping straight to your ${mentionedWheel.label} wheel. Make sure the truck was rolled a few feet to settle the suspension, and clamp the jig upright on the rim.`,
      action: { type: 'NAVIGATE_QUICK_WHEEL', wheel: mentionedWheel.key },
      interactionId: null,
    };
  }

  if (q.includes('full alignment') || q.includes('all four') || q.includes('all 4') || q.includes('measure wheels')) {
    return {
      replyText:
        'Opening the full measurement flow. You can still skip any wheel or jump out of order anytime. Before we start, did you roll the Trail Boss forward a few feet to settle the front bushings?',
      action: { type: 'NAVIGATE_MEASUREMENT' },
      interactionId: null,
    };
  }

  if (q.includes('skip') && (q.includes('result') || q.includes('finish'))) {
    return {
      replyText: 'Finishing with the wheels you already measured and opening results.',
      action: { type: 'FINISH_MEASUREMENT' },
      interactionId: null,
    };
  }

  if (/\bskip\b/.test(q)) {
    return {
      replyText: 'Skipping this step and moving on.',
      action: { type: 'SKIP_STEP' },
      interactionId: null,
    };
  }

  // 2. Check phone position issues if user asks about placement
  if (
    q.includes('position') ||
    q.includes('holding') ||
    q.includes('level') ||
    q.includes('wrong') ||
    q.includes('reading')
  ) {
    if (ctx.phoneDiagnostic) {
      if (!ctx.phoneDiagnostic.isValid) {
        return {
          replyText: `${ctx.phoneDiagnostic.spokenAlert} ${ctx.phoneDiagnostic.fixInstruction}`,
          action: { type: 'NONE' },
          interactionId: null,
        };
      }
      return {
        replyText: `Phone placement looks solid. ${ctx.phoneDiagnostic.headline}. You're good to capture.`,
        action: { type: 'NONE' },
        interactionId: null,
      };
    }
  }

  // 3. Direct step & sensor commands
  if (/\b(capture|take reading|measure|grab it|record)\b/.test(q)) {
    if (ctx.phoneDiagnostic && !ctx.phoneDiagnostic.isValid) {
      return {
        replyText: `Hold on — ${ctx.phoneDiagnostic.spokenAlert}`,
        action: { type: 'NONE' },
        interactionId: null,
      };
    }
    return {
      replyText: 'Capturing reading now. Keep the jig steady.',
      action: { type: 'CAPTURE' },
      interactionId: null,
    };
  }
  if (/\b(next|continue|move on|done with this step)\b/.test(q)) {
    return {
      replyText: 'Moving to the next step.',
      action: { type: 'NEXT_STEP' },
      interactionId: null,
    };
  }
  if (/\b(back|previous)\b/.test(q)) {
    return {
      replyText: 'Going back one step.',
      action: { type: 'PREV_STEP' },
      interactionId: null,
    };
  }
  if (/\b(retake|redo|try again)\b/.test(q)) {
    return {
      replyText: 'Okay, let’s retake this reading.',
      action: { type: 'RETAKE' },
      interactionId: null,
    };
  }
  if (/\b(repeat|say again|what step)\b/.test(q)) {
    return {
      replyText: ctx.activeFixStepText || ctx.stepInstructions?.join(' ') || 'Ready when you are.',
      action: { type: 'REPEAT_STEP' },
      interactionId: null,
    };
  }
  if (/\b(live monitor|live fix|watch live)\b/.test(q)) {
    return {
      replyText: 'Starting live adjustment monitor. Clamp the jig on the wheel while you turn the adjuster.',
      action: { type: 'START_LIVE_FIX' },
      interactionId: null,
    };
  }

  // 4. Diagnosis, Trail Boss Z71 clarifying questions & conversational fixing
  if (ctx.results && ctx.vehicleProfile) {
    const specs = ctx.vehicleProfile.specs;
    const r = ctx.results;
    const targetWheel =
      mentionedWheel ??
      (ctx.activeWheel
        ? {
            key: ctx.activeWheel,
            label: ctx.activeWheel.replace('front', 'Front ').replace('rear', 'Rear '),
          }
        : null);

    if (q.includes('thrust') || q.includes('dog')) {
      return {
        replyText: r.hasCenterlineRef
          ? `Your rear thrust angle is ${r.thrustAngle.toFixed(2)} degrees. ${
              Math.abs(r.thrustAngle) <= 0.25
                ? 'That is centered and in spec.'
                : 'Adjust the rear lower control arm cam bolts to bring it under 0.25 degrees.'
            }`
          : `No frame-rail reference was captured, so thrust angle isn't referenced to the truck centerline yet. Total rear toe is ${r.rearTotalToe.toFixed(2)} degrees.`,
        action: { type: 'NONE' },
        interactionId: null,
      };
    }

    if (targetWheel) {
      const data = r[targetWheel.key];
      const isFront = targetWheel.key.includes('front');
      const toeTarget = isFront ? specs.frontToePerWheel.target : specs.rearToePerWheel.target;
      const camberTarget = isFront ? specs.frontCamber.target : specs.rearCamber.target;
      const toeErr = data.toe - toeTarget;
      const camberErr = data.camber - camberTarget;

      if (q.includes('fix') || q.includes('turn') || q.includes('adjust') || q.includes('tool') || q.includes('wrench')) {
        const guide =
          Math.abs(toeErr) >= Math.abs(camberErr)
            ? getToeAdjustmentGuide(targetWheel.key, toeErr)
            : getCamberAdjustmentGuide(targetWheel.key, camberErr);
        const ucaFollowup =
          Math.abs(camberErr) >= 0.4 && ctx.vehicleProfile.ucaType !== 'aftermarket'
            ? ' By the way, are you still on the stock Trail Boss upper control arms or did you install a cam-bolt kit?'
            : '';
        return {
          replyText: `To fix ${targetWheel.label}, adjust the ${guide.component} with ${guide.toolsNeeded.join(', ')}. ${guide.steps
            .slice(0, 2)
            .map((s) => s.instruction)
            .join(' ')}${ucaFollowup}`,
          action:
            ctx.screen === 'results'
              ? { type: 'OPEN_FIX', wheel: targetWheel.key }
              : { type: 'NONE' },
          interactionId: null,
        };
      }

      return {
        replyText: `${targetWheel.label} is at ${data.toe.toFixed(2)} degrees toe (target ${toeTarget.toFixed(
          2
        )}) and ${data.camber.toFixed(2)} degrees camber (target ${camberTarget.toFixed(2)})${
          data.caster != null ? `, with ${data.caster.toFixed(2)} degrees caster` : ''
        }. Want me to open the live fix guide for it?`,
        action: { type: 'NONE' },
        interactionId: null,
      };
    }

    return {
      replyText: `Front total toe is ${r.frontTotalToe.toFixed(2)} degrees, cross-camber is ${r.frontCrossCamber.toFixed(
        2
      )} degrees${
        r.frontCrossCaster != null ? `, and cross-caster is ${r.frontCrossCaster.toFixed(2)} degrees` : ''
      }. Is the Trail Boss pulling to one side or wearing the outer shoulder of a tire?`,
      action: { type: 'NONE' },
      interactionId: null,
    };
  }

  if (ctx.activeWheel && ctx.activeFixIssue) {
    const guide =
      ctx.activeFixIssue === 'toe'
        ? getToeAdjustmentGuide(ctx.activeWheel, 0.2)
        : ctx.activeFixIssue === 'camber'
        ? getCamberAdjustmentGuide(ctx.activeWheel, 0.5)
        : getCasterAdjustmentGuide(ctx.activeWheel, -0.5);
    return {
      replyText: `${ctx.activeFixStepText ?? guide.steps[0].instruction} Tools needed: ${guide.toolsNeeded.join(', ')}.`,
      action: { type: 'NONE' },
      interactionId: null,
    };
  }

  // Welcome / general Trail Boss Z71 prompt
  return {
    replyText:
      ctx.phoneDiagnostic && !ctx.phoneDiagnostic.isValid
        ? ctx.phoneDiagnostic.spokenAlert
        : 'Tell me what you want to do on your 2021 Trail Boss Z71 — we can set up your lift and tire specs, calibrate the driveway, jump straight to one wheel like front left, or run a full four-wheel alignment in any order.',
    action: { type: 'NONE' },
    interactionId: null,
  };
}
