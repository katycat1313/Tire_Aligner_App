export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export interface WheelOrientation {
  /** Tilt-compensated wheel outward-normal azimuth in degrees (-180..180 or 0..360) */
  alpha: number;
  /** In-plane pitch / fore-aft tilt in degrees (-180..180) */
  beta: number;
  /** Gravity-based screen-normal tilt from vertical in degrees (-90..90) */
  gamma: number;
  /** 3D gravity vector in phone coords (points downward along gravity) */
  gravity?: Vector3;
  /** Measured lateral cross-slope during ground calibration (+ = slopes down toward right/passenger side) */
  groundCrossSlope?: number;
  /** Measured fore-aft slope during ground calibration (+ = slopes down toward front of vehicle) */
  groundForeSlope?: number;
  /** Magnitude of user linear acceleration during sample (m/s^2) — used to reject hand shake/bumps */
  linearAccelMag?: number;
  /** Ambient magnetic field strength in microtesla (uT) — used to detect metal/rotor compass distortion */
  magneticFieldMag?: number;
}

export interface MeasurementQuality {
  rating: 'excellent' | 'good' | 'fair' | 'poor';
  message: string;
}

export interface WheelMeasurement {
  orientation: WheelOrientation;
  sampleCount: number;
  validSampleCount: number;
  rejectedCount: number;
  stdDevCamber: number; // quality indicator (degrees)
  stdDevToe: number;    // quality indicator (degrees)
  quality: MeasurementQuality;
}

export interface AlignmentResults {
  frontLeft: WheelAlignmentData;
  frontRight: WheelAlignmentData;
  rearLeft: WheelAlignmentData;
  rearRight: WheelAlignmentData;
  /** Rear thrust angle relative to vehicle centerline (+ = rear pushes right) */
  thrustAngle: number;
  /** True if a frame-rail / centerline reference was captured to anchor thrust angle */
  hasCenterlineRef: boolean;
  /** Total front toe (FL + FR) in degrees (+ = toe-in) */
  frontTotalToe: number;
  /** Total rear toe (RL + RR) in degrees (+ = toe-in) */
  rearTotalToe: number;
  /** Cross-camber (FL - FR) in degrees */
  frontCrossCamber: number;
  /** Cross-caster (FL - FR) in degrees */
  frontCrossCaster?: number;
}

export interface WheelAlignmentData {
  camber: number;
  toe: number;
  caster?: number;
  measuredSweepLeftDeg?: number;
  measuredSweepRightDeg?: number;
  casterUsedMeasuredSweep?: boolean;
  casterLeftLock?: WheelOrientation;
  casterRightLock?: WheelOrientation;
}

// ─── Angle & Vector Math Helpers ──────────────────────────────────────────────

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function normalizeAngle(angle: number): number {
  let a = angle % 360;
  if (a >= 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

export function normalizeAzimuth360(angle: number): number {
  const a = angle % 360;
  return a < 0 ? a + 360 : a;
}

export function vectorMagnitude(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

// Circular mean — correctly handles 0°/360° and ±180° wraparound
export function circularMean(angles: number[]): number {
  if (angles.length === 0) return 0;
  const sinSum = angles.reduce((s, a) => s + Math.sin(toRad(a)), 0);
  const cosSum = angles.reduce((s, a) => s + Math.cos(toRad(a)), 0);
  return toDeg(Math.atan2(sinSum / angles.length, cosSum / angles.length));
}

function circularStdDev(angles: number[], meanDeg: number): number {
  if (angles.length <= 1) return 0;
  const diffs = angles.map((a) => normalizeAngle(a - meanDeg));
  const variance = diffs.reduce((s, d) => s + d * d, 0) / diffs.length;
  return Math.sqrt(variance);
}

function stdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * MAD (Median Absolute Deviation) outlier filter.
 * Rejects samples farther than 2.5 * scaled-MAD from the median,
 * with a minimum floor of 0.08 deg so ultra-quiet sensors don't over-prune.
 */
function filterOutliersMAD(values: number[], minThreshold = 0.08): boolean[] {
  if (values.length < 6) return values.map(() => true);
  const med = median(values);
  const absDevs = values.map((v) => Math.abs(v - med));
  const mad = median(absDevs);
  const scaledMad = mad * 1.4826;
  const cutoff = Math.max(2.5 * scaledMad, minThreshold);
  return values.map((v) => Math.abs(v - med) <= cutoff);
}

// ─── 3D Gravity-Vector Inclination (Gimbal-Lock Free) ─────────────────────────

/**
 * Computes raw wheel camber (degrees) directly from the 3D gravity vector.
 * Phone is clamped with screen facing OUTWARD away from wheel.
 * Positive camber = top of wheel tilted outward = screen tilted slightly downward -> g.z > 0.
 * Completely immune to Euler gimbal lock and jig clocking angle around the wheel axle.
 */
export function calculateRawCamberFromGravity(gravity: Vector3): number {
  const mag = vectorMagnitude(gravity);
  if (mag < 1e-3) return 0;
  return toDeg(Math.asin(clamp(gravity.z / mag, -1, 1)));
}

/**
 * Computes in-plane jig clocking angle (degrees) when upright against a wheel.
 * 0° = phone perfectly vertical portrait; + = top edge tilted right.
 */
export function calculateInPlaneTiltFromGravity(gravity: Vector3): number {
  const mag = vectorMagnitude(gravity);
  if (mag < 1e-3) return 0;
  return toDeg(Math.asin(clamp(gravity.x / mag, -1, 1)));
}

/**
 * Computes driveway cross-slope and fore-aft slope when phone lies flat screen-UP
 * with the top edge (+Y) pointing toward the FRONT of the vehicle.
 *   groundCrossSlope > 0: driveway slopes down toward the RIGHT (passenger) side
 *   groundForeSlope  > 0: driveway slopes down toward the FRONT of the vehicle
 */
export function calculateGroundSlopesFromGravity(gravity: Vector3): {
  crossSlope: number;
  foreSlope: number;
} {
  const mag = vectorMagnitude(gravity);
  if (mag < 1e-3) return { crossSlope: 0, foreSlope: 0 };
  return {
    crossSlope: toDeg(Math.asin(clamp(gravity.x / mag, -1, 1))),
    foreSlope: toDeg(Math.asin(clamp(gravity.y / mag, -1, 1))),
  };
}

/**
 * Computes tilt-compensated compass azimuth (0..360 deg, clockwise from North)
 * of the phone's screen normal (+Z) when upright, or top edge (+Y) when flat on ground.
 * Uses the 3D TRIAD projection with gravity + magnetometer — zero Euler gimbal lock!
 */
export function calculateTiltCompensatedAzimuth(
  gravity: Vector3,
  magneticField: Vector3
): number | null {
  const gMag = vectorMagnitude(gravity);
  const mMag = vectorMagnitude(magneticField);
  if (gMag < 1e-3 || mMag < 1e-3) return null;

  // Unit UP vector (opposite of downward gravity)
  const ux = -gravity.x / gMag;
  const uy = -gravity.y / gMag;
  const uz = -gravity.z / gMag;

  // Project magnetic vector onto horizontal plane (orthogonal to UP)
  const mDotU = magneticField.x * ux + magneticField.y * uy + magneticField.z * uz;
  let nx = magneticField.x - mDotU * ux;
  let ny = magneticField.y - mDotU * uy;
  let nz = magneticField.z - mDotU * uz;
  const nMag = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (nMag < 1e-3) return null;
  nx /= nMag;
  ny /= nMag;
  nz /= nMag;

  // Horizontal East unit vector: East = North x Up
  const ex = ny * uz - nz * uy;
  const ey = nz * ux - nx * uz;
  const ez = nx * uy - ny * ux;

  // Determine whether phone is flat on ground (|uz| > 0.707) or upright against wheel
  const isFlat = Math.abs(uz) > 0.707;
  // Target vector in phone coords: +Y (top edge) when flat on ground, +Z (screen normal) when upright
  const tx = 0;
  const ty = isFlat ? 1 : 0;
  const tz = isFlat ? 0 : 1;

  // Project target vector onto horizontal plane
  const tDotU = tx * ux + ty * uy + tz * uz;
  const hx = tx - tDotU * ux;
  const hy = ty - tDotU * uy;
  const hz = tz - tDotU * uz;
  const hMag = Math.sqrt(hx * hx + hy * hy + hz * hz);
  if (hMag < 1e-3) return null;

  const hDotE = (hx * ex + hy * ey + hz * ez) / hMag;
  const hDotN = (hx * nx + hy * ny + hz * nz) / hMag;

  return normalizeAzimuth360(toDeg(Math.atan2(hDotE, hDotN)));
}

// ─── Sample Averaging & Outlier Rejection ─────────────────────────────────────

export function averageOrientations(samples: WheelOrientation[]): WheelMeasurement {
  if (samples.length === 0) {
    const empty: WheelOrientation = { alpha: 0, beta: 0, gamma: 0 };
    return {
      orientation: empty,
      sampleCount: 0,
      validSampleCount: 0,
      rejectedCount: 0,
      stdDevCamber: 99,
      stdDevToe: 99,
      quality: { rating: 'poor', message: 'No sensor samples collected' },
    };
  }

  // Step 1: Filter out motion-spike samples (hand bump / vibration)
  const ACCEL_THRESHOLD = 0.35; // m/s^2
  let calmSamples = samples.filter(
    (s) => s.linearAccelMag == null || s.linearAccelMag <= ACCEL_THRESHOLD
  );
  if (calmSamples.length < Math.min(10, samples.length)) {
    // Fallback: keep calmest 70% sorted by linearAccelMag
    calmSamples = [...samples]
      .sort((a, b) => (a.linearAccelMag ?? 0) - (b.linearAccelMag ?? 0))
      .slice(0, Math.max(1, Math.ceil(samples.length * 0.7)));
  }

  // Step 2: MAD outlier rejection on camber (gamma) and unwrapped azimuth (alpha)
  const rawGammas = calmSamples.map((s) =>
    s.gravity ? calculateRawCamberFromGravity(s.gravity) : s.gamma
  );
  const approxAlphaMean = circularMean(calmSamples.map((s) => s.alpha));
  const unwrappedAlphas = calmSamples.map((s) => normalizeAngle(s.alpha - approxAlphaMean));

  const gammaMask = filterOutliersMAD(rawGammas, 0.08);
  const alphaMask = filterOutliersMAD(unwrappedAlphas, 0.15);

  let validSamples = calmSamples.filter((_, i) => gammaMask[i] && alphaMask[i]);
  if (validSamples.length < Math.min(5, calmSamples.length)) {
    validSamples = calmSamples;
  }

  const validGammas = validSamples.map((s) =>
    s.gravity ? calculateRawCamberFromGravity(s.gravity) : s.gamma
  );
  const validAlphas = validSamples.map((s) => s.alpha);
  const validBetas = validSamples.map((s) => s.beta);

  const meanAlpha = normalizeAzimuth360(circularMean(validAlphas));
  const meanBeta = validBetas.reduce((sum, b) => sum + b, 0) / validBetas.length;
  const meanGamma = validGammas.reduce((sum, g) => sum + g, 0) / validGammas.length;

  // Average gravity vector if present
  const gravSamples = validSamples.filter((s) => s.gravity != null);
  let meanGravity: Vector3 | undefined;
  let groundCrossSlope: number | undefined;
  let groundForeSlope: number | undefined;

  if (gravSamples.length > 0) {
    meanGravity = {
      x: gravSamples.reduce((s, o) => s + o.gravity!.x, 0) / gravSamples.length,
      y: gravSamples.reduce((s, o) => s + o.gravity!.y, 0) / gravSamples.length,
      z: gravSamples.reduce((s, o) => s + o.gravity!.z, 0) / gravSamples.length,
    };
    const slopes = calculateGroundSlopesFromGravity(meanGravity);
    groundCrossSlope = slopes.crossSlope;
    groundForeSlope = slopes.foreSlope;
  }

  const magSamples = validSamples.filter((s) => s.magneticFieldMag != null);
  const meanMagField =
    magSamples.length > 0
      ? magSamples.reduce((s, o) => s + o.magneticFieldMag!, 0) / magSamples.length
      : undefined;

  const stdDevCamber = stdDev(validGammas);
  const stdDevToe = circularStdDev(validAlphas, meanAlpha);

  const measurement: WheelMeasurement = {
    orientation: {
      alpha: meanAlpha,
      beta: meanBeta,
      gamma: meanGamma,
      gravity: meanGravity,
      groundCrossSlope,
      groundForeSlope,
      magneticFieldMag: meanMagField,
    },
    sampleCount: samples.length,
    validSampleCount: validSamples.length,
    rejectedCount: samples.length - validSamples.length,
    stdDevCamber,
    stdDevToe,
    quality: { rating: 'excellent', message: '' },
  };
  measurement.quality = assessMeasurementQuality(measurement);
  return measurement;
}

// ─── Camber ───────────────────────────────────────────────────────────────────
// Phone is held with screen facing OUTWARD from the wheel on BOTH left and right sides.
// Positive camber = top of wheel tilted outward away from truck.
// Ground cross-slope (+ = slopes down toward right side) shifts gravity-measured
// left camber by -crossSlope and right camber by +crossSlope, so compensation
// adds +crossSlope on the left wheel and subtracts -crossSlope on the right wheel.

export function calculateCamber(
  wheel: WheelOrientation,
  baseline: WheelOrientation,
  isLeftSide: boolean
): number {
  const rawCamber = wheel.gravity
    ? calculateRawCamberFromGravity(wheel.gravity)
    : wheel.gamma;

  const crossSlope =
    baseline.groundCrossSlope ??
    (baseline.gravity ? calculateGroundSlopesFromGravity(baseline.gravity).crossSlope : baseline.gamma);

  return isLeftSide ? rawCamber + crossSlope : rawCamber - crossSlope;
}

// ─── Wheel Forward Heading, Thrust Line, Toe, & Thrust Angle ──────────────────
// Because the phone screen faces OUTWARD on opposite sides of the truck:
//   Left wheel outward normal points 90° CCW from vehicle forward  => forward = alpha + 90°
//   Right wheel outward normal points 90° CW from vehicle forward  => forward = alpha - 90°

export function wheelForwardHeading(
  wheel: WheelOrientation,
  isLeftSide: boolean
): number {
  return normalizeAngle(wheel.alpha + (isLeftSide ? 90 : -90));
}

export function calculateThrustLine(
  rearLeft: WheelOrientation,
  rearRight: WheelOrientation
): number {
  const rlForward = wheelForwardHeading(rearLeft, true);
  const rrForward = wheelForwardHeading(rearRight, false);
  return normalizeAngle(circularMean([rlForward, rrForward]));
}

export function calculateThrustAngle(
  rearLeft: WheelOrientation,
  rearRight: WheelOrientation,
  vehicleCenterlineHeading?: number
): number {
  if (vehicleCenterlineHeading == null) {
    // Without an independent vehicle centerline (frame rail) reference,
    // rear thrust angle relative to vehicle centerline cannot be separated from parking heading.
    return 0;
  }
  const thrustLine = calculateThrustLine(rearLeft, rearRight);
  return normalizeAngle(thrustLine - vehicleCenterlineHeading);
}

/**
 * Individual wheel toe relative to a reference heading (thrust line or vehicle centerline).
 * Sign convention: positive = toe-in (front of tire angled inward toward centerline), negative = toe-out.
 */
export function calculateToe(
  wheel: WheelOrientation,
  referenceHeading: number,
  isLeftSide: boolean
): number {
  const forward = wheelForwardHeading(wheel, isLeftSide);
  const deviation = normalizeAngle(forward - referenceHeading);
  // Left wheel: positive deviation = angled right (toward centerline) = toe-in (+)
  // Right wheel: negative deviation = angled left (toward centerline) = toe-in (+)
  return isLeftSide ? deviation : -deviation;
}

export function calculateRearToe(
  rearWheel: WheelOrientation,
  referenceHeading: number,
  isLeftSide: boolean
): number {
  return calculateToe(rearWheel, referenceHeading, isLeftSide);
}

/**
 * Converts a front-of-tire minus rear-of-tire tape-measure difference (in inches)
 * across the tire outer diameter into total toe degrees (+ = toe-in, - = toe-out).
 * Positive total toe = rear of tires wider than front of tires (rearDist - frontDist > 0).
 */
export function calculateTapeMeasureTotalToeDeg(
  frontEdgeDistanceInches: number,
  rearEdgeDistanceInches: number,
  tireDiameterInches: number
): number {
  if (tireDiameterInches <= 0) return 0;
  const diff = rearEdgeDistanceInches - frontEdgeDistanceInches;
  const ratio = clamp(diff / tireDiameterInches, -1, 1);
  return toDeg(Math.asin(ratio));
}

/**
 * Checks whether a wheel's ambient magnetic field strength deviates > 25% from
 * ground baseline (indicating nearby steel rotor/hub distortion of magnetometer toe).
 */
export function checkMagneticInterference(
  wheel: WheelOrientation,
  baseline?: WheelOrientation
): { distorted: boolean; deltaPct: number } {
  if (!wheel.magneticFieldMag || !baseline?.magneticFieldMag || baseline.magneticFieldMag < 5) {
    return { distorted: false, deltaPct: 0 };
  }
  const deltaPct =
    (Math.abs(wheel.magneticFieldMag - baseline.magneticFieldMag) /
      baseline.magneticFieldMag) *
    100;
  return { distorted: deltaPct > 25, deltaPct };
}

// ─── Caster (SAE J670e Steering-Sweep Formula) ────────────────────────────────
// Positive caster = steering axis tilted rearward at top.
// On Left wheel: steering LEFT turns front of wheel outward (camber goes +), steering RIGHT goes -.
// On Right wheel: steering RIGHT turns front of wheel outward (camber goes +), steering LEFT goes -.

export function calculateCaster(
  camberSteeredOut: number,
  camberSteeredIn: number,
  sweepAngleDegrees: number = 20
): number {
  const denom = 2 * Math.sin(toRad(sweepAngleDegrees));
  if (Math.abs(denom) < 1e-6) return 0;
  return (camberSteeredOut - camberSteeredIn) / denom;
}

/**
 * Exact asymmetric SAE J670e caster formula using the actual measured left & right
 * steering sweep angles (accounts for Ackermann geometry and full-lock sweeps > 20°).
 */
export function calculateAsymmetricCaster(
  camberAtLeftLock: number,
  camberAtRightLock: number,
  leftSweepDeg: number,
  rightSweepDeg: number,
  isLeftSide: boolean
): number {
  const camberOut = isLeftSide ? camberAtLeftLock : camberAtRightLock;
  const camberIn = isLeftSide ? camberAtRightLock : camberAtLeftLock;
  const denom = Math.sin(toRad(leftSweepDeg)) + Math.sin(toRad(rightSweepDeg));
  if (Math.abs(denom) < 1e-6) return 0;
  return (camberOut - camberIn) / denom;
}

// ─── Quality assessment ───────────────────────────────────────────────────────

export function assessMeasurementQuality(
  measurement: Pick<WheelMeasurement, 'stdDevCamber' | 'stdDevToe' | 'validSampleCount'>
): MeasurementQuality {
  if (measurement.validSampleCount < 8) {
    return { rating: 'poor', message: 'Too few stable samples — hold steady and retake' };
  }
  // Camber precision is critical (~0.1 deg); magnetometer yaw has higher raw jitter (~0.3 deg)
  const camberStd = measurement.stdDevCamber;
  const toeStd = measurement.stdDevToe;

  if (camberStd < 0.08 && toeStd < 0.25) {
    return { rating: 'excellent', message: 'Very stable reading — high confidence' };
  } else if (camberStd < 0.18 && toeStd < 0.5) {
    return { rating: 'good', message: 'Stable reading — good confidence' };
  } else if (camberStd < 0.35 && toeStd < 1.0) {
    return { rating: 'fair', message: 'Slight movement detected — hold jig steadier' };
  } else {
    return { rating: 'poor', message: 'High variation — retake this measurement' };
  }
}

// ─── Full session calculation ─────────────────────────────────────────────────

function computeWheelCaster(
  straight: WheelOrientation,
  lockLeft: WheelOrientation,
  lockRight: WheelOrientation,
  baseline: WheelOrientation,
  isLeftSide: boolean,
  fallbackSweepDeg: number
): {
  caster: number;
  measuredSweepLeftDeg: number;
  measuredSweepRightDeg: number;
  usedMeasuredSweep: boolean;
} {
  const cLeft = calculateCamber(lockLeft, baseline, isLeftSide);
  const cRight = calculateCamber(lockRight, baseline, isLeftSide);

  const deltaLeft = normalizeAngle(lockLeft.alpha - straight.alpha);
  const deltaRight = normalizeAngle(lockRight.alpha - straight.alpha);
  const absLeft = Math.abs(deltaLeft);
  const absRight = Math.abs(deltaRight);

  // Use measured sensor sweep angles when both locks turned in opposite directions by a realistic steering angle (8°–55°)
  const oppositeDirections = deltaLeft * deltaRight < 0;
  const plausibleSweep =
    oppositeDirections &&
    absLeft >= 8 &&
    absLeft <= 55 &&
    absRight >= 8 &&
    absRight <= 55;

  if (plausibleSweep) {
    return {
      caster: calculateAsymmetricCaster(cLeft, cRight, absLeft, absRight, isLeftSide),
      measuredSweepLeftDeg: absLeft,
      measuredSweepRightDeg: absRight,
      usedMeasuredSweep: true,
    };
  }

  const camberOut = isLeftSide ? cLeft : cRight;
  const camberIn = isLeftSide ? cRight : cLeft;
  return {
    caster: calculateCaster(camberOut, camberIn, fallbackSweepDeg),
    measuredSweepLeftDeg: fallbackSweepDeg,
    measuredSweepRightDeg: fallbackSweepDeg,
    usedMeasuredSweep: false,
  };
}

export function computeFullAlignment(
  rl: WheelOrientation,
  rr: WheelOrientation,
  fl: WheelOrientation,
  fr: WheelOrientation,
  baseline: WheelOrientation,
  flCasterLeft?: WheelOrientation,
  flCasterRight?: WheelOrientation,
  frCasterLeft?: WheelOrientation,
  frCasterRight?: WheelOrientation,
  casterSweepAngle: number = 20,
  frameRailCenterlineHeading?: number
): AlignmentResults {
  const thrustLine = calculateThrustLine(rl, rr);
  const hasCenterlineRef = frameRailCenterlineHeading != null;
  const rearReference = frameRailCenterlineHeading ?? thrustLine;
  const thrustAngle = calculateThrustAngle(rl, rr, frameRailCenterlineHeading);

  const flCamber = calculateCamber(fl, baseline, true);
  const frCamber = calculateCamber(fr, baseline, false);
  const rlCamber = calculateCamber(rl, baseline, true);
  const rrCamber = calculateCamber(rr, baseline, false);

  const flToe = calculateToe(fl, thrustLine, true);
  const frToe = calculateToe(fr, thrustLine, false);
  const rlToe = calculateRearToe(rl, rearReference, true);
  const rrToe = calculateRearToe(rr, rearReference, false);

  const flCasterResult =
    flCasterLeft && flCasterRight
      ? computeWheelCaster(fl, flCasterLeft, flCasterRight, baseline, true, casterSweepAngle)
      : undefined;

  const frCasterResult =
    frCasterLeft && frCasterRight
      ? computeWheelCaster(fr, frCasterLeft, frCasterRight, baseline, false, casterSweepAngle)
      : undefined;

  return {
    frontLeft: {
      camber: flCamber,
      toe: flToe,
      caster: flCasterResult?.caster,
      measuredSweepLeftDeg: flCasterResult?.measuredSweepLeftDeg,
      measuredSweepRightDeg: flCasterResult?.measuredSweepRightDeg,
      casterUsedMeasuredSweep: flCasterResult?.usedMeasuredSweep,
    },
    frontRight: {
      camber: frCamber,
      toe: frToe,
      caster: frCasterResult?.caster,
      measuredSweepLeftDeg: frCasterResult?.measuredSweepLeftDeg,
      measuredSweepRightDeg: frCasterResult?.measuredSweepRightDeg,
      casterUsedMeasuredSweep: frCasterResult?.usedMeasuredSweep,
    },
    rearLeft: { camber: rlCamber, toe: rlToe },
    rearRight: { camber: rrCamber, toe: rrToe },
    thrustAngle,
    hasCenterlineRef,
    frontTotalToe: flToe + frToe,
    rearTotalToe: rlToe + rrToe,
    frontCrossCamber: flCamber - frCamber,
    frontCrossCaster:
      flCasterResult && frCasterResult
        ? flCasterResult.caster - frCasterResult.caster
        : undefined,
  };
}
