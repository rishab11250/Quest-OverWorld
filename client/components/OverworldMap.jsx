import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
  Alert,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import typography, { fonts } from '../theme/typography';
import {
  DEFAULT_REGION_CENTER,
  INDIA_MAPLIBRE_BOUNDS,
  formatDistance,
  getDistanceInMeters,
  getBearingAndDirection,
  startHeadingWatcher,
} from '../lib/location';
import { triggerHaptic } from '../lib/haptics';
import { playSound } from '../lib/sound';
import {
  recordExploration,
  getVisitedHexCells,
  buildFogOfWarGeoJSON,
  isCheckpointDiscovered,
} from '../lib/fogOfWar';
import {
  fetchTerritories,
  claimCurrentTerritory,
  deployTerritoryGadget,
  buildTerritoryGeoJSON,
  buildSmokeVeilGeoJSON,
  buildControlFieldsGeoJSON,
} from '../lib/territory';
import {
  RPG_STYLE_URLS,
  FOG_OF_WAR_LAYERS,
  TERRITORY_LAYERS,
  CONTROL_FIELD_LAYERS,
  SMOKE_VEIL_LAYERS,
} from '../lib/rpgMapStyle';
import { downloadRegionOfflinePack } from '../lib/offlineTiles';
import { getSocket, sendSquadPing } from '../lib/socket';
import ARRelicOverlay from './ARRelicOverlay';

const MAP_HEIGHT = 360;

// MapLibre v11.5.0 named exports
let MapLibre = null;
try {
  MapLibre = require('@maplibre/maplibre-react-native');
} catch {
  MapLibre = null;
}

const {
  Map: MapLibreMap,
  Camera: MapLibreCamera,
  GeoJSONSource,
  Layer,
  Marker,
} = MapLibre || {};

const PING_CONFIG = {
  rally: { label: 'Rally', icon: 'flag', color: '#F2C84B' },
  attack: { label: 'Attack', icon: 'sword', color: '#E8664B' },
  defend: { label: 'Defend', icon: 'shield', color: '#5FBF7A' },
};

const formatCountdown = (ms) => {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export default function OverworldMap({
  checkpoints = [],
  currentClue = null,
  userLocation,
  currentOrder = 1,
  isCompleted = false,
  teammates = [],
  myTeamId = null,
  onSelectPin,
  onRecenter,
  onPanStart,
  onPanEnd,
  onOpenScanner,
}) {
  const [deviceHeading, setDeviceHeading] = useState(0);
  const [zoomLevel, setZoomLevel] = useState(16);
  const [is3D, setIs3D] = useState(false);
  const [mapTheme, setMapTheme] = useState('parchment'); // 'parchment' | 'darkFantasy'
  const [visitedHexes, setVisitedHexes] = useState([]);
  const [territoryHexes, setTerritoryHexes] = useState([]);
  const [smokeOverrides, setSmokeOverrides] = useState({});
  const [squadPings, setSquadPings] = useState([]);
  const [pendingPing, setPendingPing] = useState(null);
  const [scannerPulseUntil, setScannerPulseUntil] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [claiming, setClaiming] = useState(false);
  const [deployingGadget, setDeployingGadget] = useState(null);
  const [offlinePackStatus, setOfflinePackStatus] = useState(null);
  const [statusNotification, setStatusNotification] = useState(null);
  const [arOverlayVisible, setArOverlayVisible] = useState(false);

  const cameraRef = useRef(null);
  const notifTimerRef = useRef(null);
  const offlineTimerRef = useRef(null);
  const handoverTimerRef = useRef(null);

  const showNotification = useCallback((msg) => {
    setStatusNotification(msg);
    if (notifTimerRef.current) clearTimeout(notifTimerRef.current);
    notifTimerRef.current = setTimeout(() => {
      notifTimerRef.current = null;
      setStatusNotification((curr) => (curr === msg ? null : curr));
    }, 4000);
  }, []);

  // Clear pending timers on unmount
  useEffect(() => {
    return () => {
      if (notifTimerRef.current) clearTimeout(notifTimerRef.current);
      if (offlineTimerRef.current) clearTimeout(offlineTimerRef.current);
      if (handoverTimerRef.current) clearTimeout(handoverTimerRef.current);
    };
  }, []);

  // Subscribe to device compass heading with unmount guard
  useEffect(() => {
    let cancelled = false;
    let sub = null;

    startHeadingWatcher((heading) => {
      if (!cancelled) setDeviceHeading(heading);
    }).then((s) => {
      if (cancelled) {
        s?.remove?.();
      } else {
        sub = s;
      }
    });

    return () => {
      cancelled = true;
      sub?.remove?.();
    };
  }, []);

  // Initialize Fog of War and Territory data
  useEffect(() => {
    let cancelled = false;

    getVisitedHexCells().then((cells) => {
      if (!cancelled) setVisitedHexes(cells);
    });

    fetchTerritories().then((data) => {
      if (!cancelled && data?.hexes) {
        setTerritoryHexes(data.hexes);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Real-time territory, smoke, gadget, and tactical ping updates via Socket.io
  useEffect(() => {
    let cancelled = false;
    let socket = null;

    const handleClaimed = ({ hex, teamName }) => {
      if (!hex?.hexId) return;
      setTerritoryHexes((prev) => [hex, ...prev.filter((h) => h.hexId !== hex.hexId)]);
      showNotification(`🚩 ${teamName} claimed Sector ${hex.hexId.slice(-4)}`);
    };

    const handleFlipped = ({ hex, previousTeamName, newTeamName }) => {
      if (!hex?.hexId) return;
      setTerritoryHexes((prev) => [hex, ...prev.filter((h) => h.hexId !== hex.hexId)]);
      showNotification(`⚔️ ${newTeamName} flipped Sector from ${previousTeamName}!`);
      playSound('fanfare');
      triggerHaptic('heavy');
    };

    const handlePingReceived = (ping) => {
      if (!ping || ping.latitude == null || ping.longitude == null) return;
      const now = Date.now();
      const expiresAt = ping.expiresAt || now + 120000;
      if (now >= expiresAt) return;
      setSquadPings((prev) => [
        ...prev.filter((p) => p.id !== ping.id && (p.expiresAt || 0) > now),
        { ...ping, expiresAt },
      ]);
      playSound('radar');
      triggerHaptic('light');
      const kind = (ping.type || 'rally').toUpperCase();
      showNotification(`📍 ${ping.userName || 'Squad'} pinged ${kind}`);
    };

    const handleGadgetActivated = (payload) => {
      if (payload?.type !== 'scanner_pulse') return;
      const expiresMs = Date.parse(payload.expiresAt);
      const nextUntil = Number.isFinite(expiresMs) ? expiresMs : Date.now() + 180000;
      setScannerPulseUntil(nextUntil);
      setNowMs(Date.now());
      playSound('radar');
      showNotification(
        `📡 ${payload.activatedBy || 'Squad'} activated Scanner Pulse (300m radar)!`
      );
    };

    const handleTerritorySmoke = (payload) => {
      if (!payload?.hexId || !payload?.smokeUntil) return;
      setSmokeOverrides((prev) => ({
        ...prev,
        [payload.hexId]: {
          hexId: payload.hexId,
          smokeUntil: payload.smokeUntil,
          smokedByTeamId: payload.smokedByTeamId,
        },
      }));
      setNowMs(Date.now());
      if (!myTeamId || String(payload.smokedByTeamId) !== String(myTeamId)) {
        showNotification(`🌫️ ${payload.teamName || 'Rival'} deployed Smoke Veil!`);
      }
    };

    getSocket().then((s) => {
      if (cancelled || !s) return;
      socket = s;
      socket.on('territory:claimed', handleClaimed);
      socket.on('territory:flipped', handleFlipped);
      socket.on('squad:ping_received', handlePingReceived);
      socket.on('squad:gadget_activated', handleGadgetActivated);
      socket.on('territory:smoke', handleTerritorySmoke);
    });

    return () => {
      cancelled = true;
      if (socket) {
        socket.off('territory:claimed', handleClaimed);
        socket.off('territory:flipped', handleFlipped);
        socket.off('squad:ping_received', handlePingReceived);
        socket.off('squad:gadget_activated', handleGadgetActivated);
        socket.off('territory:smoke', handleTerritorySmoke);
      }
    };
  }, [myTeamId, showNotification]);

  // Fog of War: Record player movement exploration
  useEffect(() => {
    if (userLocation?.latitude == null || userLocation?.longitude == null) return;
    let cancelled = false;

    recordExploration(userLocation.latitude, userLocation.longitude).then((result) => {
      if (!cancelled && result?.isNewDiscovery) {
        setVisitedHexes(result.allVisitedCells);
        triggerHaptic('light');
        playSound('radar');
        showNotification(`🗺️ Fog cleared! +${result.newlyDiscoveredCount} hexes explored`);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [userLocation?.latitude, userLocation?.longitude, showNotification]);

  // Auto-purge expired pings, smoke overrides, and Scanner Pulse timer
  const hasTimedState =
    squadPings.length > 0 ||
    Object.keys(smokeOverrides).length > 0 ||
    scannerPulseUntil != null;

  useEffect(() => {
    if (!hasTimedState) return;

    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      setSquadPings((prev) => {
        const active = prev.filter((p) => (p.expiresAt || 0) > now);
        return active.length === prev.length ? prev : active;
      });

      setSmokeOverrides((prev) => {
        const entries = Object.entries(prev);
        if (entries.length === 0) return prev;
        let changed = false;
        const next = {};
        for (const [hexId, entry] of entries) {
          const exp = Date.parse(entry?.smokeUntil);
          if (Number.isFinite(exp) && exp > now) {
            next[hexId] = entry;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      setScannerPulseUntil((prev) => (prev != null && now >= prev ? null : prev));
    }, 1000);

    return () => clearInterval(timer);
  }, [hasTimedState]);

  const scannerPulseRemainingMs = scannerPulseUntil ? Math.max(0, scannerPulseUntil - nowMs) : 0;
  const isScannerPulseActive = scannerPulseRemainingMs > 0;
  const discoveryRadiusMeters = isScannerPulseActive ? 300 : 100;

  // Build GeoJSON layers (keep territoryHexes unpolluted by transient smokeOverrides)
  const fogGeoJSON = useMemo(() => buildFogOfWarGeoJSON(visitedHexes), [visitedHexes]);
  const territoryGeoJSON = useMemo(() => buildTerritoryGeoJSON(territoryHexes), [territoryHexes]);
  const controlFields = useMemo(
    () => buildControlFieldsGeoJSON(territoryHexes),
    [territoryHexes]
  );

  const mergedSmokeHexes = useMemo(() => {
    const byId = new Map();
    for (const hex of territoryHexes) {
      if (hex?.hexId) byId.set(hex.hexId, hex);
    }
    for (const [hexId, override] of Object.entries(smokeOverrides)) {
      const existing = byId.get(hexId);
      byId.set(hexId, existing ? { ...existing, ...override, hexId } : { ...override, hexId });
    }
    return Array.from(byId.values());
  }, [territoryHexes, smokeOverrides]);

  const smokeVeilGeoJSON = useMemo(
    () => buildSmokeVeilGeoJSON(mergedSmokeHexes, myTeamId),
    [mergedSmokeHexes, myTeamId]
  );

  // Camera imperative helpers (always wrapped in try/catch for native mount safety)
  const invokeCamera = (fn) => {
    if (!cameraRef.current) return;
    try {
      Promise.resolve(fn(cameraRef.current)).catch(() => {});
    } catch {
      // MapView may still be completing native layout
    }
  };

  const handleToggle3D = () => {
    playSound('tap');
    triggerHaptic('light');
    setIs3D((prev) => {
      const next = !prev;
      const nextPitch = next ? 48 : 0;
      invokeCamera((cam) => cam.setStop({ pitch: nextPitch, duration: 500, easing: 'ease' }));
      return next;
    });
  };

  const handleZoom = (delta) => {
    playSound('tap');
    const nextZoom = Math.max(5, Math.min(20, zoomLevel + delta));
    setZoomLevel(nextZoom);
    invokeCamera((cam) => cam.zoomTo(nextZoom, { duration: 250 }));
  };

  const handleRecenter = () => {
    playSound('radar');
    triggerHaptic('medium');
    if (userLocation?.latitude != null && userLocation?.longitude != null) {
      invokeCamera((cam) =>
        cam.flyTo({
          center: [userLocation.longitude, userLocation.latitude],
          zoom: 16.5,
          duration: 800,
        })
      );
    }
    onRecenter?.();
  };

  // Handle Territory Claim / Rival Flip
  const handleClaimTerritory = async () => {
    if (userLocation?.latitude == null || userLocation?.longitude == null) {
      Alert.alert('GPS Required', 'Please wait for fresh GPS coordinates to claim territory.');
      return;
    }

    try {
      setClaiming(true);
      playSound('tap');
      triggerHaptic('medium');

      const result = await claimCurrentTerritory(userLocation.latitude, userLocation.longitude);

      if (result?.flipped) {
        playSound('fanfare');
        triggerHaptic('heavy');
        showNotification(result.message || '⚔️ Rival territory flipped!');
      } else {
        playSound('coin');
        triggerHaptic('success');
        showNotification(result?.message || '🚩 Sector captured!');
      }

      if (result?.hex?.hexId) {
        setTerritoryHexes((prev) => [
          result.hex,
          ...prev.filter((h) => h.hexId !== result.hex.hexId),
        ]);
      }
    } catch (err) {
      playSound('error');
      Alert.alert('Claim Failed', err?.message || 'Could not claim sector.');
    } finally {
      setClaiming(false);
    }
  };

  // Handle Territory Gadgets ('scanner_pulse' | 'smoke_veil')
  const handleDeployGadget = async (type) => {
    if (deployingGadget) return;
    if (
      type === 'smoke_veil' &&
      (userLocation?.latitude == null || userLocation?.longitude == null)
    ) {
      Alert.alert('GPS Required', 'Fresh GPS coordinates are needed to deploy Smoke Veil.');
      return;
    }

    try {
      setDeployingGadget(type);
      playSound('tap');
      triggerHaptic('medium');

      const res = await deployTerritoryGadget(
        type,
        userLocation?.latitude,
        userLocation?.longitude
      );

      if (type === 'scanner_pulse') {
        const expiresMs = Date.parse(res?.expiresAt);
        setScannerPulseUntil(Number.isFinite(expiresMs) ? expiresMs : Date.now() + 180000);
        setNowMs(Date.now());
        playSound('radar');
        triggerHaptic('success');
        showNotification(res?.message || '📡 Scanner Pulse active: 300m radar for 3m!');
      } else if (type === 'smoke_veil') {
        if (res?.hexId && res?.smokeUntil) {
          setSmokeOverrides((prev) => ({
            ...prev,
            [res.hexId]: {
              hexId: res.hexId,
              smokeUntil: res.smokeUntil,
              smokedByTeamId: res.smokedByTeamId || myTeamId,
            },
          }));
          setNowMs(Date.now());
        }
        playSound('coin');
        triggerHaptic('success');
        showNotification(res?.message || '🌫️ Smoke Veil deployed for 5m!');
      }
    } catch (err) {
      playSound('error');
      Alert.alert('Gadget Failed', err?.message || 'Could not deploy territory gadget.');
    } finally {
      setDeployingGadget(null);
    }
  };

  // Handle Tactical Ping Selection from Long-Press
  const handleMapLongPress = (event) => {
    const lngLat = event?.nativeEvent?.lngLat;
    if (!Array.isArray(lngLat) || lngLat.length < 2) return;
    const [longitude, latitude] = lngLat;
    if (typeof latitude !== 'number' || typeof longitude !== 'number') return;
    playSound('tap');
    triggerHaptic('medium');
    setPendingPing({ latitude, longitude });
  };

  const handleSendPing = async (type) => {
    if (!pendingPing) return;
    const coords = pendingPing;
    setPendingPing(null);
    try {
      await sendSquadPing({
        type,
        latitude: coords.latitude,
        longitude: coords.longitude,
      });
      playSound('radar');
      triggerHaptic('light');
    } catch (err) {
      playSound('error');
      Alert.alert('Ping Failed', err?.message || 'Could not send tactical ping.');
    }
  };

  // Handle Offline Tile Pack Download
  const handleDownloadOfflinePack = async () => {
    if (userLocation?.latitude == null || userLocation?.longitude == null) {
      Alert.alert('GPS Required', 'GPS position needed to calculate region bounding box.');
      return;
    }

    const lat = userLocation.latitude;
    const lng = userLocation.longitude;
    const delta = 0.015;
    const bounds = [lng - delta, lat - delta, lng + delta, lat + delta];

    setOfflinePackStatus('Downloading region tile pack...');
    triggerHaptic('medium');

    const success = await downloadRegionOfflinePack({
      name: `Region-Overworld-${Date.now()}`,
      bounds,
      minZoom: 14,
      maxZoom: 17,
      mapStyle: RPG_STYLE_URLS[mapTheme],
      onProgress: ({ percentage }) => {
        setOfflinePackStatus(`Caching tiles: ${Math.round(percentage || 0)}%`);
      },
      onError: (err) => {
        Alert.alert('Offline Pack Error', err?.message || 'Tile download failed.');
        setOfflinePackStatus(null);
      },
    });

    if (success) {
      playSound('coin');
      triggerHaptic('success');
      setOfflinePackStatus('✅ Region tiles cached for offline dead zones!');
      if (offlineTimerRef.current) clearTimeout(offlineTimerRef.current);
      offlineTimerRef.current = setTimeout(() => {
        offlineTimerRef.current = null;
        setOfflinePackStatus(null);
      }, 5000);
    }
  };

  // Unmount AR CameraView cleanly before navigating to /camera/scanner
  const handleProceedToScan = () => {
    setArOverlayVisible(false);
    if (handoverTimerRef.current) clearTimeout(handoverTimerRef.current);
    handoverTimerRef.current = setTimeout(() => {
      handoverTimerRef.current = null;
      onOpenScanner?.();
    }, 60);
  };

  // Active target checkpoint: merge checkpoint coordinates with currentClue metadata
  const targetOrder = currentClue?.order || currentOrder;
  const matchedCheckpoint =
    checkpoints.find((c) => c.order === targetOrder) || checkpoints[0] || null;
  const activeCheckpoint = matchedCheckpoint
    ? { ...matchedCheckpoint, ...(currentClue || {}) }
    : currentClue;

  let targetDistance = null;
  let compassInfo = null;
  if (
    userLocation?.latitude != null &&
    userLocation?.longitude != null &&
    activeCheckpoint?.latitude != null &&
    activeCheckpoint?.longitude != null
  ) {
    targetDistance = getDistanceInMeters(
      userLocation.latitude,
      userLocation.longitude,
      activeCheckpoint.latitude,
      activeCheckpoint.longitude
    );
    compassInfo = getBearingAndDirection(
      userLocation.latitude,
      userLocation.longitude,
      activeCheckpoint.latitude,
      activeCheckpoint.longitude
    );
  }

  const showArButton =
    !isCompleted &&
    activeCheckpoint?.latitude != null &&
    targetDistance != null &&
    targetDistance <= 25;

  const defaultCoords =
    userLocation?.latitude != null && userLocation?.longitude != null
      ? [userLocation.longitude, userLocation.latitude]
      : [DEFAULT_REGION_CENTER.longitude, DEFAULT_REGION_CENTER.latitude];

  const isMapLibreAvailable = Boolean(
    MapLibreMap && MapLibreCamera && GeoJSONSource && Layer && Marker && Platform.OS !== 'web'
  );

  return (
    <View style={styles.container}>
      {/* Map Header HUD */}
      <View style={styles.mapHeader}>
        <View style={styles.hudBadge}>
          <MaterialCommunityIcons name="fog" size={14} color="#A78BFA" />
          <Text style={styles.hudBadgeText}>{visitedHexes.length} Hexes</Text>
        </View>

        <View style={styles.hudBadge}>
          <MaterialCommunityIcons name="shield-sword" size={14} color="#F2C84B" />
          <Text style={styles.hudBadgeText}>{territoryHexes.length} Sectors</Text>
        </View>

        {isScannerPulseActive && (
          <View style={[styles.hudBadge, styles.pulseBadge]}>
            <MaterialCommunityIcons name="radar" size={13} color="#5FBF7A" />
            <Text style={styles.pulseBadgeText}>
              300m {formatCountdown(scannerPulseRemainingMs)}
            </Text>
          </View>
        )}

        <TouchableOpacity
          style={styles.themeToggleBtn}
          onPress={() => {
            playSound('tap');
            triggerHaptic('light');
            setMapTheme((t) => (t === 'parchment' ? 'darkFantasy' : 'parchment'));
          }}
          activeOpacity={0.8}
        >
          <MaterialCommunityIcons
            name={mapTheme === 'parchment' ? 'scroll' : 'sword-cross'}
            size={14}
            color="#F2C84B"
          />
          <Text style={styles.themeToggleText}>
            {mapTheme === 'parchment' ? 'Parchment' : 'Dark Realm'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Floating Status Notification */}
      {statusNotification && (
        <View style={styles.notificationBanner}>
          <Text style={styles.notificationText}>{statusNotification}</Text>
        </View>
      )}

      {/* Offline Pack Progress Toast */}
      {offlinePackStatus && (
        <View style={styles.offlineBanner}>
          <ActivityIndicator size="small" color="#F2C84B" style={{ marginRight: 6 }} />
          <Text style={styles.offlineBannerText}>{offlinePackStatus}</Text>
        </View>
      )}

      {/* Primary Map Viewport */}
      <View
        style={styles.mapViewport}
        onTouchStart={() => onPanStart?.()}
        onTouchEnd={() => onPanEnd?.()}
        onTouchCancel={() => onPanEnd?.()}
      >
        {isMapLibreAvailable ? (
          <MapLibreMap
            style={styles.mapLibre}
            mapStyle={RPG_STYLE_URLS[mapTheme]}
            logo={false}
            attribution={false}
            onLongPress={handleMapLongPress}
            onRegionWillChange={() => onPanStart?.()}
            onRegionDidChange={(e) => {
              onPanEnd?.();
              const z = e?.nativeEvent?.zoom;
              if (typeof z === 'number' && Number.isFinite(z)) {
                setZoomLevel(z);
              }
            }}
          >
            <MapLibreCamera
              ref={cameraRef}
              initialViewState={{ center: defaultCoords, zoom: 16 }}
              maxBounds={INDIA_MAPLIBRE_BOUNDS}
              pitch={is3D ? 48 : 0}
            />

            {/* Fog of War Cleared GeoJSON Layer */}
            {fogGeoJSON?.features?.length > 0 && (
              <GeoJSONSource id="fog-of-war-source" data={fogGeoJSON}>
                <Layer {...FOG_OF_WAR_LAYERS.fill} />
                <Layer {...FOG_OF_WAR_LAYERS.line} />
              </GeoJSONSource>
            )}

            {/* Territory Conquest GeoJSON Layer */}
            {territoryGeoJSON?.features?.length > 0 && (
              <GeoJSONSource id="territory-hex-source" data={territoryGeoJSON}>
                <Layer {...TERRITORY_LAYERS.fill} />
                <Layer {...TERRITORY_LAYERS.line} />
              </GeoJSONSource>
            )}

            {/* Control Fields & Ley-Lines */}
            {controlFields?.fieldsGeoJSON?.features?.length > 0 && (
              <GeoJSONSource id="control-field-source" data={controlFields.fieldsGeoJSON}>
                <Layer {...CONTROL_FIELD_LAYERS.fill} />
              </GeoJSONSource>
            )}

            {controlFields?.leyLinesGeoJSON?.features?.length > 0 && (
              <GeoJSONSource id="ley-line-source" data={controlFields.leyLinesGeoJSON}>
                <Layer {...CONTROL_FIELD_LAYERS.leyLine} />
              </GeoJSONSource>
            )}

            {/* Smoke Veil Shroud Layer */}
            {smokeVeilGeoJSON?.features?.length > 0 && (
              <GeoJSONSource id="smoke-veil-source" data={smokeVeilGeoJSON}>
                <Layer {...SMOKE_VEIL_LAYERS.fill} />
              </GeoJSONSource>
            )}

            {/* Player GPS Pin with Heading Orientation */}
            {userLocation?.latitude != null && userLocation?.longitude != null && (
              <Marker
                id="player-location"
                lngLat={[userLocation.longitude, userLocation.latitude]}
              >
                <View style={styles.playerMarkerContainer}>
                  <View
                    style={[
                      styles.headingArrow,
                      { transform: [{ rotate: `${deviceHeading}deg` }] },
                    ]}
                  >
                    <MaterialCommunityIcons name="navigation" size={24} color="#F2C84B" />
                  </View>
                  <View style={styles.playerDot} />
                </View>
              </Marker>
            )}

            {/* Teammates Live GPS Markers */}
            {(teammates || []).map((tm) => {
              if (tm?.latitude == null || tm?.longitude == null) return null;
              return (
                <Marker
                  key={`teammate-${tm.userId}`}
                  id={`teammate-${tm.userId}`}
                  lngLat={[tm.longitude, tm.latitude]}
                >
                  <View style={styles.teammateMarker}>
                    <MaterialCommunityIcons
                      name={tm.userAvatar || 'shield-account'}
                      size={18}
                      color="#5FBF7A"
                    />
                    <Text style={styles.teammateLabel} numberOfLines={1}>
                      {tm.userName}
                    </Text>
                  </View>
                </Marker>
              );
            })}

            {/* Tactical Squad Pings */}
            {squadPings.map((ping) => {
              const cfg = PING_CONFIG[ping.type] || PING_CONFIG.rally;
              return (
                <Marker
                  key={`ping-${ping.id}`}
                  id={`ping-${ping.id}`}
                  lngLat={[ping.longitude, ping.latitude]}
                >
                  <View style={[styles.pingMarker, { borderColor: cfg.color }]}>
                    <MaterialCommunityIcons name={cfg.icon} size={14} color={cfg.color} />
                    <Text style={[styles.pingLabel, { color: cfg.color }]} numberOfLines={1}>
                      {ping.userName || cfg.label}
                    </Text>
                  </View>
                </Marker>
              );
            })}

            {/* Checkpoints with 100m (or 300m Scanner Pulse) Fog Discovery Mechanics */}
            {checkpoints.map((cp) => {
              if (cp?.latitude == null || cp?.longitude == null) return null;

              const isDiscovered =
                cp.order <= currentOrder ||
                isCheckpointDiscovered(cp, userLocation, false, discoveryRadiusMeters);

              const isCurrent = cp.order === currentOrder;
              const isCleared = cp.order < currentOrder;

              return (
                <Marker
                  key={`cp-${cp._id || cp.order}`}
                  id={`cp-${cp._id || cp.order}`}
                  lngLat={[cp.longitude, cp.latitude]}
                  onPress={() => onSelectPin?.(cp)}
                >
                  <View
                    style={[
                      styles.checkpointPin,
                      !isDiscovered && styles.checkpointFogged,
                      isCurrent && styles.checkpointCurrent,
                      isCleared && styles.checkpointCleared,
                    ]}
                  >
                    <MaterialCommunityIcons
                      name={
                        !isDiscovered
                          ? 'help'
                          : isCleared
                            ? 'check-bold'
                            : isCurrent
                              ? 'crosshairs-gps'
                              : 'map-marker'
                      }
                      size={14}
                      color={
                        !isDiscovered
                          ? '#A78BFA'
                          : isCleared
                            ? '#5FBF7A'
                            : isCurrent
                              ? '#F2C84B'
                              : '#F8F4E6'
                      }
                    />
                    <Text style={styles.pinOrderText}>
                      {isDiscovered ? `#${cp.order}` : '?'}
                    </Text>
                  </View>
                </Marker>
              );
            })}
          </MapLibreMap>
        ) : (
          /* Graceful Grid Fallback for Web/Development environment */
          <View style={styles.fallbackGrid}>
            <View style={styles.gridOverlay}>
              <Text style={styles.fallbackHeader}>MAPLIBRE RPG ENGINE READY</Text>
              <Text style={styles.fallbackSub}>
                Parchment Vector Engine active. Fog of War tracking {visitedHexes.length} hexes.
              </Text>
              <View style={styles.radarStatsRow}>
                <View style={styles.radarStatBox}>
                  <Text style={styles.radarStatValue}>{visitedHexes.length}</Text>
                  <Text style={styles.radarStatLabel}>Explored Hexes</Text>
                </View>
                <View style={styles.radarStatBox}>
                  <Text style={styles.radarStatValue}>{territoryHexes.length}</Text>
                  <Text style={styles.radarStatLabel}>Claimed Sectors</Text>
                </View>
                <View style={styles.radarStatBox}>
                  <Text style={styles.radarStatValue}>{checkpoints.length}</Text>
                  <Text style={styles.radarStatLabel}>Total Waypoints</Text>
                </View>
              </View>
            </View>
          </View>
        )}

        {/* Map Control Floating Action Buttons */}
        <View style={styles.controlsColumn}>
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => handleZoom(1)}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="plus" size={20} color="#F8F4E6" />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => handleZoom(-1)}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="minus" size={20} color="#F8F4E6" />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.iconBtn, is3D && styles.activeToggleBtn]}
            onPress={handleToggle3D}
            activeOpacity={0.8}
          >
            <Text style={[styles.pitchBtnText, is3D && styles.pitchBtnTextActive]}>
              {is3D ? '3D' : '2D'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.iconBtn, styles.recenterBtn]}
            onPress={handleRecenter}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="crosshairs-gps" size={20} color="#F2C84B" />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.iconBtn}
            onPress={handleDownloadOfflinePack}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="download" size={18} color="#5FBF7A" />
          </TouchableOpacity>
        </View>

        {/* Inline Long-Press Tactical Ping Selector */}
        {pendingPing && (
          <View style={styles.pingSelectorBar}>
            <Text style={styles.pingSelectorTitle}>DROP PING:</Text>
            {(['rally', 'attack', 'defend']).map((type) => {
              const cfg = PING_CONFIG[type];
              return (
                <TouchableOpacity
                  key={type}
                  style={[styles.pingOptionBtn, { borderColor: cfg.color }]}
                  onPress={() => handleSendPing(type)}
                  activeOpacity={0.8}
                >
                  <MaterialCommunityIcons name={cfg.icon} size={14} color={cfg.color} />
                  <Text style={[styles.pingOptionText, { color: cfg.color }]}>{cfg.label}</Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity
              style={styles.pingCancelBtn}
              onPress={() => setPendingPing(null)}
              activeOpacity={0.8}
            >
              <MaterialCommunityIcons name="close" size={16} color="#C9C3DD" />
            </TouchableOpacity>
          </View>
        )}

        {/* Compass & Distance HUD Bar */}
        {targetDistance != null && (
          <View style={styles.compassBar}>
            <View style={styles.compassIndicator}>
              <MaterialCommunityIcons
                name="compass-outline"
                size={16}
                color="#F2C84B"
                style={{ marginRight: 4 }}
              />
              <Text style={styles.compassText}>
                {compassInfo?.direction || 'N'} ({compassInfo?.bearing || 0}°)
              </Text>
            </View>
            <Text style={styles.distanceText}>
              Target: {formatDistance(targetDistance)}
            </Text>
          </View>
        )}
      </View>

      {/* Territory, Gadgets & AR Relic Hunt Action Bar */}
      <View style={styles.territoryBar}>
        {showArButton && (
          <TouchableOpacity
            style={styles.arHuntButton}
            onPress={() => {
              playSound('radar');
              triggerHaptic('medium');
              setArOverlayVisible(true);
            }}
            activeOpacity={0.85}
          >
            <MaterialCommunityIcons name="treasure-chest" size={18} color="#1E1A33" />
            <Text style={styles.arHuntButtonText}>AR RELIC HUNT ({formatDistance(targetDistance)})</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.claimButton, claiming && styles.claimButtonDisabled]}
          onPress={handleClaimTerritory}
          disabled={claiming}
          activeOpacity={0.8}
        >
          {claiming ? (
            <ActivityIndicator size="small" color="#1E1A33" />
          ) : (
            <>
              <MaterialCommunityIcons name="flag-triangle" size={18} color="#1E1A33" />
              <Text style={styles.claimButtonText}>CLAIM / FLIP SECTOR (+25 XP)</Text>
            </>
          )}
        </TouchableOpacity>

        <View style={styles.gadgetsRow}>
          <TouchableOpacity
            style={[
              styles.gadgetBtn,
              isScannerPulseActive && styles.gadgetBtnActive,
              deployingGadget === 'scanner_pulse' && styles.claimButtonDisabled,
            ]}
            onPress={() => handleDeployGadget('scanner_pulse')}
            disabled={Boolean(deployingGadget)}
            activeOpacity={0.8}
          >
            {deployingGadget === 'scanner_pulse' ? (
              <ActivityIndicator size="small" color="#5FBF7A" />
            ) : (
              <>
                <MaterialCommunityIcons name="radar" size={15} color="#5FBF7A" />
                <View style={styles.gadgetTextWrap}>
                  <Text style={styles.gadgetTitle}>
                    {isScannerPulseActive
                      ? `Pulse ${formatCountdown(scannerPulseRemainingMs)}`
                      : 'Scanner Pulse'}
                  </Text>
                  <Text style={styles.gadgetMeta}>20 XP · 300m · 3m</Text>
                </View>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.gadgetBtn,
              deployingGadget === 'smoke_veil' && styles.claimButtonDisabled,
            ]}
            onPress={() => handleDeployGadget('smoke_veil')}
            disabled={Boolean(deployingGadget)}
            activeOpacity={0.8}
          >
            {deployingGadget === 'smoke_veil' ? (
              <ActivityIndicator size="small" color="#A78BFA" />
            ) : (
              <>
                <MaterialCommunityIcons name="weather-fog" size={15} color="#A78BFA" />
                <View style={styles.gadgetTextWrap}>
                  <Text style={styles.gadgetTitle}>Smoke Veil</Text>
                  <Text style={styles.gadgetMeta}>25 XP · 5m shroud</Text>
                </View>
              </>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {/* AR Relic Overlay Modal */}
      <ARRelicOverlay
        visible={arOverlayVisible}
        checkpoint={activeCheckpoint}
        userLocation={userLocation}
        onClose={() => setArOverlayVisible(false)}
        onProceedToScan={handleProceedToScan}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#1E1A33',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#3D355C',
  },
  mapHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#262042',
    borderBottomWidth: 1,
    borderBottomColor: '#3D355C',
    gap: 6,
    flexWrap: 'wrap',
  },
  hudBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E1A33',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#3D355C',
  },
  hudBadgeText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
    marginLeft: 5,
  },
  pulseBadge: {
    borderColor: '#5FBF7A',
    backgroundColor: '#152B1E',
  },
  pulseBadgeText: {
    fontSize: 10,
    fontFamily: fonts.bodyBold,
    color: '#5FBF7A',
    marginLeft: 4,
  },
  themeToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#352D5A',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  themeToggleText: {
    fontSize: 10,
    fontFamily: fonts.bodyBold,
    color: '#F2C84B',
    marginLeft: 4,
  },
  notificationBanner: {
    backgroundColor: '#7C3AED',
    paddingVertical: 5,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  notificationText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#FFFFFF',
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1F2937',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F2C84B',
  },
  offlineBannerText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F2C84B',
  },
  mapViewport: {
    height: MAP_HEIGHT,
    position: 'relative',
    backgroundColor: '#161324',
  },
  mapLibre: {
    flex: 1,
  },
  fallbackGrid: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#181528',
    padding: 16,
  },
  gridOverlay: {
    alignItems: 'center',
  },
  fallbackHeader: {
    ...typography.displayPixelSm,
    color: '#F2C84B',
    marginBottom: 6,
  },
  fallbackSub: {
    fontSize: 12,
    fontFamily: fonts.body,
    color: '#C9C3DD',
    textAlign: 'center',
    marginBottom: 16,
  },
  radarStatsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  radarStatBox: {
    backgroundColor: '#262042',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#3D355C',
  },
  radarStatValue: {
    fontSize: 18,
    fontFamily: fonts.bodyBold,
    color: '#F2C84B',
  },
  radarStatLabel: {
    fontSize: 10,
    fontFamily: fonts.body,
    color: '#A78BFA',
    marginTop: 2,
  },
  controlsColumn: {
    position: 'absolute',
    right: 12,
    top: 12,
    gap: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#262042',
    borderWidth: 1,
    borderColor: '#3D355C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeToggleBtn: {
    borderColor: '#F2C84B',
    backgroundColor: '#382B14',
  },
  pitchBtnText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
  },
  pitchBtnTextActive: {
    color: '#F2C84B',
  },
  recenterBtn: {
    borderColor: '#F2C84B',
  },
  pingSelectorBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 58,
    backgroundColor: 'rgba(30, 26, 51, 0.95)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#F2C84B',
    paddingHorizontal: 8,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  pingSelectorTitle: {
    fontSize: 10,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
  },
  pingOptionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    backgroundColor: '#262042',
  },
  pingOptionText: {
    fontSize: 10,
    fontFamily: fonts.bodyBold,
  },
  pingCancelBtn: {
    marginLeft: 'auto',
    padding: 3,
  },
  pingMarker: {
    backgroundColor: '#1E1A33',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    maxWidth: 100,
  },
  pingLabel: {
    fontSize: 9,
    fontFamily: fonts.bodyBold,
  },
  playerMarkerContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
  },
  headingArrow: {
    position: 'absolute',
    top: -4,
  },
  playerDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#F2C84B',
    borderWidth: 2,
    borderColor: '#1E1A33',
  },
  teammateMarker: {
    backgroundColor: '#1E1A33',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#5FBF7A',
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: 90,
  },
  teammateLabel: {
    fontSize: 9,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
    marginLeft: 3,
  },
  checkpointPin: {
    backgroundColor: '#262042',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#F8F4E6',
    paddingHorizontal: 6,
    paddingVertical: 3,
    flexDirection: 'row',
    alignItems: 'center',
  },
  checkpointFogged: {
    backgroundColor: '#2A1B4E',
    borderColor: '#8B5CF6',
    borderStyle: 'dashed',
  },
  checkpointCurrent: {
    borderColor: '#F2C84B',
    backgroundColor: '#382B14',
  },
  checkpointCleared: {
    borderColor: '#5FBF7A',
    backgroundColor: '#173624',
  },
  pinOrderText: {
    fontSize: 10,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
    marginLeft: 3,
  },
  compassBar: {
    position: 'absolute',
    bottom: 10,
    left: 12,
    right: 12,
    backgroundColor: 'rgba(30, 26, 51, 0.92)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#3D355C',
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  compassIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  compassText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F2C84B',
  },
  distanceText: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
  },
  territoryBar: {
    padding: 10,
    backgroundColor: '#262042',
    borderTopWidth: 1,
    borderTopColor: '#3D355C',
    gap: 8,
  },
  arHuntButton: {
    backgroundColor: '#5FBF7A',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    gap: 6,
  },
  arHuntButtonText: {
    fontSize: 12,
    fontFamily: fonts.bodyBold,
    color: '#1E1A33',
    letterSpacing: 0.5,
  },
  claimButton: {
    backgroundColor: '#F2C84B',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    gap: 6,
  },
  claimButtonDisabled: {
    opacity: 0.6,
  },
  claimButtonText: {
    fontSize: 12,
    fontFamily: fonts.bodyBold,
    color: '#1E1A33',
    letterSpacing: 0.5,
  },
  gadgetsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  gadgetBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1E1A33',
    borderWidth: 1,
    borderColor: '#3D355C',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 8,
    gap: 6,
    minHeight: 42,
  },
  gadgetBtnActive: {
    borderColor: '#5FBF7A',
    backgroundColor: '#152B1E',
  },
  gadgetTextWrap: {
    alignItems: 'flex-start',
  },
  gadgetTitle: {
    fontSize: 11,
    fontFamily: fonts.bodyBold,
    color: '#F8F4E6',
  },
  gadgetMeta: {
    fontSize: 9,
    fontFamily: fonts.body,
    color: '#A78BFA',
  },
});
