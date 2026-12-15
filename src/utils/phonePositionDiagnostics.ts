import {
  WheelOrientation,
  Vector3,
  vectorMagnitude,
  calculateRawCamberFromGravity,
  calculateInPlaneTiltFromGravity,
  calculateGroundSlopesFromGravity,
  normalizeAngle,
  checkMagneticInterference,
} from './alignmentMath';

export type MeasurementExpectedPose =
  | 'calibration_ground'
  | 'frame_rail'
  | 'wheel_upright'
  | 'caster_steer_left'
  | 'caster_steer_right';

export type DiagnosticSeverity = 'ok' | 'warning' | 'error';

export interface PhonePositionDiagnostic {
  isValid: boolean;
  severity: DiagnosticSeverity;
  code:
    | 'OK'
    | 'NO_GRAVITY'
    | 'MOVING'
    | 'NOT_FLAT_ON_GROUND'
    | 'FACE_DOWN'
    | 'GROUND_TOO_STEEP'
    | 'NOT_VERTICAL_ON_WHEEL'
    | 'PHONE_UPSIDE_DOWN'
    | 'JIG_TILTED_SIDEWAYS'
    | 'STEERING_NOT_TURNED'
    | 'STEERING_WRONG_DIRECTION';
  headline: string;
  fixInstruction: string;
  /** Short, natural sentence for TTS voice coaching */
  spokenAlert: string;
  metrics: {
    camberDeg: number;
    inPlaneTiltDeg: number;
    steerDeltaDeg?: number;
    accelMag: number;
  };
}

/**
 * Evaluates live phone orientation and motion against the expected physical pose
 * for the current alignment step, telling the user immediately if they are holding
 * or clamping the phone incorrectly and exactly how to fix it.
 */
export function diagnosePhonePosition(
  orientation: WheelOrientation | null,
  expectedPose: MeasurementExpectedPose,
  options?: {
    straightWheelAlpha?: number;
    baseline?: WheelOrientation;
  }
): PhonePositionDiagnostic {
  if (!orientation || !orientation.gravity) {
    return {
      isValid: false,
      severity: 'warning',
      code: 'NO_GRAVITY',
      headline: 'Waiting for motion sensor…',
      fixInstruction: 'Hold the phone steady for a moment while sensors initialize.',
      spokenAlert: 'Waiting for motion sensor data. Hold steady.',
      metrics: { camberDeg: 0, inPlaneTiltDeg: 0, accelMag: 0 },
    };
  }

  const g: Vector3 = orientation.gravity;
  const gMag = vectorMagnitude(g);
  const accelMag = orientation.linearAccelMag ?? 0;

  if (gMag < 1e-3) {
    return {
      isValid: false,
      severity: 'warning',
      code: 'NO_GRAVITY',
      headline: 'Sensor signal weak',
      fixInstruction: 'Ensure motion permissions are enabled and hold steady.',
      spokenAlert: 'Sensor signal is weak. Hold the phone steady.',
      metrics: { camberDeg: 0, inPlaneTiltDeg: 0, accelMag },
    };
  }

  const nx = g.x / gMag;
  const ny = g.y / gMag;
  const nz = g.z / gMag;

  const camberDeg = calculateRawCamberFromGravity(g);
  const inPlaneTiltDeg = calculateInPlaneTiltFromGravity(g);
  const slopes = calculateGroundSlopesFromGravity(g);

  // ── 1. Ground Calibration Pose (Phone flat, screen UP) ─────────────────────
  if (expectedPose === 'calibration_ground') {
    // When flat screen-up, gravity pulls along -Z (nz ≈ -1).
    if (nz > 0.3) {
      return {
        isValid: false,
        severity: 'error',
        code: 'FACE_DOWN',
        headline: 'Phone is face down',
        fixInstruction: 'Flip the phone so the screen faces straight UP toward the sky.',
        spokenAlert: 'Your phone is face down. Flip it over so the screen faces straight up.',
        metrics: { camberDeg, inPlaneTiltDeg, accelMag },
      };
    }

    // Check if phone is tilted more than ~25° from flat (|nz| < cos(25°) ≈ 0.906)
    if (nz > -0.88) {
      return {
        isValid: false,
        severity: 'error',
        code: 'NOT_FLAT_ON_GROUND',
        headline: 'Phone is not flat on the ground',
        fixInstruction:
          'Lay the jig flat on the driveway next to the truck with the screen facing UP and the top edge pointing toward the front of the truck.',
        spokenAlert:
          'Your phone is tilted instead of flat on the ground. Set the jig flat on the driveway with the screen facing up.',
        metrics: { camberDeg, inPlaneTiltDeg, accelMag },
      };
    }

    const totalSlope = Math.sqrt(slopes.crossSlope ** 2 + slopes.foreSlope ** 2);
    if (totalSlope > 12) {
      return {
        isValid: false,
        severity: 'error',
        code: 'GROUND_TOO_STEEP',
        headline: `Surface slope too steep (${totalSlope.toFixed(1)}°)`,
        fixInstruction:
          'This reads over 12° of slope — make sure you are not holding the phone in your hand, and park on a flatter surface.',
        spokenAlert: `Surface slope is ${totalSlope.toFixed(0)} degrees, which is too steep. Set the phone down flat on the driveway.`,
        metrics: { camberDeg, inPlaneTiltDeg, accelMag },
      };
    }

    if (accelMag > 0.25) {
      return {
        isValid: false,
        severity: 'warning',
        code: 'MOVING',
        headline: 'Phone is moving',
        fixInstruction: 'Set the jig down on the ground and take your hands off before capturing.',
        spokenAlert: 'Movement detected. Let go of the phone so it sits still on the ground.',
        metrics: { camberDeg, inPlaneTiltDeg, accelMag },
      };
    }

    return {
      isValid: true,
      severity: 'ok',
      code: 'OK',
      headline: 'Flat on ground — ready to capture',
      fixInstruction: `Cross-slope ${slopes.crossSlope.toFixed(2)}°, fore-aft ${slopes.foreSlope.toFixed(2)}°.`,
      spokenAlert: 'Phone position looks good. Ready to capture.',
      metrics: { camberDeg, inPlaneTiltDeg, accelMag },
    };
  }

  // ── 2. Upright Wheel / Frame Rail Pose ─────────────────────────────────────
  // Phone must be upright portrait against wheel rim / frame rail:
  //   gravity pulls toward -Y (ny ≈ -1), screen normal Z near horizontal (|nz| small).

  // Check if phone is upside down (ny > 0.35)
  if (ny > 0.35) {
    return {
      isValid: false,
      severity: 'error',
      code: 'PHONE_UPSIDE_DOWN',
      headline: 'Phone is upside down',
      fixInstruction: 'Flip the phone in the jig tray so the top of the phone points UP (12 o’clock).',
      spokenAlert: 'Your phone is upside down in the tray. Flip it so the top edge points up.',
      metrics: { camberDeg, inPlaneTiltDeg, accelMag },
    };
  }

  // Check if phone is lying flat or leaned way over (> 25° off vertical plane: |nz| > sin(25°) ≈ 0.423)
  if (Math.abs(nz) > 0.42) {
    const directionHint =
      nz < 0
        ? 'tilted backward toward the sky'
        : 'tilted forward face-down';
    return {
      isValid: false,
      severity: 'error',
      code: 'NOT_VERTICAL_ON_WHEEL',
      headline: `Phone not upright against wheel (${Math.abs(camberDeg).toFixed(1)}°)`,
      fixInstruction: `The phone is ${directionHint} (${Math.abs(camberDeg).toFixed(1)}°). Press the jig flat against the vertical wheel rim face with the screen facing outward.`,
      spokenAlert: `Phone is ${directionHint} at ${Math.abs(camberDeg).toFixed(0)} degrees. Press the jig flat against the vertical wheel rim.`,
      metrics: { camberDeg, inPlaneTiltDeg, accelMag },
    };
  }

  // Check if phone is rotated sideways in the wheel plane (landscape / crooked jig clocking > 10°)
  if (Math.abs(inPlaneTiltDeg) > 10) {
    const dir = inPlaneTiltDeg > 0 ? 'counter-clockwise' : 'clockwise';
    return {
      isValid: false,
      severity: 'error',
      code: 'JIG_TILTED_SIDEWAYS',
      headline: `Jig crooked sideways (${Math.abs(inPlaneTiltDeg).toFixed(1)}°)`,
      fixInstruction: `The phone is tilted ${Math.abs(inPlaneTiltDeg).toFixed(1)}° sideways (not upright portrait). Rotate the jig ${dir} until the top edge is near 12 o'clock.`,
      spokenAlert: `The jig is tilted ${Math.abs(inPlaneTiltDeg).toFixed(0)} degrees sideways. Rotate it ${dir} so the phone stands straight up.`,
      metrics: { camberDeg, inPlaneTiltDeg, accelMag },
    };
  }

  // ── 3. Caster Steering Lock Validation ─────────────────────────────────────
  let steerDeltaDeg: number | undefined;
  if (
    (expectedPose === 'caster_steer_left' || expectedPose === 'caster_steer_right') &&
    options?.straightWheelAlpha != null
  ) {
    // Turning steering wheel LEFT decreases compass azimuth (CCW from top-down => negative delta)
    // Turning steering wheel RIGHT increases compass azimuth (CW from top-down => positive delta)
    steerDeltaDeg = normalizeAngle(orientation.alpha - options.straightWheelAlpha);
    const absSteer = Math.abs(steerDeltaDeg);

    if (absSteer < 10) {
      const neededDir = expectedPose === 'caster_steer_left' ? 'LEFT' : 'RIGHT';
      return {
        isValid: false,
        severity: 'warning',
        code: 'STEERING_NOT_TURNED',
        headline: `Steer ${neededDir} (currently ${absSteer.toFixed(1)}°)`,
        fixInstruction: `Turn the steering wheel toward full ${neededDir} lock (at least 18°–20° wheel turn) while holding the jig flat on the rim.`,
        spokenAlert: `I only see ${absSteer.toFixed(0)} degrees of turn. Steer toward full ${neededDir.toLowerCase()} lock before capturing.`,
        metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
      };
    }

    // Check direction: Left turn => negative delta, Right turn => positive delta
    if (expectedPose === 'caster_steer_left' && steerDeltaDeg > 8) {
      return {
        isValid: false,
        severity: 'error',
        code: 'STEERING_WRONG_DIRECTION',
        headline: `Steered RIGHT instead of LEFT (+${absSteer.toFixed(1)}°)`,
        fixInstruction:
          'The wheel is turned to the RIGHT, but this step requires FULL LEFT LOCK. Turn the steering wheel all the way LEFT.',
        spokenAlert:
          'Careful, the wheels are turned right instead of left. Turn the steering wheel to full left lock.',
        metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
      };
    }

    if (expectedPose === 'caster_steer_right' && steerDeltaDeg < -8) {
      return {
        isValid: false,
        severity: 'error',
        code: 'STEERING_WRONG_DIRECTION',
        headline: `Steered LEFT instead of RIGHT (-${absSteer.toFixed(1)}°)`,
        fixInstruction:
          'The wheel is turned to the LEFT, but this step requires FULL RIGHT LOCK. Turn the steering wheel all the way RIGHT.',
        spokenAlert:
          'Careful, the wheels are turned left instead of right. Turn the steering wheel to full right lock.',
        metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
      };
    }
  }

  // ── 4. Motion / Sidewall Bounce Check ──────────────────────────────────────
  if (accelMag > 0.28) {
    return {
      isValid: false,
      severity: 'warning',
      code: 'MOVING',
      headline: 'Movement detected — hold steady',
      fixInstruction:
        'Keep the jig pressed firmly against the metal wheel rim (not the rubber tire sidewall) and hold steady.',
      spokenAlert: 'Movement detected. Hold the jig firmly against the metal rim and keep still.',
      metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
    };
  }

  // ── 5. Magnetic Interference Warning (steel brake rotor / axle bias) ───────
  const magCheck = checkMagneticInterference(orientation, options?.baseline);
  if (magCheck.distorted) {
    return {
      isValid: true,
      severity: 'warning',
      code: 'OK',
      headline: `Metal magnetic interference (+${magCheck.deltaPct.toFixed(0)}%)`,
      fixInstruction:
        'Camber is unaffected (gravity-only), but nearby steel may slightly skew magnetic toe. You can cross-check toe with a tape measure on Results.',
      spokenAlert: 'Heads up, metal near this wheel is shifting the compass. Camber is accurate, and you can cross check toe with a tape measure.',
      metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
    };
  }

  return {
    isValid: true,
    severity: 'ok',
    code: 'OK',
    headline:
      steerDeltaDeg != null
        ? `Positioned well — ${Math.abs(steerDeltaDeg).toFixed(1)}° sweep`
        : 'Jig vertical & steady — ready',
    fixInstruction:
      Math.abs(inPlaneTiltDeg) > 4
        ? `Slight ${Math.abs(inPlaneTiltDeg).toFixed(1)}° clocking (still valid thanks to 3D gravity).`
        : 'Seated upright on wheel face.',
    spokenAlert: 'Position looks good and steady.',
    metrics: { camberDeg, inPlaneTiltDeg, steerDeltaDeg, accelMag },
  };
}
