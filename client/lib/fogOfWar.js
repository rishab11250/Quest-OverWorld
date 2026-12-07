import * as h3 from 'h3-js';
import { getSetting, setSetting } from './secureStore';
import { getDistanceInMeters } from './location';

const VISITED_HEXES_KEY = 'fog_visited_hex_cells_v1';
export const FOG_RESOLUTION = 9; // ~100m hex diameter

/**
 * Get all explored H3 hex cells from persistent storage
 */
export async function getVisitedHexCells() {
  try {
    const cells = await getSetting(VISITED_HEXES_KEY, []);
    return Array.isArray(cells) ? cells : [];
  } catch (err) {
    console.error('[FogOfWar] Error loading visited hexes:', err);
    return [];
  }
}

/**
 * Record player GPS position and explore current and adjacent hex cells
 * Returns { isNewDiscovery, newlyDiscoveredCount, allVisitedCells, currentCell }
 */
export async function recordExploration(latitude, longitude, resolution = FOG_RESOLUTION) {
  if (latitude == null || longitude == null) {
    return { isNewDiscovery: false, newlyDiscoveredCount: 0, allVisitedCells: [] };
  }

  const currentCell = h3.latLngToCell(Number(latitude), Number(longitude), resolution);
  // Unfog current hex plus ring-1 adjacent hexes (visibility radius ~150m)
  const surroundingCells = h3.gridDisk(currentCell, 1);

  const existingCells = await getVisitedHexCells();
  const existingSet = new Set(existingCells);

  const newCells = [];
  for (const cell of surroundingCells) {
    if (!existingSet.has(cell)) {
      existingSet.add(cell);
      newCells.push(cell);
    }
  }

  if (newCells.length > 0) {
    const updatedArray = Array.from(existingSet);
    await setSetting(VISITED_HEXES_KEY, updatedArray);
    return {
      isNewDiscovery: true,
      newlyDiscoveredCount: newCells.length,
      allVisitedCells: updatedArray,
      currentCell,
    };
  }

  return {
    isNewDiscovery: false,
    newlyDiscoveredCount: 0,
    allVisitedCells: existingCells,
    currentCell,
  };
}

/**
 * Build GeoJSON FeatureCollection for explored hex cells (cleared fog of war)
 */
export function buildFogOfWarGeoJSON(visitedCells = []) {
  const features = visitedCells.map((hexId) => {
    const boundary = h3.cellToBoundary(hexId, true);
    return {
      type: 'Feature',
      id: hexId,
      properties: {
        hexId,
        type: 'explored_fog_clear',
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
 * Check if a checkpoint is visible / discovered by the player.
 * Rules:
 * 1. Discovered if already cleared/unlocked by sequence/clue.
 * 2. Discovered if player is physically within 100 meters.
 * 3. Otherwise hidden in mysterious fog.
 */
export function isCheckpointDiscovered(checkpoint, userLocation, isUnlockedOrCleared = false) {
  if (isUnlockedOrCleared) return true;
  if (!userLocation || checkpoint.latitude == null || checkpoint.longitude == null) {
    return false;
  }

  const distance = getDistanceInMeters(
    userLocation.latitude,
    userLocation.longitude,
    checkpoint.latitude,
    checkpoint.longitude
  );

  return distance != null && distance <= 100;
}
