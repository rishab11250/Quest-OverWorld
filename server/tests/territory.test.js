const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const h3 = require('h3-js');
const { getTeamColor } = require('../controllers/territoryController');

describe('Territory & H3 Hex Math', () => {
  test('derives valid resolution 9 H3 hex from coordinates', () => {
    const lat = 12.9716;
    const lng = 77.5946;
    const hexId = h3.latLngToCell(lat, lng, 9);

    assert.ok(h3.isValidCell(hexId));
    assert.equal(h3.getResolution(hexId), 9);

    // Ensure center can be reconstructed
    const [centerLat, centerLng] = h3.cellToLatLng(hexId);
    assert.ok(Math.abs(centerLat - lat) < 0.01);
    assert.ok(Math.abs(centerLng - lng) < 0.01);
  });

  test('converts H3 hex to GeoJSON polygon boundary rings', () => {
    const hexId = h3.latLngToCell(12.9716, 77.5946, 9);
    const boundary = h3.cellToBoundary(hexId, true);

    assert.ok(Array.isArray(boundary));
    assert.ok(boundary.length >= 6); // Hexagonal vertices
    // Each vertex must be [lng, lat]
    boundary.forEach(([lng, lat]) => {
      assert.ok(typeof lng === 'number' && lng >= -180 && lng <= 180);
      assert.ok(typeof lat === 'number' && lat >= -90 && lat <= 90);
    });
  });

  test('generates deterministic vibrant team colors for territory claiming', () => {
    const colorA = getTeamColor('660000000000000000000001');
    const colorB = getTeamColor('660000000000000000000002');
    const colorA2 = getTeamColor('660000000000000000000001');

    assert.ok(typeof colorA === 'string' && colorA.startsWith('#'));
    assert.equal(colorA, colorA2);
  });
});
