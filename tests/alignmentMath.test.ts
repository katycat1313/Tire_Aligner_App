import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateRawCamberFromGravity,
  calculateGroundSlopesFromGravity,
  calculateTiltCompensatedAzimuth,
  calculateCamber,
  calculateThrustLine,
  calculateThrustAngle,
  calculateToe,
  calculateCaster,
  calculateAsymmetricCaster,
  computeFullAlignment,
  averageOrientations,
  calculateTapeMeasureTotalToeDeg,
  checkMagneticInterference,
  WheelOrientation,
} from '../src/utils/alignmentMath';
import {
  getLiftAdjustedSpecs,
  TRAILBOSS_2021_FACTORY,
  getTireOuterDiameterInches,
  degreesToLinearInches,
} from '../src/constants/vehicleSpecs';
import { diagnosePhonePosition } from '../src/utils/phonePositionDiagnostics';

function approxEqual(actual: number, expected: number, eps = 0.05) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual.toFixed(4)} to be within ${eps} of ${expected.toFixed(4)}`
  );
}

describe('3D Gravity Camber & Ground Cross-Slope Compensation', () => {
  it('computes camber from 3D gravity vector independent of gimbal lock & jig clocking', () => {
    const g = 9.80665;
    const rad = (1.5 * Math.PI) / 180;
    // Upright wheel tilted +1.5 deg outward (gz > 0), plus 12 deg in-plane jig clocking!
    const clock = (12 * Math.PI) / 180;
    const horiz = g * Math.cos(rad);
    const gravity = {
      x: horiz * Math.sin(clock),
      y: -horiz * Math.cos(clock),
      z: g * Math.sin(rad),
    };
    approxEqual(calculateRawCamberFromGravity(gravity), 1.5, 0.01);
  });

  it('cancels driveway cross-slope symmetrically on BOTH left and right wheels', () => {
    const g = 9.80665;
    const crossRad = (2.0 * Math.PI) / 180; // Driveway slopes down 2 deg toward right side
    const baselineGrav = {
      x: g * Math.sin(crossRad),
      y: 0,
      z: -g * Math.cos(crossRad),
    };
    const slopes = calculateGroundSlopesFromGravity(baselineGrav);
    approxEqual(slopes.crossSlope, 2.0, 0.01);

    const baseline: WheelOrientation = {
      alpha: 0,
      beta: 0,
      gamma: 0,
      gravity: baselineGrav,
      groundCrossSlope: slopes.crossSlope,
      groundForeSlope: slopes.foreSlope,
    };

    // Vehicle has 0 deg true camber relative to driveway, so gravity sees -2 deg on Left & +2 deg on Right
    const leftWheel: WheelOrientation = {
      alpha: 270,
      beta: 0,
      gamma: -2.0,
      gravity: { x: 0, y: -g * Math.cos(crossRad), z: -g * Math.sin(crossRad) },
    };
    const rightWheel: WheelOrientation = {
      alpha: 90,
      beta: 0,
      gamma: 2.0,
      gravity: { x: 0, y: -g * Math.cos(crossRad), z: g * Math.sin(crossRad) },
    };

    approxEqual(calculateCamber(leftWheel, baseline, true), 0.0, 0.02);
    approxEqual(calculateCamber(rightWheel, baseline, false), 0.0, 0.02);
  });
});

describe('Tilt-Compensated Azimuth, 180° Left/Right Flip, Toe & Thrust Angle', () => {
  it('computes identical forward headings for upright Left (West) and Right (East) wheels', () => {
    const g = 9.80665;
    // Truck facing North (0 deg). Left wheel screen (+Z) faces West => +X = South, +Y = Up, +Z = West
    // Magnetic North points along -X in Left-wheel phone frame
    const azLeft = calculateTiltCompensatedAzimuth(
      { x: 0, y: -g, z: 0 },
      { x: -30, y: -40, z: 0 }
    );
    assert.ok(azLeft != null);
    approxEqual(azLeft!, 270, 0.1);

    // Right wheel screen (+Z) faces East => +X = North, +Y = Up, +Z = East
    const azRight = calculateTiltCompensatedAzimuth(
      { x: 0, y: -g, z: 0 },
      { x: 30, y: -40, z: 0 }
    );
    assert.ok(azRight != null);
    approxEqual(azRight!, 90, 0.1);
  });

  it('correctly computes thrust line, front toe-in, and frame-referenced thrust angle', () => {
    const baseline: WheelOrientation = { alpha: 0, beta: 0, gamma: 0, groundCrossSlope: 0 };
    // Truck faces North (0 deg).
    // Rear Left: +0.10 deg toe-in => outward normal = 270 + 0.10 = 270.10
    // Rear Right: +0.10 deg toe-in => outward normal = 90 - 0.10 = 89.90
    const rl: WheelOrientation = { alpha: 270.1, beta: 0, gamma: 0 };
    const rr: WheelOrientation = { alpha: 89.9, beta: 0, gamma: 0 };

    const thrustLine = calculateThrustLine(rl, rr);
    approxEqual(thrustLine, 0.0, 0.01);
    approxEqual(calculateThrustAngle(rl, rr, 0.0), 0.0, 0.01);

    // Front Left: +0.15 deg toe-in => outward normal 270.15
    // Front Right: -0.05 deg toe-out => outward normal 90.05
    const fl: WheelOrientation = { alpha: 270.15, beta: 0, gamma: 0 };
    const fr: WheelOrientation = { alpha: 90.05, beta: 0, gamma: 0 };

    approxEqual(calculateToe(fl, thrustLine, true), 0.15, 0.01);
    approxEqual(calculateToe(fr, thrustLine, false), -0.05, 0.01);

    const results = computeFullAlignment(rl, rr, fl, fr, baseline, undefined, undefined, undefined, undefined, 20, 0.0);
    approxEqual(results.frontTotalToe, 0.10, 0.01);
    approxEqual(results.rearTotalToe, 0.20, 0.01);
    assert.equal(results.hasCenterlineRef, true);
  });
});

describe('SAE J670e Caster Sweep (Symmetric & Asymmetric Full Lock)', () => {
  it('fixes Front Right caster sign and handles asymmetric Ackermann full-lock sweep', () => {
    const baseline: WheelOrientation = { alpha: 0, beta: 0, gamma: 0, groundCrossSlope: 0 };
    const rl: WheelOrientation = { alpha: 270, beta: 0, gamma: 0 };
    const rr: WheelOrientation = { alpha: 90, beta: 0, gamma: 0 };
    const fl: WheelOrientation = { alpha: 270, beta: 0, gamma: -0.5 };
    const fr: WheelOrientation = { alpha: 90, beta: 0, gamma: -0.5 };

    // True caster = +4.0 deg on both front wheels
    // FL turned left 34 deg (alpha = 236), right 30 deg (alpha = 300)
    const flLeftCamber = -0.5 + 4.0 * Math.sin((34 * Math.PI) / 180);
    const flRightCamber = -0.5 - 4.0 * Math.sin((30 * Math.PI) / 180);
    // FR turned left 30 deg (alpha = 60 => steered IN, camber -), right 34 deg (alpha = 124 => steered OUT, camber +)
    const frLeftCamber = -0.5 - 4.0 * Math.sin((30 * Math.PI) / 180);
    const frRightCamber = -0.5 + 4.0 * Math.sin((34 * Math.PI) / 180);

    const results = computeFullAlignment(
      rl,
      rr,
      fl,
      fr,
      baseline,
      { alpha: 236, beta: 0, gamma: flLeftCamber },
      { alpha: 300, beta: 0, gamma: flRightCamber },
      { alpha: 60, beta: 0, gamma: frLeftCamber },
      { alpha: 124, beta: 0, gamma: frRightCamber }
    );

    approxEqual(results.frontLeft.caster!, 4.0, 0.02);
    approxEqual(results.frontRight.caster!, 4.0, 0.02);
    assert.equal(results.frontLeft.casterUsedMeasuredSweep, true);
    assert.equal(results.frontRight.casterUsedMeasuredSweep, true);

    approxEqual(calculateCaster(flLeftCamber, flRightCamber, 32), 4.0, 0.15);
    approxEqual(calculateAsymmetricCaster(frLeftCamber, frRightCamber, 30, 34, false), 4.0, 0.02);
  });
});

describe('Outlier Rejection, Tire Geometry, Magnetic Check & Phone Diagnostics', () => {
  it('rejects motion spikes and MAD outliers cleanly', () => {
    const samples: WheelOrientation[] = [
      ...Array.from({ length: 18 }, () => ({ alpha: 270.1, beta: 0, gamma: -0.5, linearAccelMag: 0.04 })),
      { alpha: 270.1, beta: 0, gamma: 6.5, linearAccelMag: 1.8 },  // bump spike
      { alpha: 285.0, beta: 0, gamma: -4.2, linearAccelMag: 0.1 }, // MAD outlier
    ];
    const m = averageOrientations(samples);
    approxEqual(m.orientation.gamma, -0.5, 0.02);
    approxEqual(m.orientation.alpha, 270.1, 0.05);
    assert.equal(m.rejectedCount, 2);
    assert.equal(m.quality.rating, 'excellent');
  });

  it('computes Trail Boss tire diameter, linear toe, and tape-measure toe accurately', () => {
    const specs = getLiftAdjustedSpecs(TRAILBOSS_2021_FACTORY, 2, 25, {
      isAdditionalAboveFactory2In: true,
      ucaType: 'aftermarket',
      hasCamBoltKit: true,
    });
    assert.ok(specs.frontCamber.target < TRAILBOSS_2021_FACTORY.frontCamber.target);

    const dia = getTireOuterDiameterInches({
      specs,
      liftHeightInches: 2,
      spacerThicknessMM: 25,
      tireSizeWidth: 285,
      tireSizeAspect: 70,
      tireRimSize: 18,
    });
    approxEqual(dia, 33.7, 0.1);
    const inches = degreesToLinearInches(0.3, dia);
    approxEqual(calculateTapeMeasureTotalToeDeg(68.0, 68.0 + inches, dia), 0.3, 0.01);
  });

  it('detects incorrect phone orientation and magnetic distortion', () => {
    const g = 9.80665;
    // Holding phone upright when calibration expects flat on ground!
    const uprightDiag = diagnosePhonePosition(
      { alpha: 0, beta: 0, gamma: 0, gravity: { x: 0, y: -g, z: 0 }, linearAccelMag: 0.05 },
      'calibration_ground'
    );
    assert.equal(uprightDiag.isValid, false);
    assert.equal(uprightDiag.code, 'NOT_FLAT_ON_GROUND');

    // Holding phone flat when wheel measurement expects upright!
    const flatOnWheelDiag = diagnosePhonePosition(
      { alpha: 0, beta: 0, gamma: 0, gravity: { x: 0, y: 0, z: -g }, linearAccelMag: 0.05 },
      'wheel_upright'
    );
    assert.equal(flatOnWheelDiag.isValid, false);
    assert.equal(flatOnWheelDiag.code, 'NOT_VERTICAL_ON_WHEEL');

    // Steered right when caster step 1 expects left lock
    const wrongSteerDiag = diagnosePhonePosition(
      { alpha: 120, beta: 0, gamma: 0, gravity: { x: 0, y: -g, z: 0 }, linearAccelMag: 0.05 },
      'caster_steer_left',
      { straightWheelAlpha: 90 }
    );
    assert.equal(wrongSteerDiag.isValid, false);
    assert.equal(wrongSteerDiag.code, 'STEERING_WRONG_DIRECTION');

    const magWarn = checkMagneticInterference(
      { alpha: 90, beta: 0, gamma: 0, magneticFieldMag: 75 },
      { alpha: 0, beta: 0, gamma: 0, magneticFieldMag: 45 }
    );
    assert.equal(magWarn.distorted, true);
  });
});
