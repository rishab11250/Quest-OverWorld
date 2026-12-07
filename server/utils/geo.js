const GUJARAT_BOUNDS = {
  minLat: 20.1,
  maxLat: 24.75,
  minLng: 68.1,
  maxLng: 74.5,
};

const INDIA_BOUNDS = {
  minLat: 6.5,
  maxLat: 37.6,
  minLng: 68.0,
  maxLng: 97.5,
};

const INDIA_MAPLIBRE_BOUNDS = [
  INDIA_BOUNDS.minLng,
  INDIA_BOUNDS.minLat,
  INDIA_BOUNDS.maxLng,
  INDIA_BOUNDS.maxLat,
];

const DEFAULT_REGION_CENTER = {
  latitude: 23.0225,
  longitude: 72.5714,
  label: 'Ahmedabad, Gujarat',
};

const isValidCoordinate = (lat, lng) => {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
};

const isWithinRegionBounds = (lat, lng, region = 'india') => {
  if (!isValidCoordinate(lat, lng)) return false;
  const bounds = region === 'gujarat' ? GUJARAT_BOUNDS : INDIA_BOUNDS;
  return (
    lat >= bounds.minLat &&
    lat <= bounds.maxLat &&
    lng >= bounds.minLng &&
    lng <= bounds.maxLng
  );
};

/**
 * Calculate distance between two GPS points in meters using the Haversine formula.
 */
const getDistanceInMeters = (lat1, lon1, lat2, lon2) => {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) {
    return null;
  }

  const R = 6371e3; // Earth radius in meters
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
};

module.exports = {
  GUJARAT_BOUNDS,
  INDIA_BOUNDS,
  INDIA_MAPLIBRE_BOUNDS,
  DEFAULT_REGION_CENTER,
  isValidCoordinate,
  isWithinRegionBounds,
  getDistanceInMeters,
};
