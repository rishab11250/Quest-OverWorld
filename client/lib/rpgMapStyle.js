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
      'fill-opacity': 0.18,
    },
  },
  line: {
    id: 'fog-cleared-line',
    type: 'line',
    source: 'fog-of-war-source',
    paint: {
      'line-color': '#C4B5FD',
      'line-width': 1.8,
      'line-opacity': 0.7,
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
      'fill-opacity': 0.42,
    },
  },
  line: {
    id: 'territory-hex-line',
    type: 'line',
    source: 'territory-hex-source',
    paint: {
      'line-color': ['get', 'teamColor'],
      'line-width': 2.8,
      'line-opacity': 0.95,
    },
  },
};
