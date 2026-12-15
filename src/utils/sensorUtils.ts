import { Platform } from 'react-native';
import { DeviceMotion, DeviceMotionMeasurement, Magnetometer, MagnetometerMeasurement } from 'expo-sensors';
import {
  WheelOrientation,
  Vector3,
  toDeg,
  normalizeAzimuth360,
  normalizeAngle,
  vectorMagnitude,
  calculateRawCamberFromGravity,
  calculateInPlaneTiltFromGravity,
  calculateGroundSlopesFromGravity,
  calculateTiltCompensatedAzimuth,
} from './alignmentMath';

const SAMPLE_INTERVAL_MS = 50;    // 20 Hz
const SETTLE_DELAY_MS = 450;      // Wait for finger-tap vibration to die down
const CAPTURE_DURATION_MS = 2500; // 2.5 seconds of samples
const SAMPLES_TO_COLLECT = Math.floor(CAPTURE_DURATION_MS / SAMPLE_INTERVAL_MS);

let latestMag: Vector3 | null = null;
let magSubscription: { remove: () => void } | null = null;

export function startSensor(): void {
  try {
    DeviceMotion.setUpdateInterval(SAMPLE_INTERVAL_MS);
  } catch {
    // ignore on platforms where setUpdateInterval is unsupported (e.g. Web)
  }
  try {
    Magnetometer.setUpdateInterval(SAMPLE_INTERVAL_MS);
    if (!magSubscription) {
      magSubscription = Magnetometer.addListener((mag: MagnetometerMeasurement) => {
        latestMag = { x: mag.x, y: mag.y, z: mag.z };
      });
    }
  } catch {
    // ignore if Magnetometer isn't available on this platform
  }
}

export function stopSensor(): void {
  try {
    DeviceMotion.removeAllListeners();
  } catch {
    // expo-sensors Web does not implement _nativeModule.removeAllListeners
  }
  try {
    if (magSubscription) {
      magSubscription.remove();
      magSubscription = null;
    }
  } catch {
    magSubscription = null;
  }
  latestMag = null;
}

function extractPureGravity(m: DeviceMotionMeasurement): {
  gravity: Vector3;
  linearAccelMag: number;
} | null {
  const ag = m.accelerationIncludingGravity;
  if (!ag) return null;

  const a = m.acceleration;
  if (a) {
    const gravity: Vector3 = {
      x: ag.x - a.x,
      y: ag.y - a.y,
      z: ag.z - a.z,
    };
    const linearAccelMag = vectorMagnitude(a);
    return { gravity, linearAccelMag };
  }

  const agMag = vectorMagnitude(ag);
  return {
    gravity: { x: ag.x, y: ag.y, z: ag.z },
    linearAccelMag: Math.abs(agMag - DeviceMotion.Gravity),
  };
}

function motionToOrientation(m: DeviceMotionMeasurement): WheelOrientation | null {
  const gravInfo = extractPureGravity(m);
  const r = m.rotation;
  if (!gravInfo && r == null) return null;

  if (gravInfo) {
    const { gravity, linearAccelMag } = gravInfo;
    const gamma = calculateRawCamberFromGravity(gravity);
    const beta = calculateInPlaneTiltFromGravity(gravity);
    const slopes = calculateGroundSlopesFromGravity(gravity);

    // Prefer 3D tilt-compensated magnetometer azimuth (zero Euler gimbal lock at pitch = 90°)
    let alpha: number | null = null;
    let magneticFieldMag: number | undefined;
    if (latestMag) {
      const mMag = vectorMagnitude(latestMag);
      if (mMag > 5) {
        magneticFieldMag = mMag;
        alpha = calculateTiltCompensatedAzimuth(gravity, latestMag);
      }
    }

    // Fallback to DeviceMotion.rotation.alpha (converted from radians & CCW -> CW compass convention)
    if (alpha == null && r != null) {
      alpha = normalizeAzimuth360(-toDeg(r.alpha ?? 0));
    }

    return {
      alpha: alpha ?? 0,
      beta,
      gamma,
      gravity,
      groundCrossSlope: slopes.crossSlope,
      groundForeSlope: slopes.foreSlope,
      linearAccelMag,
      magneticFieldMag,
    };
  }

  // Fallback if accelerationIncludingGravity wasn't provided: convert radians -> degrees!
  return {
    alpha: normalizeAzimuth360(-toDeg(r!.alpha ?? 0)),
    beta: toDeg(r!.beta ?? 0),
    gamma: toDeg(r!.gamma ?? 0),
  };
}

export interface CaptureResult {
  samples: WheelOrientation[];
  durationMs: number;
}

export type CapturePhase = 'settling' | 'sampling';

/**
 * Waits briefly for finger-tap vibrations to settle, then collects sensor samples
 * for CAPTURE_DURATION_MS and resolves with all samples.
 */
export function captureSamples(
  onProgress: (progress: number, phase: CapturePhase) => void,
  skipSettleDelay = false
): Promise<CaptureResult> {
  return new Promise((resolve, reject) => {
    const samples: WheelOrientation[] = [];
    const startTime = Date.now();
    const settleMs = skipSettleDelay ? 0 : SETTLE_DELAY_MS;
    let settled = settleMs === 0;
    let samplingStartTime = startTime;
    let webSimInterval: ReturnType<typeof setInterval> | null = null;

    if (!settled) {
      onProgress(0, 'settling');
    }

    let subscription: { remove: () => void } = { remove: () => {} };
    try {
      subscription = DeviceMotion.addListener((measurement) => {
        const now = Date.now();
        if (!settled) {
          if (now - startTime < settleMs) {
            return;
          }
          settled = true;
          samplingStartTime = now;
        }

        const orientation = motionToOrientation(measurement);
        if (orientation == null) return;

        samples.push(orientation);
        const elapsed = now - samplingStartTime;
        onProgress(Math.min(elapsed / CAPTURE_DURATION_MS, 1.0), 'sampling');

        if (samples.length >= SAMPLES_TO_COLLECT) {
          clearTimeout(timeoutId);
          if (webSimInterval) clearInterval(webSimInterval);
          subscription.remove();
          resolve({ samples, durationMs: Date.now() - samplingStartTime });
        }
      });
    } catch {
      // ignore if native listener throws on web
    }

    // Desktop web browsers have no physical IMU; simulate realistic Trail Boss sensor stream for preview/portfolio
    if (Platform.OS === 'web') {
      setTimeout(() => {
        if (samples.length === 0) {
          subscription.remove();
          clearTimeout(timeoutId);
          let step = 0;
          const total = 24;
          webSimInterval = setInterval(() => {
            step += 1;
            const jitter = (Math.sin(step * 0.9) * 0.03);
            samples.push({
              alpha: 270.18 + jitter,
              beta: 0.4 + jitter,
              gamma: -0.78 + jitter,
              gravity: { x: 0.07, y: -9.804, z: -0.133 },
              groundCrossSlope: 0.4,
              groundForeSlope: 0.2,
              linearAccelMag: 0.03,
              magneticFieldMag: 45,
            });
            onProgress(Math.min(step / total, 1.0), 'sampling');
            if (step >= total) {
              if (webSimInterval) clearInterval(webSimInterval);
              resolve({ samples, durationMs: 1200 });
            }
          }, 50);
        }
      }, settleMs + 350);
    }

    const timeoutId = setTimeout(() => {
      subscription.remove();
      if (webSimInterval) clearInterval(webSimInterval);
      if (samples.length < 5) {
        reject(new Error('Not enough sensor data received. Is motion access enabled?'));
      } else {
        resolve({ samples, durationMs: Date.now() - samplingStartTime });
      }
    }, settleMs + CAPTURE_DURATION_MS + 2000);
  });
}

/** Single live reading for the live preview gauge during setup & measurement. */
export function subscribeToLiveOrientation(
  callback: (o: WheelOrientation) => void
): { remove: () => void } {
  let receivedReal = false;
  let simTimer: ReturnType<typeof setInterval> | null = null;
  let tick = 0;

  let sub: { remove: () => void } = { remove: () => {} };
  try {
    sub = DeviceMotion.addListener((m) => {
      const o = motionToOrientation(m);
      if (o) {
        receivedReal = true;
        callback(o);
      }
    });
  } catch {
    // ignore on platforms without native DeviceMotion listener
  }

  if (Platform.OS === 'web') {
    const startSim = setTimeout(() => {
      if (receivedReal) return;
      simTimer = setInterval(() => {
        tick += 1;
        const wobble = Math.sin(tick * 0.25) * 0.35;
        callback({
          alpha: 270.18 + wobble * 0.2,
          beta: 0.5 + wobble,
          gamma: -0.78 + wobble * 0.15,
          gravity: {
            x: 0.08 + wobble * 0.02,
            y: -9.804,
            z: -0.133 + wobble * 0.01,
          },
          groundCrossSlope: 0.4 + wobble * 0.1,
          groundForeSlope: 0.2 - wobble * 0.1,
          linearAccelMag: 0.04,
          magneticFieldMag: 45,
        });
      }, 100);
    }, 350);

    return {
      remove: () => {
        clearTimeout(startSim);
        if (simTimer) clearInterval(simTimer);
        try {
          sub.remove();
        } catch {
          // ignore
        }
      },
    };
  }

  return sub;
}

/**
 * Evaluates whether a rolling window of live samples is steady enough for auto-capture.
 */
export function isLiveWindowSteady(recentSamples: WheelOrientation[]): {
  steady: boolean;
  camberJitter: number;
  accelPeak: number;
} {
  if (recentSamples.length < 12) {
    return { steady: false, camberJitter: 99, accelPeak: 99 };
  }
  const gammas = recentSamples.map((s) => s.gamma);
  const meanG = gammas.reduce((a, b) => a + b, 0) / gammas.length;
  const camberJitter = Math.sqrt(
    gammas.reduce((a, g) => a + (g - meanG) ** 2, 0) / gammas.length
  );

  const alphas = recentSamples.map((s) => s.alpha);
  const refA = alphas[0];
  const alphaSpread = Math.max(...alphas.map((a) => Math.abs(normalizeAngle(a - refA))));

  const accelPeak = Math.max(...recentSamples.map((s) => s.linearAccelMag ?? 0));

  const steady = camberJitter < 0.09 && alphaSpread < 0.8 && accelPeak < 0.25;
  return { steady, camberJitter, accelPeak };
}

/** Check if DeviceMotion is available on this device. */
export async function checkSensorAvailability(): Promise<{
  motion: boolean;
  magnetometer: boolean;
}> {
  const [motion, magnetometer] = await Promise.all([
    DeviceMotion.isAvailableAsync(),
    Magnetometer.isAvailableAsync().catch(() => false),
  ]);
  return { motion, magnetometer };
}
