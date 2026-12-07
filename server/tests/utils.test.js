const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { getDistanceInMeters } = require('../utils/geo');
const {
  calculateGuildLevel,
  getGuildPerks,
  calculateAwardedXp,
  getPerkLossWarning,
} = require('../utils/guildPerks');
const { maskEmail } = require('../utils/maskEmail');

describe('Geo Utility (Haversine Distance)', () => {
  test('returns 0 for identical points', () => {
    const dist = getDistanceInMeters(12.9716, 77.5946, 12.9716, 77.5946);
    assert.equal(dist, 0);
  });

  test('calculates accurate distance between known campus coordinates', () => {
    // Approx 111 meters per 0.001 deg latitude
    const dist = getDistanceInMeters(12.9716, 77.5946, 12.9726, 77.5946);
    assert.ok(dist >= 110 && dist <= 112);
  });

  test('returns null when any coordinate is missing', () => {
    assert.equal(getDistanceInMeters(null, 77.5946, 12.9726, 77.5946), null);
    assert.equal(getDistanceInMeters(12.9716, undefined, 12.9726, 77.5946), null);
  });
});

describe('Guild Perks & XP Utility', () => {
  test('calculates guild level correctly based on score', () => {
    assert.equal(calculateGuildLevel(0), 1);
    assert.equal(calculateGuildLevel(249), 1);
    assert.equal(calculateGuildLevel(250), 2);
    assert.equal(calculateGuildLevel(500), 3);
    assert.equal(calculateGuildLevel(1000), 5);
  });

  test('applies 10% multiplier for guild level 2+', () => {
    const lvl1 = calculateAwardedXp(100, 100);
    assert.equal(lvl1.finalPoints, 100);
    assert.equal(lvl1.bonusXp, 0);

    const lvl2 = calculateAwardedXp(100, 300);
    assert.equal(lvl2.finalPoints, 110);
    assert.equal(lvl2.bonusXp, 10);
    assert.equal(lvl2.hasBuff, true);
  });

  test('warns when spending score drops a guild perk level', () => {
    const warning = getPerkLossWarning(260, 240);
    assert.ok(warning && warning.includes('Guild Level 2 to 1'));

    const noWarning = getPerkLossWarning(260, 255);
    assert.equal(noWarning, null);
  });
});

describe('Mask Email Utility', () => {
  test('masks email usernames correctly', () => {
    const masked = maskEmail('captain_john@gmail.com');
    assert.ok(masked.startsWith('c'));
    assert.ok(masked.endsWith('@gmail.com'));
    assert.ok(masked.includes('***'));
  });
});
