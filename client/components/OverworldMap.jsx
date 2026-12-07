import { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
  Alert,
  Dimensions,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import colors from '../theme/colors';
import typography from '../theme/typography';
import spacing from '../theme/spacing';
import {
  formatDistance,
  getDistanceInMeters,
  getBearingAndDirection,
  startHeadingWatcher,
} from '../lib/location';
import { triggerHaptic } from '../lib/haptics';
import { playSound } from '../lib/sound';
import { getTimeOfDayAtmosphere } from '../theme/atmosphere';
import {
  recordExploration,
  getVisitedHexCells,
  buildFogOfWarGeoJSON,
  isCheckpointDiscovered,
} from '../lib/fogOfWar';
import {
  fetchTerritories,
  claimCurrentTerritory,
  buildTerritoryGeoJSON,
} from '../lib/territory';
import {
  RPG_STYLE_URLS,
  FOG_OF_WAR_LAYERS,
  TERRITORY_LAYERS,
} from '../lib/rpgMapStyle';
import { downloadCampusOfflinePack } from '../lib/offlineTiles';
import { getSocket } from '../lib/socket';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const MAP_HEIGHT = 360;

// Safe dynamic import for MapLibre
let MapLibreGL = null;
try {
  MapLibreGL = require('@maplibre/maplibre-react-native').default;
  if (MapLibreGL && MapLibreGL.setAccessToken) {
    MapLibreGL.setAccessToken(null);
  }
} catch {
  MapLibreGL = null;
}

export default function OverworldMap({
  checkpoints = [],
  currentClue = null,
  userLocation,
  currentOrder = 1,
  isCompleted = false,
  teammates = [],
  onSelectPin,
  onRecenter,
}) {
  const atmosphere = getTimeOfDayAtmosphere();
  const [deviceHeading, setDeviceHeading] = useState(0);
  const [zoomLevel, setZoomLevel] = useState(16);
  const [mapTheme, setMapTheme] = useState('parchment'); // 'parchment' | 'darkFantasy'
  const [visitedHexes, setVisitedHexes] = useState([]);
  const [territoryHexes, setTerritoryHexes] = useState([]);
  const [claiming, setClaiming] = useState(false);
  const [offlinePackStatus, setOfflinePackStatus] = useState(null);
  const [statusNotification, setStatusNotification] = useState(null);

  const cameraRef = useRef(null);

  // Subscribe to device compass heading
  useEffect(() => {
    let sub = null;
    startHeadingWatcher((heading) => {
      setDeviceHeading(heading);
    }).then((s) => {
      sub = s;
    });
    return () => {
      if (sub?.remove) sub.remove();
    };
  }, []);

  // Initialize Fog of War and Territory data
  useEffect(() => {
    let isMounted = true;

    getVisitedHexCells().then((cells) => {
      if (isMounted) setVisitedHexes(cells);
    });

    fetchTerritories().then((data) => {
      if (isMounted && data?.hexes) {
        setTerritoryHexes(data.hexes);
      }
    });

    return () => {
      isMounted = false;
    };
  }, []);

  // Real-time territory updates via Socket.io
  useEffect(() => {
    let socket = null;
    getSocket().then((s) => {
      socket = s;
      const handleClaimed = ({ hex, teamName }) => {
        setTerritoryHexes((prev) => {
          const filtered = prev.filter((h) => h.hexId !== hex.hexId);
          return [hex, ...filtered];
        });
        showNotification(`🚩 ${teamName} claimed Sector ${hex.hexId.slice(-4)}`);
      };

      const handleFlipped = ({ hex, previousTeamName, newTeamName }) => {
        setTerritoryHexes((prev) => {
          const filtered = prev.filter((h) => h.hexId !== hex.hexId);
          return [hex, ...filtered];
        });
        showNotification(`⚔️ ${newTeamName} flipped Sector from ${previousTeamName}!`);
        playSound('level_up');
        triggerHaptic('heavy');
      };

      socket.on('territory:claimed', handleClaimed);
      socket.on('territory:flipped', handleFlipped);
    });

    return () => {
      if (socket) {
        socket.off('territory:claimed');
        socket.off('territory:flipped');
      }
    };
  }, []);

  // Fog of War: Record player movement exploration
  useEffect(() => {
    if (!userLocation?.latitude || !userLocation?.longitude) return;

    recordExploration(userLocation.latitude, userLocation.longitude).then((result) => {
      if (result.isNewDiscovery) {
        setVisitedHexes(result.allVisitedCells);
        triggerHaptic('light');
        playSound('sonar');
        showNotification(`🗺️ Fog cleared! +${result.newlyDiscoveredCount} hexes explored`);
      }
    });
  }, [userLocation?.latitude, userLocation?.longitude]);

  const showNotification = (msg) => {
    setStatusNotification(msg);
    setTimeout(() => {
      setStatusNotification((curr) => (curr === msg ? null : curr));
    }, 4000);
  };

  // Build GeoJSON features for Fog of War and Territories
  const fogGeoJSON = useMemo(() => buildFogOfWarGeoJSON(visitedHexes), [visitedHexes]);
  const territoryGeoJSON = useMemo(() => buildTerritoryGeoJSON(territoryHexes), [territoryHexes]);

  // Recenter Camera to User Coordinates
  const handleRecenter = () => {
    playSound('radar');
    triggerHaptic('medium');
    if (cameraRef.current && userLocation?.latitude && userLocation?.longitude) {
      cameraRef.current.setCamera({
        centerCoordinate: [userLocation.longitude, userLocation.latitude],
        zoomLevel: 16.5,
        animationDuration: 800,
        animationMode: 'flyTo',
      });
    }
    if (onRecenter) onRecenter();
  };

  // Handle Territory Claim / Rival Flip
  const handleClaimTerritory = async () => {
    if (!userLocation?.latitude || !userLocation?.longitude) {
      Alert.alert('GPS Required', 'Please wait for fresh GPS coordinates to claim territory.');
      return;
    }

    try {
      setClaiming(true);
      playSound('button_tap');
      triggerHaptic('medium');

      const result = await claimCurrentTerritory(userLocation.latitude, userLocation.longitude);

      if (result.flipped) {
        playSound('level_up');
        triggerHaptic('heavy');
        showNotification(result.message || '⚔️ Rival territory flipped!');
      } else {
        playSound('quest_complete');
        triggerHaptic('success');
        showNotification(result.message || '🚩 Sector captured!');
      }

      if (result.hex) {
        setTerritoryHexes((prev) => {
          const filtered = prev.filter((h) => h.hexId !== result.hex.hexId);
          return [result.hex, ...filtered];
        });
      }
    } catch (err) {
      Alert.alert('Claim Failed', err.message || 'Could not claim sector.');
    } finally {
      setClaiming(false);
    }
  };

  // Handle Offline Tile Pack Download
  const handleDownloadOfflinePack = async () => {
    if (!userLocation?.latitude || !userLocation?.longitude) {
      Alert.alert('GPS Required', 'GPS position needed to calculate campus bounding box.');
      return;
    }

    const lat = userLocation.latitude;
    const lng = userLocation.longitude;
    const delta = 0.015;
    const bounds = [
      [lng - delta, lat - delta], // SW
      [lng + delta, lat + delta], // NE
    ];

    setOfflinePackStatus('Downloading campus tile pack...');
    triggerHaptic('medium');

    const success = await downloadCampusOfflinePack({
      name: `Campus-Overworld-${Date.now()}`,
      bounds,
      minZoom: 14,
      maxZoom: 17,
      styleURL: RPG_STYLE_URLS[mapTheme],
      onProgress: ({ percentage }) => {
        setOfflinePackStatus(`Caching tiles: ${Math.round(percentage)}%`);
      },
      onError: (err) => {
        Alert.alert('Offline Pack Error', err?.message || 'Tile download failed.');
        setOfflinePackStatus(null);
      },
    });

    if (success) {
      playSound('quest_complete');
      triggerHaptic('success');
      setOfflinePackStatus('✅ Campus tiles cached for offline dead zones!');
      setTimeout(() => setOfflinePackStatus(null), 5000);
    }
  };

  // Active target distance & compass info
  const activeCheckpoint =
    currentClue || (checkpoints.length > 0 ? checkpoints.find((c) => c.order === currentOrder) || checkpoints[0] : null);

  let targetDistance = null;
  let compassInfo = null;
  if (userLocation?.latitude && activeCheckpoint?.latitude) {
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

  const defaultCoords = userLocation
    ? [userLocation.longitude, userLocation.latitude]
    : [77.5946, 12.9716];

  const isMapLibreAvailable = Boolean(MapLibreGL && MapLibreGL.MapView && Platform.OS !== 'web');

  return (
    <View style={styles.container}>
      {/* Map Header HUD */}
      <View style={styles.mapHeader}>
        <View style={styles.hudBadge}>
          <MaterialCommunityIcons name="fog" size={14} color="#A78BFA" />
          <Text style={styles.hudBadgeText}>{visitedHexes.length} Hexes Explored</Text>
        </View>

        <View style={styles.hudBadge}>
          <MaterialCommunityIcons name="shield-sword" size={14} color="#F2C84B" />
          <Text style={styles.hudBadgeText}>{territoryHexes.length} Sectors Held</Text>
        </View>

        <TouchableOpacity
          style={styles.themeToggleBtn}
          onPress={() => {
            playSound('button_tap');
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
      <View style={styles.mapViewport}>
        {isMapLibreAvailable ? (
          <MapLibreGL.MapView
            style={styles.mapLibre}
            styleURL={RPG_STYLE_URLS[mapTheme]}
            logoEnabled={false}
            attributionEnabled={false}
          >
            <MapLibreGL.Camera
              ref={cameraRef}
              centerCoordinate={defaultCoords}
              zoomLevel={zoomLevel}
              animationMode="flyTo"
              animationDuration={800}
            />

            {/* Fog of War Cleared GeoJSON Layer */}
            {fogGeoJSON?.features?.length > 0 && (
              <MapLibreGL.ShapeSource id="fog-of-war-source" shape={fogGeoJSON}>
                <MapLibreGL.FillLayer {...FOG_OF_WAR_LAYERS.fill} />
                <MapLibreGL.LineLayer {...FOG_OF_WAR_LAYERS.line} />
              </MapLibreGL.ShapeSource>
            )}

            {/* Territory Conquest GeoJSON Layer */}
            {territoryGeoJSON?.features?.length > 0 && (
              <MapLibreGL.ShapeSource id="territory-hex-source" shape={territoryGeoJSON}>
                <MapLibreGL.FillLayer {...TERRITORY_LAYERS.fill} />
                <MapLibreGL.LineLayer {...TERRITORY_LAYERS.line} />
              </MapLibreGL.ShapeSource>
            )}

            {/* Player GPS Pin with Heading Orientation */}
            {userLocation?.latitude && (
              <MapLibreGL.PointAnnotation
                id="player-location"
                coordinate={[userLocation.longitude, userLocation.latitude]}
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
              </MapLibreGL.PointAnnotation>
            )}

            {/* Teammates Live GPS Markers */}
            {(teammates || []).map((tm) => {
              if (!tm.latitude || !tm.longitude) return null;
              return (
                <MapLibreGL.PointAnnotation
                  key={`teammate-${tm.userId}`}
                  id={`teammate-${tm.userId}`}
                  coordinate={[tm.longitude, tm.latitude]}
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
                </MapLibreGL.PointAnnotation>
              );
            })}

            {/* Checkpoints with 100m Fog Discovery Mechanics */}
            {checkpoints.map((cp) => {
              if (!cp.latitude || !cp.longitude) return null;

              // Rule: Checkpoint appears if cleared/unlocked OR team is within 100m
              const isDiscovered =
                cp.order <= currentOrder ||
                isCheckpointDiscovered(cp, userLocation, false);

              const isCurrent = cp.order === currentOrder;
              const isCleared = cp.order < currentOrder;

              return (
                <MapLibreGL.PointAnnotation
                  key={`cp-${cp._id}`}
                  id={`cp-${cp._id}`}
                  coordinate={[cp.longitude, cp.latitude]}
                  onSelected={() => onSelectPin?.(cp)}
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
                </MapLibreGL.PointAnnotation>
              );
            })}
          </MapLibreGL.MapView>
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
            onPress={() => {
              playSound('button_tap');
              setZoomLevel((z) => Math.min(20, z + 1));
            }}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="plus" size={20} color="#F8F4E6" />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => {
              playSound('button_tap');
              setZoomLevel((z) => Math.max(10, z - 1));
            }}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons name="minus" size={20} color="#F8F4E6" />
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

      {/* Territory Action Bar: Claim / Flip Hex */}
      <View style={styles.territoryBar}>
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
              <Text style={styles.claimButtonText}>
                CLAIM / FLIP SECTOR (+25 XP)
              </Text>
            </>
          )}
        </TouchableOpacity>
      </View>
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
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#262042',
    borderBottomWidth: 1,
    borderBottomColor: '#3D355C',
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
    fontFamily: typography.pixelBold,
    color: '#F8F4E6',
    marginLeft: 5,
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
    fontFamily: typography.pixelBold,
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
    fontFamily: typography.pixelBold,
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
    fontFamily: typography.pixelBold,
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
    fontSize: 14,
    fontFamily: typography.pixelBold,
    color: '#F2C84B',
    marginBottom: 4,
  },
  fallbackSub: {
    fontSize: 11,
    fontFamily: typography.pixel,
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
    fontFamily: typography.pixelBold,
    color: '#F2C84B',
  },
  radarStatLabel: {
    fontSize: 10,
    fontFamily: typography.pixel,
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
  recenterBtn: {
    borderColor: '#F2C84B',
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
    fontFamily: typography.pixelBold,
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
    fontFamily: typography.pixelBold,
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
    fontFamily: typography.pixelBold,
    color: '#F2C84B',
  },
  distanceText: {
    fontSize: 11,
    fontFamily: typography.pixelBold,
    color: '#F8F4E6',
  },
  territoryBar: {
    padding: 10,
    backgroundColor: '#262042',
    borderTopWidth: 1,
    borderTopColor: '#3D355C',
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
    fontFamily: typography.pixelBold,
    color: '#1E1A33',
    letterSpacing: 0.5,
  },
});
