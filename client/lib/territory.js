import { cellToBoundary, gridDistance, cellToLatLng } from 'h3-js';
import api from './api';

const EARTH_RADIUS_M = 6371e3;
const DEG_TO_RAD = Math.PI / 180;

const triangleAreaSqM = (aLat, aLng, bLat, bLng, cLat, cLng) => {
  const cosLat = Math.cos(((aLat + bLat + cLat) / 3) * DEG_TO_RAD);
  const ax = aLng * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const ay = aLat * DEG_TO_RAD * EARTH_RADIUS_M;
  const bx = bLng * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const by = bLat * DEG_TO_RAD * EARTH_RADIUS_M;
  const cx = cLng * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const cy = cLat * DEG_TO_RAD * EARTH_RADIUS_M;
  return 0.5 * Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay));
};

/**
 * Fetch all claimed territory hexes & conquest rankings
 */
export async function fetchTerritories() {
  try {
    const res = await api.get('/territory');
    return res?.data ?? res;
  } catch (err) {
    console.error('[Territory] Fetch failed:', err?.data?.message || err?.message);
    return { success: false, hexes: [], leaderboard: [] };
  }
}

/**
 * Claim or flip current territory hex based on player coordinates
 */
export async function claimCurrentTerritory(latitude, longitude) {
  try {
    const res = await api.post('/territory/claim', {
      latitude,
      longitude,
    });
    return res?.data ?? res;
  } catch (err) {
    throw err?.data || err;
  }
}

/**
 * Deploy tactical territory gadget ('smoke_veil' | 'scanner_pulse')
 */
export async function deployTerritoryGadget(type, latitude, longitude) {
  try {
    const res = await api.post('/territory/gadget', {
      type,
      latitude,
      longitude,
    });
    return res?.data ?? res;
  } catch (err) {
    throw err?.data || err;
  }
}

/**
 * Build GeoJSON FeatureCollection for claimed territory hexes
 */
export function buildTerritoryGeoJSON(hexes = []) {
  const features = hexes.map((hex) => {
    const boundary = cellToBoundary(hex.hexId, true);
    return {
      type: 'Feature',
      id: hex.hexId,
      properties: {
        hexId: hex.hexId,
        teamId: hex.teamId,
        teamName: hex.teamName,
        teamColor: hex.teamColor || '#f59e0b',
        capturedByName: hex.capturedByName || 'Adventurer',
        captureCount: hex.captureCount || 1,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [boundary],
      },
    };
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}

/**
 * Build GeoJSON FeatureCollection for active Smoke Veil shrouded hexes
 */
export function buildSmokeVeilGeoJSON(hexes = [], myTeamId = null) {
  const now = Date.now();
  const features = hexes
    .filter((hex) => {
      if (!hex.smokeUntil) return false;
      const expires = Date.parse(hex.smokeUntil);
      if (!Number.isFinite(expires) || expires <= now) return false;
      // Rival teams see opaque smoke shroud; friendly team sees subtle indicator
      return !myTeamId || String(hex.smokedByTeamId) !== String(myTeamId);
    })
    .map((hex) => {
      const boundary = cellToBoundary(hex.hexId, true);
      return {
        type: 'Feature',
        id: `smoke-${hex.hexId}`,
        properties: { hexId: hex.hexId },
        geometry: {
          type: 'Polygon',
          coordinates: [boundary],
        },
      };
    });

  return {
    type: 'FeatureCollection',
    features,
  };
}

/**
 * Build Ingress-style triangular Control Fields & H3 Ley-Lines
 * Connects nearby clusters of 3+ hexes owned by the same team (max 8 H3 cells apart).
 */
export function buildControlFieldsGeoJSON(hexes = []) {
  const byTeam = {};
  for (const hex of hexes) {
    const tId = String(hex.teamId);
    if (!byTeam[tId]) byTeam[tId] = [];
    byTeam[tId].push(hex);
  }

  const fieldFeatures = [];
  const leyLineFeatures = [];

  for (const [teamId, teamHexes] of Object.entries(byTeam)) {
    if (teamHexes.length < 3) continue;

    // Take up to 12 most recent hexes per team to keep O(n^3) bounded
    const sample = teamHexes.slice(0, 12);
    const usedAnchors = new Set();

    for (let i = 0; i < sample.length - 2; i++) {
      const a = sample[i];
      if (usedAnchors.has(a.hexId)) continue;

      // Find 2 other hexes within H3 gridDistance <= 8
      const nearby = [];
      for (let j = i + 1; j < sample.length; j++) {
        const b = sample[j];
        if (usedAnchors.has(b.hexId)) continue;
        try {
          const dist = gridDistance(a.hexId, b.hexId);
          if (dist > 0 && dist <= 8) {
            nearby.push(b);
            if (nearby.length === 2) break;
          }
        } catch {
          // Ignore invalid/cross-res cells
        }
      }

      if (nearby.length >= 2) {
        const b = nearby[0];
        const c = nearby[1];
        usedAnchors.add(a.hexId);
        usedAnchors.add(b.hexId);
        usedAnchors.add(c.hexId);

        const [aLat, aLng] = cellToLatLng(a.hexId);
        const [bLat, bLng] = cellToLatLng(b.hexId);
        const [cLat, cLng] = cellToLatLng(c.hexId);

        // Only add non-degenerate triangles
        if (triangleAreaSqM(aLat, aLng, bLat, bLng, cLat, cLng) > 10) {
          const ring = [
            [aLng, aLat],
            [bLng, bLat],
            [cLng, cLat],
            [aLng, aLat],
          ];
          const teamColor = a.teamColor || '#f59e0b';

          fieldFeatures.push({
            type: 'Feature',
            properties: {
              teamId,
              teamName: a.teamName,
              teamColor,
            },
            geometry: {
              type: 'Polygon',
              coordinates: [ring],
            },
          });

          leyLineFeatures.push({
            type: 'Feature',
            properties: { teamColor },
            geometry: {
              type: 'LineString',
              coordinates: ring,
            },
          });
        }
      }
    }
  }

  return {
    fieldsGeoJSON: { type: 'FeatureCollection', features: fieldFeatures },
    leyLinesGeoJSON: { type: 'FeatureCollection', features: leyLineFeatures },
    fieldCount: fieldFeatures.length,
  };
}
