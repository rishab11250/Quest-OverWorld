import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Dimensions,
  Easing,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { DeviceMotion, Magnetometer } from 'expo-sensors';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import colors from '../theme/colors';
import spacing from '../theme/spacing';
import typography from '../theme/typography';
import { triggerHaptic } from '../lib/haptics';
import { playSound } from '../lib/sound';
import {
  formatDistance,
  getBearingAndDirection,
  getDistanceInMeters,
  startHeadingWatcher,
} from '../lib/location';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');
const FOV_YAW_DEG = 25;
const FOV_PITCH_DEG = 35;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export default function ARRelicOverlay({
  visible,
  checkpoint,
  userLocation,
  onClose,
  onProceedToScan,
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [lookBearing, setLookBearing] = useState(0);
  const [pitchDeg, setPitchDeg] = useState(0);
  const [sensorsUnavailable, setSensorsUnavailable] = useState(false);
  const [manualSummoned, setManualSummoned] = useState(false);
  const [unsealing, setUnsealing] = useState(false);

  const bobAnim = useRef(new Animated.Value(0)).current;
  const auraAnim = useRef(new Animated.Value(0)).current;
  const unsealScale = useRef(new Animated.Value(1)).current;
  const unsealOpacity = useRef(new Animated.Value(1)).current;
  const unsealTimerRef = useRef(null);

  useEffect(() => {
    if (!visible) {
      if (unsealTimerRef.current) {
        clearTimeout(unsealTimerRef.current);
        unsealTimerRef.current = null;
      }
      setManualSummoned(false);
      setUnsealing(false);
      setSensorsUnavailable(false);
      unsealScale.setValue(1);
      unsealOpacity.setValue(1);
      return;
    }

    let cancelled = false;
    let motionSub = null;
    let magSub = null;
    let headingSub = null;
    let hasCompassHeading = false;

    const bobLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(bobAnim, {
          toValue: -10,
          duration: 1100,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(bobAnim, {
          toValue: 10,
          duration: 1100,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    const auraLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(auraAnim, {
          toValue: 1,
          duration: 1200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(auraAnim, {
          toValue: 0,
          duration: 1200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    bobLoop.start();
    auraLoop.start();

    async function initSensors() {
      const [motionAvail, magAvail] = await Promise.all([
        DeviceMotion.isAvailableAsync().catch(() => false),
        Magnetometer.isAvailableAsync().catch(() => false),
      ]);

      if (cancelled) return;

      if (motionAvail) {
        DeviceMotion.setUpdateInterval(50);
        motionSub = DeviceMotion.addListener((data) => {
          if (cancelled) return;
          if (data?.rotation?.beta != null) {
            const normalized = ((data.rotation.beta - Math.PI / 2) * 180) / Math.PI;
            setPitchDeg(clamp(Math.round(normalized), -90, 90));
          } else if (data?.accelerationIncludingGravity) {
            const { x = 0, y = 0, z = 0 } = data.accelerationIncludingGravity;
            const fallbackPitch = (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI;
            setPitchDeg(clamp(Math.round(fallbackPitch), -90, 90));
          }
        });
      }

      startHeadingWatcher((heading) => {
        if (cancelled) return;
        hasCompassHeading = true;
        setLookBearing(heading);
      }).then((sub) => {
        if (cancelled) {
          sub?.remove?.();
        } else {
          headingSub = sub;
        }
      });

      if (magAvail) {
        Magnetometer.setUpdateInterval(50);
        magSub = Magnetometer.addListener(({ x = 0, y = 0 }) => {
          if (cancelled || hasCompassHeading) return;
          const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
          setLookBearing(Math.round(deg));
        });
      }

      if (!motionAvail && !magAvail) {
        setSensorsUnavailable(true);
      }
    }

    initSensors();

    return () => {
      cancelled = true;
      bobLoop.stop();
      auraLoop.stop();
      motionSub?.remove?.();
      magSub?.remove?.();
      headingSub?.remove?.();
      if (unsealTimerRef.current) {
        clearTimeout(unsealTimerRef.current);
        unsealTimerRef.current = null;
      }
    };
  }, [visible, bobAnim, auraAnim, unsealScale, unsealOpacity]);

  if (!visible) return null;

  const distance = getDistanceInMeters(
    userLocation?.latitude,
    userLocation?.longitude,
    checkpoint?.latitude,
    checkpoint?.longitude
  );
  const bearingInfo = getBearingAndDirection(
    userLocation?.latitude,
    userLocation?.longitude,
    checkpoint?.latitude,
    checkpoint?.longitude
  );
  const targetBearing = bearingInfo?.bearing ?? null;
  const bearingDelta =
    targetBearing != null ? ((targetBearing - lookBearing + 540) % 360) - 180 : 0;

  const isAimed =
    manualSummoned ||
    (targetBearing != null &&
      Math.abs(bearingDelta) <= FOV_YAW_DEG &&
      Math.abs(pitchDeg) <= FOV_PITCH_DEG);

  const offsetX = manualSummoned ? 0 : (bearingDelta / FOV_YAW_DEG) * (SCREEN_WIDTH * 0.32);
  const offsetY = manualSummoned ? 0 : (pitchDeg / FOV_PITCH_DEG) * (SCREEN_HEIGHT * 0.14);

  const auraScale = auraAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1.18],
  });
  const auraOpacity = auraAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.4, 0.85],
  });

  const yawGuidance =
    targetBearing == null
      ? null
      : bearingDelta < -FOV_YAW_DEG
        ? 'TURN LEFT ◀'
        : bearingDelta > FOV_YAW_DEG
          ? '▶ TURN RIGHT'
          : null;

  const pitchGuidance =
    pitchDeg < -FOV_PITCH_DEG
      ? 'TILT UP'
      : pitchDeg > FOV_PITCH_DEG
        ? 'TILT DOWN'
        : null;

  const handleClose = () => {
    playSound('tap');
    triggerHaptic('light');
    onClose?.();
  };

  const handleManualSummon = () => {
    playSound('radar');
    triggerHaptic('medium');
    setPitchDeg(0);
    if (targetBearing != null) setLookBearing(targetBearing);
    setManualSummoned(true);
  };

  const handleUnsealRelic = () => {
    if (unsealing) return;
    setUnsealing(true);
    triggerHaptic('success');
    playSound('fanfare');

    Animated.parallel([
      Animated.spring(unsealScale, {
        toValue: 1.45,
        friction: 5,
        useNativeDriver: true,
      }),
      Animated.timing(unsealOpacity, {
        toValue: 0,
        duration: 380,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start();

    unsealTimerRef.current = setTimeout(() => {
      unsealTimerRef.current = null;
      onProceedToScan?.();
    }, 380);
  };

  const renderContent = () => {
    if (!permission) {
      return (
        <View style={styles.permissionContainer}>
          <ActivityIndicator size="large" color={colors.accent.gold} />
          <TouchableOpacity style={styles.closeTextBtn} onPress={handleClose} activeOpacity={0.8}>
            <Text style={styles.closeTextBtnLabel}>Close</Text>
          </TouchableOpacity>
        </View>
      );
    }

    if (!permission.granted) {
      return (
        <View style={styles.permissionContainer}>
          <MaterialCommunityIcons name="camera-off" size={48} color={colors.accent.coral} />
          <Text style={styles.permissionTitle}>AR Camera Access Needed</Text>
          <Text style={styles.permissionText}>
            Allow camera access to view and unseal nearby AR relics in the field.
          </Text>
          <TouchableOpacity
            style={styles.grantBtn}
            onPress={() => {
              playSound('tap');
              requestPermission();
            }}
            activeOpacity={0.85}
          >
            <Text style={styles.grantBtnText}>Grant Permission</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.closeTextBtn} onPress={handleClose} activeOpacity={0.8}>
            <Text style={styles.closeTextBtnLabel}>Close</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View style={styles.container}>
        <CameraView style={StyleSheet.absoluteFillObject} facing="back" />

        {/* Top AR Telemetry HUD */}
        <View style={styles.topHud}>
          <View style={styles.hudInfo}>
            <Text style={styles.hudTitle} numberOfLines={1}>
              {checkpoint?.title ? `RELIC: ${checkpoint.title}` : 'AR RELIC HUNT'}
            </Text>
            <Text style={styles.hudMeta}>
              {distance != null ? `${formatDistance(distance)} away` : 'Target locked'} •{' '}
              {targetBearing != null
                ? `Target ${targetBearing}° (${bearingInfo.direction})`
                : 'GPS calibrating'}
            </Text>
          </View>
          <TouchableOpacity style={styles.closeBtn} onPress={handleClose} activeOpacity={0.8}>
            <MaterialCommunityIcons name="close" size={20} color={colors.text.onDark.primary} />
          </TouchableOpacity>
        </View>

        {/* Center Reticle & Projected Relic or Off-Axis Guidance */}
        <View style={styles.viewportCenter} pointerEvents="box-none">
          <View style={styles.reticleRing} pointerEvents="none">
            <View style={[styles.reticleCorner, styles.rcTL]} />
            <View style={[styles.reticleCorner, styles.rcTR]} />
            <View style={[styles.reticleCorner, styles.rcBL]} />
            <View style={[styles.reticleCorner, styles.rcBR]} />
          </View>

          {isAimed ? (
            <View
              style={{
                transform: [{ translateX: offsetX }, { translateY: offsetY }],
              }}
            >
              <Animated.View
                style={[
                  styles.relicAnchor,
                  {
                    opacity: unsealOpacity,
                    transform: [{ translateY: bobAnim }, { scale: unsealScale }],
                  },
                ]}
              >
                <Animated.View
                  style={[
                    styles.goldenAura,
                    {
                      opacity: auraOpacity,
                      transform: [{ scale: auraScale }],
                    },
                  ]}
                />
                <TouchableOpacity
                  style={styles.relicCard}
                  onPress={handleUnsealRelic}
                  disabled={unsealing}
                  activeOpacity={0.85}
                >
                  <MaterialCommunityIcons
                    name="treasure-chest"
                    size={56}
                    color={colors.accent.gold}
                  />
                  <Text style={styles.relicBadgeText}>
                    {unsealing ? 'UNSEALING...' : 'TAP TO UNSEAL'}
                  </Text>
                </TouchableOpacity>
              </Animated.View>
            </View>
          ) : (
            <View style={styles.guidanceBox} pointerEvents="none">
              <MaterialCommunityIcons
                name="compass-outline"
                size={32}
                color={colors.accent.gold}
              />
              <Text style={styles.guidanceText}>
                {[yawGuidance, pitchGuidance].filter(Boolean).join(' • ') || 'ALIGN TO TARGET'}
              </Text>
              <Text style={styles.guidanceSub}>
                Aim {lookBearing}° → {targetBearing ?? '--'}° | Pitch {pitchDeg}°
              </Text>
            </View>
          )}
        </View>

        {/* Bottom Telemetry & Emulator/Sensor Fallback */}
        <View style={styles.bottomHud}>
          <Text style={styles.telemetryText}>
            Heading: {lookBearing}° | Pitch: {pitchDeg}°
          </Text>
          {(sensorsUnavailable || targetBearing == null || !isAimed) && (
            <TouchableOpacity
              style={styles.calibrateBtn}
              onPress={handleManualSummon}
              activeOpacity={0.85}
            >
              <MaterialCommunityIcons
                name="creation"
                size={16}
                color={colors.bg.dusk}
              />
              <Text style={styles.calibrateBtnText}>
                {sensorsUnavailable ? 'SUMMON RELIC (CALIBRATE)' : 'RECALIBRATE / SUMMON'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="fade" transparent={false} onRequestClose={handleClose}>
      {renderContent()}
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg.dusk,
  },
  permissionContainer: {
    flex: 1,
    backgroundColor: colors.bg.dusk,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  permissionTitle: {
    ...typography.headingLg,
    color: colors.text.onDark.primary,
    textAlign: 'center',
  },
  permissionText: {
    ...typography.bodyMd,
    color: colors.text.onDark.secondary,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  grantBtn: {
    backgroundColor: colors.accent.gold,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: 8,
    minHeight: spacing.minTouchTarget,
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
    maxWidth: 280,
  },
  grantBtnText: {
    ...typography.bodyMdBold,
    color: colors.bg.dusk,
  },
  closeTextBtn: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  closeTextBtnLabel: {
    ...typography.bodyMdBold,
    color: colors.accent.gold,
  },
  topHud: {
    position: 'absolute',
    top: 48,
    left: spacing.screenPadding,
    right: spacing.screenPadding,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(30, 26, 51, 0.85)',
    borderWidth: 1.5,
    borderColor: colors.accent.gold,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  hudInfo: {
    flex: 1,
  },
  hudTitle: {
    ...typography.displayPixelSm,
    color: colors.accent.gold,
  },
  hudMeta: {
    ...typography.captionBold,
    color: colors.text.onDark.secondary,
    marginTop: 2,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: colors.bg.duskRaised,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#3D3560',
  },
  viewportCenter: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  reticleRing: {
    position: 'absolute',
    width: 220,
    height: 220,
  },
  reticleCorner: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderColor: 'rgba(242, 200, 75, 0.55)',
  },
  rcTL: { top: 0, left: 0, borderTopWidth: 2.5, borderLeftWidth: 2.5 },
  rcTR: { top: 0, right: 0, borderTopWidth: 2.5, borderRightWidth: 2.5 },
  rcBL: { bottom: 0, left: 0, borderBottomWidth: 2.5, borderLeftWidth: 2.5 },
  rcBR: { bottom: 0, right: 0, borderBottomWidth: 2.5, borderRightWidth: 2.5 },
  relicAnchor: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  goldenAura: {
    position: 'absolute',
    width: 156,
    height: 156,
    borderRadius: 78,
    backgroundColor: 'rgba(242, 200, 75, 0.25)',
    borderWidth: 2,
    borderColor: colors.accent.gold,
  },
  relicCard: {
    width: 124,
    height: 124,
    borderRadius: 20,
    backgroundColor: 'rgba(30, 26, 51, 0.9)',
    borderWidth: 2,
    borderColor: colors.accent.gold,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xs,
    shadowColor: colors.accent.gold,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 14,
    elevation: 10,
  },
  relicBadgeText: {
    ...typography.displayPixelXs,
    color: colors.accent.gold,
    textAlign: 'center',
  },
  guidanceBox: {
    backgroundColor: 'rgba(30, 26, 51, 0.85)',
    borderWidth: 1.5,
    borderColor: colors.accent.gold,
    borderRadius: 12,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
    gap: spacing.xs,
  },
  guidanceText: {
    ...typography.displayPixelSm,
    color: colors.accent.gold,
    textAlign: 'center',
  },
  guidanceSub: {
    ...typography.captionBold,
    color: colors.text.onDark.secondary,
  },
  bottomHud: {
    position: 'absolute',
    bottom: 40,
    left: spacing.screenPadding,
    right: spacing.screenPadding,
    alignItems: 'center',
    gap: spacing.sm,
  },
  telemetryText: {
    ...typography.monoSmBold,
    color: colors.text.onDark.primary,
    backgroundColor: 'rgba(30, 26, 51, 0.8)',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: 6,
    overflow: 'hidden',
  },
  calibrateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.accent.gold,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: 8,
    minHeight: spacing.minTouchTarget,
  },
  calibrateBtnText: {
    ...typography.displayPixelXs,
    color: colors.bg.dusk,
  },
});
