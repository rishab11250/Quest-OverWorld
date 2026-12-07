import * as h3 from 'h3-js';
import api from './api';

/**
 * Fetch all claimed territory hexes & conquest rankings
 */
export async function fetchTerritories() {
  try {
    const res = await api.get('/territory');
    return res.data;
  } catch (err) {
    console.error('[Territory] Fetch failed:', err?.response?.data?.message || err.message);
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
    return res.data;
  } catch (err) {
    throw err?.response?.data || { message: err.message || 'Failed to claim territory.' };
  }
}

/**
 * Build GeoJSON FeatureCollection for claimed territory hexes
 */
export function buildTerritoryGeoJSON(hexes = []) {
  const features = hexes.map((hex) => {
    const boundary = h3.cellToBoundary(hex.hexId, true);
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
