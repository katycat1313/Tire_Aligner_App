import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS, FONTS } from '../theme';

type WheelKey = 'frontLeft' | 'frontRight' | 'rearLeft' | 'rearRight';
type WheelVisualStatus = 'idle' | 'active' | 'done' | 'good' | 'warning' | 'bad';

/**
 * Top-down visual truck wheel diagram showing active wheel, steering lock angle,
 * and per-wheel alignment/capture status.
 */
export function TruckWheelMap({
  activeWheel,
  steerDeg = 0,
  statuses,
  labels,
}: {
  activeWheel?: WheelKey;
  steerDeg?: number;
  statuses?: Partial<Record<WheelKey, WheelVisualStatus>>;
  labels?: Partial<Record<WheelKey, string>>;
}) {
  const wheelStyle = (key: WheelKey, isFront: boolean) => {
    const st = statuses?.[key] ?? (activeWheel === key ? 'active' : 'idle');
    const bg =
      st === 'good' || st === 'done'
        ? COLORS.goodBg
        : st === 'warning'
        ? COLORS.warningBg
        : st === 'bad'
        ? COLORS.badBg
        : st === 'active'
        ? '#1d2d5c'
        : COLORS.inputBg;
    const border =
      st === 'good' || st === 'done'
        ? COLORS.good
        : st === 'warning'
        ? COLORS.warning
        : st === 'bad'
        ? COLORS.bad
        : st === 'active'
        ? COLORS.accent
        : COLORS.border;
    const rot = isFront ? `${Math.max(-35, Math.min(35, steerDeg))}deg` : '0deg';
    return {
      backgroundColor: bg,
      borderColor: border,
      transform: [{ rotate: rot }],
    };
  };

  return (
    <View style={mapStyles.wrap}>
      <Text style={mapStyles.frontLabel}>▲ FRONT OF TRUCK</Text>
      <View style={mapStyles.chassisRow}>
        {/* Left Wheels */}
        <View style={mapStyles.sideCol}>
          <View style={mapStyles.wheelSlot}>
            <View style={[mapStyles.tire, wheelStyle('frontLeft', true)]}>
              <Text style={mapStyles.tireCode}>FL</Text>
            </View>
            {labels?.frontLeft && <Text style={mapStyles.wheelSub}>{labels.frontLeft}</Text>}
          </View>
          <View style={mapStyles.wheelSlot}>
            <View style={[mapStyles.tire, wheelStyle('rearLeft', false)]}>
              <Text style={mapStyles.tireCode}>RL</Text>
            </View>
            {labels?.rearLeft && <Text style={mapStyles.wheelSub}>{labels.rearLeft}</Text>}
          </View>
        </View>

        {/* Truck Cab & Bed */}
        <View style={mapStyles.body}>
          <View style={mapStyles.cab}>
            <Text style={mapStyles.cabText}>Z71</Text>
          </View>
          <View style={mapStyles.axleLine} />
          <View style={mapStyles.bed} />
          <View style={mapStyles.axleLine} />
        </View>

        {/* Right Wheels */}
        <View style={mapStyles.sideCol}>
          <View style={mapStyles.wheelSlot}>
            <View style={[mapStyles.tire, wheelStyle('frontRight', true)]}>
              <Text style={mapStyles.tireCode}>FR</Text>
            </View>
            {labels?.frontRight && <Text style={mapStyles.wheelSub}>{labels.frontRight}</Text>}
          </View>
          <View style={mapStyles.wheelSlot}>
            <View style={[mapStyles.tire, wheelStyle('rearRight', false)]}>
              <Text style={mapStyles.tireCode}>RR</Text>
            </View>
            {labels?.rearRight && <Text style={mapStyles.wheelSub}>{labels.rearRight}</Text>}
          </View>
        </View>
      </View>
    </View>
  );
}

/**
 * Visual bullseye spirit-level showing whether the phone is flat (calibration)
 * or upright & square in the jig tray (wheel measurement).
 */
export function LevelBubbleGauge({
  xDeg,
  yDeg,
  maxRangeDeg = 20,
  goodThresholdDeg = 8,
  title,
  xLabel,
  yLabel,
  isValid,
}: {
  xDeg: number;
  yDeg: number;
  maxRangeDeg?: number;
  goodThresholdDeg?: number;
  title: string;
  xLabel: string;
  yLabel: string;
  isValid: boolean;
}) {
  const SIZE = 112;
  const HALF = SIZE / 2;
  const DOT_R = 11;
  const clampFrac = (deg: number) => Math.max(-1, Math.min(1, deg / maxRangeDeg));
  const offsetX = clampFrac(xDeg) * (HALF - DOT_R - 4);
  const offsetY = clampFrac(yDeg) * (HALF - DOT_R - 4);
  const withinGood = Math.abs(xDeg) <= goodThresholdDeg && Math.abs(yDeg) <= goodThresholdDeg;
  const dotColor = !isValid ? COLORS.bad : withinGood ? COLORS.good : COLORS.warning;

  return (
    <View style={bubbleStyles.card}>
      <View style={bubbleStyles.ringWrap}>
        <View style={[bubbleStyles.outerRing, { width: SIZE, height: SIZE, borderRadius: HALF }]}>
          <View style={bubbleStyles.crossH} />
          <View style={bubbleStyles.crossV} />
          <View style={bubbleStyles.innerTarget} />
          <View
            style={[
              bubbleStyles.bubbleDot,
              {
                backgroundColor: dotColor,
                transform: [{ translateX: offsetX }, { translateY: offsetY }],
              },
            ]}
          />
        </View>
      </View>
      <View style={bubbleStyles.info}>
        <Text style={bubbleStyles.title}>{title}</Text>
        <Text style={bubbleStyles.metric}>
          {xLabel}: <Text style={bubbleStyles.mono}>{xDeg >= 0 ? '+' : ''}{xDeg.toFixed(1)}°</Text>
        </Text>
        <Text style={bubbleStyles.metric}>
          {yLabel}: <Text style={bubbleStyles.mono}>{yDeg >= 0 ? '+' : ''}{yDeg.toFixed(1)}°</Text>
        </Text>
        <Text style={[bubbleStyles.badge, { color: dotColor }]}>
          {!isValid ? 'ADJUST PHONE POSITION' : withinGood ? '● CENTERED & SQUARE' : '● SLIGHT TILT'}
        </Text>
      </View>
    </View>
  );
}

/**
 * Shop-rack style red / green / red target bar with live sliding needle.
 */
export function LiveTargetSlider({
  label,
  value,
  target,
  tolerance,
}: {
  label: string;
  value: number;
  target: number;
  tolerance: number;
}) {
  const err = value - target;
  const span = Math.max(tolerance * 3, 0.8);
  const pct = Math.max(0, Math.min(1, (err + span) / (2 * span)));
  const inSpec = Math.abs(err) <= tolerance;
  const close = Math.abs(err) <= tolerance * 1.75;
  const needleColor = inSpec ? COLORS.good : close ? COLORS.warning : COLORS.bad;

  return (
    <View style={sliderStyles.wrap}>
      <View style={sliderStyles.header}>
        <Text style={sliderStyles.label}>{label}</Text>
        <Text style={[sliderStyles.val, { color: needleColor }]}>
          {value >= 0 ? '+' : ''}{value.toFixed(2)}° (target {target.toFixed(2)}°)
        </Text>
      </View>
      <View style={sliderStyles.trackWrap}>
        <View style={sliderStyles.track}>
          <View style={[sliderStyles.zone, { flex: 1, backgroundColor: COLORS.badBg }]} />
          <View style={[sliderStyles.zone, { flex: 0.6, backgroundColor: COLORS.warningBg }]} />
          <View style={[sliderStyles.zone, { flex: 1.2, backgroundColor: COLORS.goodBg }]} />
          <View style={[sliderStyles.zone, { flex: 0.6, backgroundColor: COLORS.warningBg }]} />
          <View style={[sliderStyles.zone, { flex: 1, backgroundColor: COLORS.badBg }]} />
        </View>
        <View style={sliderStyles.centerTick} />
        <View
          style={[
            sliderStyles.needle,
            { left: `${pct * 100}%`, backgroundColor: needleColor },
          ]}
        />
      </View>
    </View>
  );
}

const mapStyles = StyleSheet.create({
  wrap: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  frontLabel: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.5,
    fontFamily: FONTS.mono,
  },
  chassisRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sideCol: { justifyContent: 'space-between', height: 132, gap: 18 },
  wheelSlot: { alignItems: 'center', width: 52, gap: 3 },
  tire: {
    width: 24,
    height: 46,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tireCode: { color: COLORS.text, fontSize: 10, fontWeight: '800', fontFamily: FONTS.mono },
  wheelSub: { color: COLORS.textDim, fontSize: 9, fontFamily: FONTS.mono, textAlign: 'center' },
  body: {
    width: 72,
    height: 128,
    backgroundColor: COLORS.inputBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 6,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cab: {
    width: '100%',
    height: 48,
    backgroundColor: '#212638',
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cabText: { color: COLORS.textDim, fontSize: 10, fontWeight: '800', fontFamily: FONTS.mono },
  axleLine: { width: '125%', height: 2, backgroundColor: COLORS.border },
  bed: {
    width: '100%',
    height: 46,
    backgroundColor: '#171a26',
    borderRadius: 6,
  },
});

const bubbleStyles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    alignItems: 'center',
    gap: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  ringWrap: { alignItems: 'center', justifyContent: 'center' },
  outerRing: {
    backgroundColor: COLORS.inputBg,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  crossH: {
    position: 'absolute',
    left: 6,
    right: 6,
    height: 1,
    backgroundColor: COLORS.border,
  },
  crossV: {
    position: 'absolute',
    top: 6,
    bottom: 6,
    width: 1,
    backgroundColor: COLORS.border,
  },
  innerTarget: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: COLORS.good,
    opacity: 0.65,
  },
  bubbleDot: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#fff',
  },
  info: { flex: 1, gap: 5 },
  title: { color: COLORS.textDim, fontSize: 10, fontWeight: '800', letterSpacing: 1.3 },
  metric: { color: COLORS.textDim, fontSize: 12 },
  mono: { color: COLORS.text, fontFamily: FONTS.mono, fontWeight: '700' },
  badge: { fontSize: 11, fontWeight: '800', marginTop: 2 },
});

const sliderStyles = StyleSheet.create({
  wrap: { gap: 6 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { color: COLORS.textDim, fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  val: { fontSize: 12, fontFamily: FONTS.mono, fontWeight: '800' },
  trackWrap: { position: 'relative', height: 22, justifyContent: 'center' },
  track: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden' },
  zone: { height: '100%' },
  centerTick: {
    position: 'absolute',
    left: '50%',
    top: 2,
    bottom: 2,
    width: 2,
    backgroundColor: COLORS.textDim,
    opacity: 0.6,
  },
  needle: {
    position: 'absolute',
    width: 5,
    height: 20,
    borderRadius: 2.5,
    marginLeft: -2.5,
  },
});
