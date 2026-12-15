import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  Alert,
  Switch,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList } from '../../App';
import {
  VehicleProfile,
  TRAILBOSS_2021_FACTORY,
  getLiftAdjustedSpecs,
  getTireOuterDiameterInches,
  UcaType,
} from '../constants/vehicleSpecs';
import { COLORS, FONTS } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'VehicleSetup'>;
  route: RouteProp<RootStackParamList, 'VehicleSetup'>;
};

export default function VehicleSetupScreen({ navigation, route }: Props) {
  const existing = route.params?.vehicleProfile;
  const [liftHeight, setLiftHeight] = useState(
    existing ? String(existing.liftHeightInches) : '2'
  );
  const [extraAboveFactory, setExtraAboveFactory] = useState(
    existing?.isAdditionalLiftAboveFactory2In ?? true
  );
  const [spacerMM, setSpacerMM] = useState(
    existing ? String(existing.spacerThicknessMM) : '0'
  );
  const [ucaType, setUcaType] = useState<UcaType>(existing?.ucaType ?? 'stock');
  const [hasCamBoltKit, setHasCamBoltKit] = useState(existing?.hasCamBoltKit ?? false);
  const [tireWidth, setTireWidth] = useState(existing ? String(existing.tireSizeWidth) : '275');
  const [tireAspect, setTireAspect] = useState(existing ? String(existing.tireSizeAspect) : '65');
  const [rimSize, setRimSize] = useState(existing ? String(existing.tireRimSize) : '18');

  const liftVal = parseFloat(liftHeight) || 0;
  const spacerVal = parseFloat(spacerMM) || 0;
  const computedSpecs = getLiftAdjustedSpecs(TRAILBOSS_2021_FACTORY, liftVal, spacerVal, {
    isAdditionalAboveFactory2In: extraAboveFactory,
    ucaType,
    hasCamBoltKit,
  });

  const tireOd = getTireOuterDiameterInches({
    specs: computedSpecs,
    liftHeightInches: liftVal,
    spacerThicknessMM: spacerVal,
    tireSizeWidth: parseInt(tireWidth, 10) || 275,
    tireSizeAspect: parseInt(tireAspect, 10) || 65,
    tireRimSize: parseInt(rimSize, 10) || 18,
  });

  function buildProfile(): VehicleProfile | null {
    if (liftVal < 0 || liftVal > 12) {
      Alert.alert('Invalid Input', 'Lift height should be between 0 and 12 inches.');
      return null;
    }
    if (spacerVal < 0 || spacerVal > 75) {
      Alert.alert('Invalid Input', 'Spacer thickness should be between 0 and 75mm.');
      return null;
    }

    return {
      specs: computedSpecs,
      liftHeightInches: liftVal,
      isAdditionalLiftAboveFactory2In: extraAboveFactory,
      spacerThicknessMM: spacerVal,
      tireSizeWidth: parseInt(tireWidth, 10) || 275,
      tireSizeAspect: parseInt(tireAspect, 10) || 65,
      tireRimSize: parseInt(rimSize, 10) || 18,
      ucaType,
      hasCamBoltKit,
    };
  }

  function handleContinue() {
    const profile = buildProfile();
    if (!profile) return;
    navigation.navigate('Calibration', { vehicleProfile: profile });
  }

  function handleSaveAndReturn() {
    const profile = buildProfile();
    if (!profile) return;
    navigation.navigate('Welcome', { vehicleProfile: profile });
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.heading}>Vehicle Profile</Text>
        <Text style={styles.subheading}>2021 Chevy Silverado 1500 Trail Boss Z71</Text>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>SUSPENSION & LIFT MODIFICATIONS</Text>
          <Text style={styles.cardNote}>
            Tailored for the Trail Boss Z71 (comes with a factory 2&quot; Rancho lift). These settings dial in accurate targets and fix instructions.
          </Text>

          <Label text="Added Lift Height (inches)" />
          <TextInput
            style={styles.input}
            keyboardType="decimal-pad"
            value={liftHeight}
            onChangeText={setLiftHeight}
            placeholder="e.g. 2 or 3.5"
            placeholderTextColor={COLORS.textDim}
          />

          <View style={styles.switchRow}>
            <View style={styles.flex1}>
              <Text style={styles.switchLabel}>Above Factory 2&quot; Trail Boss Lift</Text>
              <Text style={styles.switchDesc}>On = leveling/lift added over factory Z71 height</Text>
            </View>
            <Switch value={extraAboveFactory} onValueChange={setExtraAboveFactory} />
          </View>

          <Label text="Wheel Spacer Thickness (mm per side)" />
          <TextInput
            style={styles.input}
            keyboardType="decimal-pad"
            value={spacerMM}
            onChangeText={setSpacerMM}
            placeholder="e.g. 25"
            placeholderTextColor={COLORS.textDim}
          />

          <Label text="Upper Control Arms (UCAs)" />
          <View style={styles.ucaRow}>
            <TouchableOpacity
              style={[styles.ucaChip, ucaType === 'stock' && styles.ucaChipActive]}
              onPress={() => setUcaType('stock')}
            >
              <Text style={[styles.ucaText, ucaType === 'stock' && styles.ucaTextActive]}>
                Stock Trail Boss UCAs
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.ucaChip, ucaType === 'aftermarket' && styles.ucaChipActive]}
              onPress={() => setUcaType('aftermarket')}
            >
              <Text style={[styles.ucaText, ucaType === 'aftermarket' && styles.ucaTextActive]}>
                Aftermarket UCAs
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.switchRow}>
            <View style={styles.flex1}>
              <Text style={styles.switchLabel}>Alignment Cam-Bolt Kit Installed</Text>
              <Text style={styles.switchDesc}>Slotted eccentric bolts on UCA mounts</Text>
            </View>
            <Switch value={hasCamBoltKit} onValueChange={setHasCamBoltKit} />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>TIRE SIZE</Text>
          <View style={styles.row}>
            <View style={styles.flex1}>
              <Label text="Width (mm)" />
              <TextInput
                style={styles.input}
                keyboardType="number-pad"
                value={tireWidth}
                onChangeText={setTireWidth}
              />
            </View>
            <View style={styles.flex1}>
              <Label text="Aspect Ratio" />
              <TextInput
                style={styles.input}
                keyboardType="number-pad"
                value={tireAspect}
                onChangeText={setTireAspect}
              />
            </View>
            <View style={styles.flex1}>
              <Label text="Rim (in)" />
              <TextInput
                style={styles.input}
                keyboardType="number-pad"
                value={rimSize}
                onChangeText={setRimSize}
              />
            </View>
          </View>

          <Text style={styles.tireSizePreview}>
            Tire: {tireWidth}/{tireAspect}R{rimSize} ({tireOd.toFixed(1)}&quot; OD)
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>COMPUTED TARGETS</Text>
          <SpecRow
            label="Front Toe (per wheel)"
            value={`${computedSpecs.frontToePerWheel.target.toFixed(2)}°`}
            tolerance={`±${computedSpecs.frontToePerWheel.tolerance.toFixed(2)}°`}
          />
          <SpecRow
            label="Front Camber"
            value={`${computedSpecs.frontCamber.target.toFixed(2)}°`}
            tolerance={`±${computedSpecs.frontCamber.tolerance.toFixed(2)}°`}
          />
          <SpecRow
            label="Front Caster"
            value={`${computedSpecs.frontCaster.target.toFixed(2)}°`}
            tolerance={`±${computedSpecs.frontCaster.tolerance.toFixed(2)}°`}
          />
          <SpecRow
            label="Rear Toe (per wheel)"
            value={`${computedSpecs.rearToePerWheel.target.toFixed(2)}°`}
            tolerance={`±${computedSpecs.rearToePerWheel.tolerance.toFixed(2)}°`}
          />
        </View>

        <TouchableOpacity style={styles.primaryBtn} onPress={handleContinue}>
          <Text style={styles.primaryBtnText}>CONTINUE TO CALIBRATION →</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.secondaryBtn} onPress={handleSaveAndReturn}>
          <Text style={styles.secondaryBtnText}>Save Profile & Return to Hub</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

function Label({ text }: { text: string }) {
  return <Text style={styles.label}>{text}</Text>;
}

function SpecRow({ label, value, tolerance }: { label: string; value: string; tolerance: string }) {
  return (
    <View style={styles.specRow}>
      <Text style={styles.specLabel}>{label}</Text>
      <View style={styles.specValues}>
        <Text style={styles.specValue}>{value}</Text>
        <Text style={styles.specTolerance}>{tolerance}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { padding: 20, gap: 16 },
  heading: { fontSize: 24, fontWeight: '800', color: COLORS.text },
  subheading: { fontSize: 13, color: COLORS.accent, fontFamily: FONTS.mono },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  cardTitle: { fontSize: 11, fontWeight: '700', color: COLORS.textDim, letterSpacing: 2 },
  cardNote: { fontSize: 12, color: COLORS.textDim, lineHeight: 18 },
  label: { fontSize: 13, color: COLORS.textDim, marginBottom: 2 },
  input: {
    backgroundColor: COLORS.inputBg,
    borderRadius: 8,
    padding: 12,
    color: COLORS.text,
    fontSize: 16,
    fontFamily: FONTS.mono,
    marginBottom: 4,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  switchLabel: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  switchDesc: { color: COLORS.textDim, fontSize: 11 },
  ucaRow: { flexDirection: 'row', gap: 8 },
  ucaChip: {
    flex: 1,
    backgroundColor: COLORS.inputBg,
    borderRadius: 8,
    padding: 11,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  ucaChipActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  ucaText: { color: COLORS.textDim, fontSize: 12, fontWeight: '700' },
  ucaTextActive: { color: '#fff' },
  row: { flexDirection: 'row', gap: 10 },
  flex1: { flex: 1 },
  tireSizePreview: {
    color: COLORS.accent,
    fontSize: 14,
    fontFamily: FONTS.mono,
    textAlign: 'center',
    marginTop: 4,
  },
  specRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  specLabel: { color: COLORS.textDim, fontSize: 13 },
  specValues: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  specValue: { color: COLORS.text, fontSize: 15, fontFamily: FONTS.mono, fontWeight: '700' },
  specTolerance: { color: COLORS.textDim, fontSize: 12, fontFamily: FONTS.mono },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: { color: '#fff', fontWeight: '800', fontSize: 15, letterSpacing: 1.2 },
  secondaryBtn: { padding: 14, alignItems: 'center', marginBottom: 24 },
  secondaryBtnText: { color: COLORS.textDim, fontSize: 14 },
});
