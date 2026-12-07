/**
 * MapLibre Custom RPG Styled Tile Specifications
 * Styled with parchment and dark fantasy pixel/adventure aesthetics.
 */

export const RPG_STYLE_URLS = {
  parchment: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
  darkFantasy: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  demotiles: 'https://demotiles.maplibre.org/style.json',
};

export const FOG_OF_WAR_LAYERS = {
  fill: {
    id: 'fog-cleared-fill',
    type: 'fill',
    source: 'fog-of-war-source',
    paint: {
      'fill-color': '#8B5CF6',
      'fill-opacity': 0.16,
    },
  },
  line: {
    id: 'fog-cleared-line',
    type: 'line',
    source: 'fog-of-war-source',
    paint: {
      'line-color': '#C4B5FD',
      'line-width': 1.6,
      'line-opacity': 0.65,
      'line-dasharray': [2, 2],
    },
  },
};

export const TERRITORY_LAYERS = {
  fill: {
    id: 'territory-hex-fill',
    type: 'fill',
    source: 'territory-hex-source',
    paint: {
      'fill-color': ['get', 'teamColor'],
      'fill-opacity': 0.4,
    },
  },
  line: {
    id: 'territory-hex-line',
    type: 'line',
    source: 'territory-hex-source',
    paint: {
      'line-color': ['get', 'teamColor'],
      'line-width': 2.6,
      'line-opacity': 0.95,
    },
  },
};

export const CONTROL_FIELD_LAYERS = {
  fill: {
    id: 'control-field-fill',
    type: 'fill',
    source: 'control-field-source',
    paint: {
      'fill-color': ['get', 'teamColor'],
      'fill-opacity': 0.22,
    },
  },
  leyLine: {
    id: 'control-field-leyline',
    type: 'line',
    source: 'ley-line-source',
    paint: {
      'line-color': ['get', 'teamColor'],
      'line-width': 2.2,
      'line-opacity': 0.9,
      'line-dasharray': [4, 2],
    },
  },
};

export const SMOKE_VEIL_LAYERS = {
  fill: {
    id: 'smoke-veil-fill',
    type: 'fill',
    source: 'smoke-veil-source',
    paint: {
      'fill-color': '#0F172A',
      'fill-opacity': 0.88,
    },
  },
};
