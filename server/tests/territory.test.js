const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const h3 = require('h3-js');
const {
  getTeamColor,
  claimTerritory,
  useTerritoryGadget,
} = require('../controllers/territoryController');
const { isWithinRegionBounds } = require('../utils/geo');
const Team = require('../models/Team');
const TerritoryHex = require('../models/TerritoryHex');

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

describe('Territory & H3 Hex Math', () => {
  test('derives valid resolution 9 H3 hex from coordinates across India & Gujarat', () => {
    const points = [
      [12.9716, 77.5946], // Bengaluru
      [23.0225, 72.5714], // Ahmedabad
      [21.1702, 72.8311], // Surat
    ];

    for (const [lat, lng] of points) {
      const hexId = h3.latLngToCell(lat, lng, 9);
      assert.ok(h3.isValidCell(hexId));
      assert.equal(h3.getResolution(hexId), 9);

      const [centerLat, centerLng] = h3.cellToLatLng(hexId);
      assert.ok(Math.abs(centerLat - lat) < 0.01);
      assert.ok(Math.abs(centerLng - lng) < 0.01);
      assert.equal(isWithinRegionBounds(centerLat, centerLng), true);
    }
  });

  test('converts H3 hex to GeoJSON polygon boundary rings', () => {
    const hexId = h3.latLngToCell(23.0225, 72.5714, 9);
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
    assert.notEqual(colorA, undefined);
    assert.notEqual(colorB, undefined);
    assert.equal(colorA, colorA2);
  });
});

describe('Territory Trust Boundaries & Regional Enforcement', () => {
  test('claimTerritory rejects out-of-region coordinates and out-of-region clientHexId', async (t) => {
    const teamStub = { _id: '660000000000000000000010', name: 'Gujarat Guild', status: 'active', isBanned: false };
    t.mock.method(Team, 'findOne', async () => teamStub);

    // Out-of-region GPS
    const res1 = createMockRes();
    await claimTerritory(
      { body: { latitude: 51.5074, longitude: -0.1278 }, user: { _id: 'u1', name: 'Aria' }, app: {} },
      res1,
      (err) => {
        throw err;
      }
    );
    assert.equal(res1.statusCode, 400);

    // Valid Gujarat GPS + out-of-region spoofed clientHexId
    const londonHex = h3.latLngToCell(51.5074, -0.1278, 9);
    const res2 = createMockRes();
    await claimTerritory(
      {
        body: { latitude: 23.0225, longitude: 72.5714, hexId: londonHex },
        user: { _id: 'u1', name: 'Aria' },
        app: {},
      },
      res2,
      (err) => {
        throw err;
      }
    );
    assert.equal(res2.statusCode, 400);
  });

  test('useTerritoryGadget validates region before deducting XP and supports neutral-hex smoke_veil', async (t) => {
    const teamStub = { _id: '660000000000000000000010', name: 'Gujarat Guild', status: 'active', isBanned: false };
    t.mock.method(Team, 'findOne', async () => teamStub);
    const deductMock = t.mock.method(Team, 'findOneAndUpdate', async () => ({
      ...teamStub,
      score: 75,
    }));

    // Out-of-region smoke_veil must fail BEFORE score deduction
    const resBad = createMockRes();
    await useTerritoryGadget(
      {
        body: { type: 'smoke_veil', latitude: 40.7128, longitude: -74.006 },
        user: { _id: 'u1', name: 'Aria' },
        app: {},
      },
      resBad,
      (err) => {
        throw err;
      }
    );
    assert.equal(resBad.statusCode, 400);
    assert.equal(deductMock.mock.calls.length, 0);

    // Neutral-hex smoke_veil in Ahmedabad updates without upsert, emits territory:smoke, returns 200
    const hexUpdateMock = t.mock.method(TerritoryHex, 'findOneAndUpdate', async () => null);
    const emitted = [];
    const resOk = createMockRes();
    await useTerritoryGadget(
      {
        body: { type: 'smoke_veil', latitude: 23.0225, longitude: 72.5714 },
        user: { _id: 'u1', name: 'Aria' },
        app: {
          io: {
            emit(event, payload) {
              emitted.push({ event, payload });
            },
          },
        },
      },
      resOk,
      (err) => {
        throw err;
      }
    );

    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.success, true);
    assert.equal(resOk.body.smokedByTeamId, teamStub._id);
    assert.equal(resOk.body.hexId, h3.latLngToCell(23.0225, 72.5714, 9));
    assert.equal(deductMock.mock.calls.length, 1);
    assert.equal(hexUpdateMock.mock.calls.length, 1);
    assert.equal(hexUpdateMock.mock.calls[0].arguments[2], undefined); // No { upsert: true }
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].event, 'territory:smoke');
    assert.equal(emitted[0].payload.smokedByTeamId, teamStub._id);
  });
});
