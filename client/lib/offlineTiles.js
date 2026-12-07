import { Platform } from 'react-native';
import { RPG_STYLE_URLS } from './rpgMapStyle';

let OfflineManager = null;
try {
  ({ OfflineManager } = require('@maplibre/maplibre-react-native'));
} catch {
  OfflineManager = null;
}

const DEFAULT_GUJARAT_BOUNDS = [72.52, 22.98, 72.62, 23.08]; // Ahmedabad region [west, south, east, north]

const normalizeBounds = (bounds) => {
  if (Array.isArray(bounds)) {
    if (bounds.length === 4 && bounds.every((n) => typeof n === 'number')) {
      return bounds;
    }
    if (
      bounds.length === 2 &&
      Array.isArray(bounds[0]) &&
      Array.isArray(bounds[1]) &&
      bounds[0].length >= 2 &&
      bounds[1].length >= 2
    ) {
      return [bounds[0][0], bounds[0][1], bounds[1][0], bounds[1][1]];
    }
  }
  return DEFAULT_GUJARAT_BOUNDS;
};

/**
 * Download offline tile pack for Gujarat / India gameplay region to endure dead zones
 */
export async function downloadRegionOfflinePack({
  name = 'Gujarat-Overworld-Pack',
  metadata,
  bounds,
  minZoom = 14,
  maxZoom = 17,
  mapStyle,
  styleURL,
  onProgress,
  onError,
} = {}) {
  if (Platform.OS === 'web' || !OfflineManager) {
    console.log('[OfflineTiles] Offline packs not supported in current environment.');
    return null;
  }

  try {
    const resolvedStyle = mapStyle || styleURL || RPG_STYLE_URLS.parchment;
    const resolvedBounds = normalizeBounds(bounds);
    const resolvedMetadata = metadata || (name ? { name } : undefined);

    const progressListener = (offlineRegion, status) => {
      if (onProgress && status) {
        onProgress({
          percentage: status.percentage,
          completedTileCount: status.completedTileCount,
          completedResourceCount: status.completedResourceCount,
        });
      }
    };

    const errorListener = (offlineRegion, err) => {
      console.error('[OfflineTiles] Download error:', err);
      if (onError) onError(err);
    };

    const pack = await OfflineManager.createPack(
      {
        mapStyle: resolvedStyle,
        bounds: resolvedBounds,
        minZoom,
        maxZoom,
        ...(resolvedMetadata ? { metadata: resolvedMetadata } : {}),
      },
      progressListener,
      errorListener
    );

    return pack || true;
  } catch (err) {
    console.error('[OfflineTiles] Failed to create pack:', err);
    if (onError) onError(err);
    return false;
  }
}

export const downloadCampusOfflinePack = downloadRegionOfflinePack;

/**
 * List all downloaded offline packs
 */
export async function getOfflinePacks() {
  if (Platform.OS === 'web' || !OfflineManager) {
    return [];
  }
  try {
    return await OfflineManager.getPacks();
  } catch (err) {
    console.error('[OfflineTiles] Failed to get packs:', err);
    return [];
  }
}

/**
 * Delete an offline pack by ID or metadata.name
 */
export async function deleteOfflinePack(idOrName) {
  if (Platform.OS === 'web' || !OfflineManager || !idOrName) {
    return false;
  }
  try {
    const packs = await OfflineManager.getPacks();
    const matched = Array.isArray(packs)
      ? packs.find((p) => p.id === idOrName || p.metadata?.name === idOrName)
      : null;
    await OfflineManager.deletePack(matched ? matched.id : idOrName);
    return true;
  } catch (err) {
    console.error('[OfflineTiles] Failed to delete pack:', err);
    return false;
  }
}
