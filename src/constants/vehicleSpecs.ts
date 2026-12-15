export interface AlignmentSpec {
  target: number;
  tolerance: number;
  unit: string;
}

export type UcaType = 'stock' | 'aftermarket';

export interface VehicleSpecs {
  name: string;
  frontToePerWheel: AlignmentSpec;
  frontCamber: AlignmentSpec;
  frontCaster: AlignmentSpec;
  rearToePerWheel: AlignmentSpec;
  rearCamber: AlignmentSpec;
  notes: string[];
}

export interface VehicleProfile {
  specs: VehicleSpecs;
  liftHeightInches: number;
  /** True if liftHeightInches is added ON TOP of the Trail Boss Z71 factory 2" lift */
  isAdditionalLiftAboveFactory2In?: boolean;
  spacerThicknessMM: number;
  tireSizeWidth: number;   // e.g. 285
  tireSizeAspect: number;  // e.g. 70
  tireRimSize: number;     // e.g. 18
  ucaType?: UcaType;
  hasCamBoltKit?: boolean;
  symptomNote?: string;
}

// Factory specs for 2021 Chevy Silverado 1500 Trail Boss Z71 (factory 2" suspension lift)
// Source: GM service manual alignment specifications
export const TRAILBOSS_2021_FACTORY: VehicleSpecs = {
  name: '2021 Chevy Silverado 1500 Trail Boss Z71',
  frontToePerWheel: { target: 0.0, tolerance: 0.15, unit: '°' },
  frontCamber: { target: -0.5, tolerance: 0.5, unit: '°' },
  frontCaster: { target: 4.0, tolerance: 0.75, unit: '°' },
  rearToePerWheel: { target: 0.1, tolerance: 0.15, unit: '°' },
  rearCamber: { target: 0.0, tolerance: 0.5, unit: '°' },
  notes: [
    'Roll truck 3–5 ft forward/back after jacking so IFS bushings settle before measuring.',
    'Factory Trail Boss Z71 includes a 2" Rancho lift; stock UCA pins limit camber/caster range.',
  ],
};

// Adjusted specs for lifted Trail Boss Z71 with spacers, UCAs, and cam bolts
export function getLiftAdjustedSpecs(
  baseSpecs: VehicleSpecs,
  liftInches: number,
  spacerMM: number,
  options?: {
    isAdditionalAboveFactory2In?: boolean;
    ucaType?: UcaType;
    hasCamBoltKit?: boolean;
  }
): VehicleSpecs {
  const effectiveExtraLift = options?.isAdditionalAboveFactory2In
    ? liftInches
    : Math.max(0, liftInches);

  const ucaType = options?.ucaType ?? 'stock';
  const hasCamBolts = options?.hasCamBoltKit ?? false;

  const liftCamberShift = -(effectiveExtraLift * 0.15); // ~0.15° negative per inch of added lift
  const rawCasterLoss = -(effectiveExtraLift * 0.25);   // ~0.25° caster reduction per inch of added lift
  // Aftermarket caster-correcting UCAs recover ~1.5° caster back toward ideal target
  const ucaCasterBonus = ucaType === 'aftermarket' ? 1.0 : 0;
  const spacerCamberShift = -(spacerMM * 0.02);         // ~0.02° negative per mm of spacer

  const totalCamberShift = liftCamberShift + spacerCamberShift;
  const totalCasterTarget = Math.max(
    1.5,
    baseSpecs.frontCaster.target + rawCasterLoss + (ucaType === 'aftermarket' ? 0.5 : 0)
  );

  const notes: string[] = [...baseSpecs.notes];
  if (effectiveExtraLift > 0 || spacerMM > 0) {
    notes.push(
      `Camber target shifted ${totalCamberShift.toFixed(2)}° for ${effectiveExtraLift}" lift + ${spacerMM}mm spacers.`
    );
  }
  if (ucaType === 'aftermarket') {
    notes.push(
      `Aftermarket UCAs selected (+${ucaCasterBonus.toFixed(1)}° caster correction capability). Aim for ~${totalCasterTarget.toFixed(1)}° caster.`
    );
  } else if (effectiveExtraLift >= 2) {
    notes.push(
      'With 2"+ extra lift on stock UCAs, consider caster-correcting UCAs if caster drops below 2.5°.'
    );
  }
  if (hasCamBolts) {
    notes.push('Cam-bolt kit installed: UCA cam eccentrics can dial in both camber and caster.');
  } else {
    notes.push('No cam-bolt kit noted: factory UCA slots have limited adjustment unless punched/upgraded.');
  }

  return {
    ...baseSpecs,
    name: `${baseSpecs.name} (${effectiveExtraLift}" Lift${spacerMM > 0 ? ` + ${spacerMM}mm Spacers` : ''})`,
    frontCamber: {
      ...baseSpecs.frontCamber,
      target: baseSpecs.frontCamber.target + totalCamberShift,
      tolerance: baseSpecs.frontCamber.tolerance + (effectiveExtraLift > 0 ? 0.2 : 0),
    },
    frontCaster: {
      ...baseSpecs.frontCaster,
      target: totalCasterTarget,
      tolerance: baseSpecs.frontCaster.tolerance + (effectiveExtraLift > 0 ? 0.25 : 0),
    },
    notes,
  };
}

export const DEFAULT_VEHICLE_PROFILE: VehicleProfile = {
  specs: TRAILBOSS_2021_FACTORY,
  liftHeightInches: 2,
  isAdditionalLiftAboveFactory2In: true,
  spacerThicknessMM: 0,
  tireSizeWidth: 275,
  tireSizeAspect: 65,
  tireRimSize: 18,
  ucaType: 'stock',
  hasCamBoltKit: false,
};

/**
 * Computes overall tire outer diameter in inches from metric tire sizing (e.g. 275/65R18).
 */
export function getTireOuterDiameterInches(profile: VehicleProfile): number {
  const sidewallMM = profile.tireSizeWidth * (profile.tireSizeAspect / 100);
  const totalMM = 2 * sidewallMM + profile.tireRimSize * 25.4;
  return totalMM / 25.4;
}

/**
 * Converts an alignment angle (degrees) across the tire diameter into linear inches
 * (e.g. toe-in measured front-to-back across the tire tread, or camber top-to-bottom).
 */
export function degreesToLinearInches(degrees: number, tireDiameterInches: number): number {
  return tireDiameterInches * Math.sin((degrees * Math.PI) / 180);
}

export function degreesToLinearMM(degrees: number, tireDiameterInches: number): number {
  return degreesToLinearInches(degrees, tireDiameterInches) * 25.4;
}
