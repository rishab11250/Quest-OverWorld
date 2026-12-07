import { Platform } from 'react-native';

let MapLibreGL = null;
try {
  MapLibreGL = require('@maplibre/maplibre-react-native').default;
} catch {
  MapLibreGL = null;
}

/**
 * Download offline tile pack for campus region to endure Wi-Fi dead zones
 */
export async function downloadCampusOfflinePack({
  name = 'Campus-Overworld-Pack',
  bounds, // [[west, south], [east, north]]
  minZoom = 14,
  maxZoom = 18,
  styleURL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  onProgress,
  onError,
}) {
  if (Platform.OS === 'web' || !MapLibreGL?.offlineManager) {
    console.log('[OfflineTiles] Offline packs not supported in current environment.');
    return null;
  }

  try {
    const defaultBounds = bounds || [
      [77.585, 12.965], // South-West
      [77.605, 12.985], // North-East
    ];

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

    await MapLibreGL.offlineManager.createPack(
      {
        name,
        styleURL,
        minZoom,
        maxZoom,
        bounds: defaultBounds,
      },
      progressListener,
      errorListener
    );

    return true;
  } catch (err) {
    console.error('[OfflineTiles] Failed to create pack:', err);
    if (onError) onError(err);
    return false;
  }
}

/**
 * List all downloaded offline packs
 */
export async function getOfflinePacks() {
  if (Platform.OS === 'web' || !MapLibreGL?.offlineManager) {
    return [];
  }
  try {
    return await MapLibreGL.offlineManager.getPacks();
  } catch (err) {
    console.error('[OfflineTiles] Failed to get packs:', err);
    return [];
  }
}

/**
 * Delete an offline pack
 */
export async function deleteOfflinePack(name) {
  if (Platform.OS === 'web' || !MapLibreGL?.offlineManager) {
    return false;
  }
  try {
    await MapLibreGL.offlineManager.deletePack(name);
    return true;
  } catch (err) {
    console.error('[OfflineTiles] Failed to delete pack:', err);
    return false;
  }
}
