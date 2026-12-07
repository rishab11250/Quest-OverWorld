const h3 = require('h3-js');
const TerritoryHex = require('../models/TerritoryHex');
const Team = require('../models/Team');
const TeamActivity = require('../models/TeamActivity');
const { isValidCoordinate, isWithinRegionBounds } = require('../utils/geo');

const TEAM_COLORS = [
  '#f59e0b', // Amber Gold
  '#ef4444', // Crimson Flame
  '#06b6d4', // Mystic Cyan
  '#10b981', // Emerald Forest
  '#8b5cf6', // Arcane Violet
  '#ec4899', // Radiant Rose
  '#3b82f6', // Azure Sea
  '#14b8a6', // Abyssal Teal
];

const getTeamColor = (teamIdStr) => {
  let hash = 0;
  for (let i = 0; i < teamIdStr.length; i++) {
    hash = (hash << 5) - hash + teamIdStr.charCodeAt(i);
    hash |= 0;
  }
  return TEAM_COLORS[Math.abs(hash) % TEAM_COLORS.length];
};

// @desc    Get all claimed territory hexes & team conquest standings
// @route   GET /api/territory
// @access  Public
const getTerritories = async (req, res, next) => {
  try {
    const hexes = await TerritoryHex.find().sort({ updatedAt: -1 }).limit(500);

    // Compute territory leaderboard counts
    const countsByTeam = {};
    for (const hex of hexes) {
      const tId = hex.teamId.toString();
      if (!countsByTeam[tId]) {
        countsByTeam[tId] = {
          teamId: tId,
          teamName: hex.teamName,
          teamColor: hex.teamColor,
          hexCount: 0,
        };
      }
      countsByTeam[tId].hexCount += 1;
    }

    const leaderboard = Object.values(countsByTeam).sort((a, b) => b.hexCount - a.hexCount);

    return res.status(200).json({
      success: true,
      count: hexes.length,
      hexes,
      leaderboard,
    });
  } catch (error) {
    return next(error);
  }
};

// @desc    Claim or flip territory hex using current GPS coordinates
// @route   POST /api/territory/claim
// @access  Private
const claimTerritory = async (req, res, next) => {
  let serverHexId = null;
  try {
    const { latitude, longitude, hexId: clientHexId } = req.body;

    if (latitude == null || longitude == null) {
      return res.status(400).json({ message: 'GPS latitude and longitude are required.' });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);

    if (!isValidCoordinate(lat, lng)) {
      return res.status(400).json({ message: 'Invalid GPS coordinates provided.' });
    }

    if (!isWithinRegionBounds(lat, lng)) {
      return res
        .status(400)
        .json({ message: 'GPS coordinates are outside the supported Gujarat / India gameplay region.' });
    }

    if (clientHexId != null && clientHexId !== '') {
      if (!h3.isValidCell(clientHexId)) {
        return res.status(400).json({ message: 'Invalid territory cell identifier.' });
      }
      const [cLat, cLng] = h3.cellToLatLng(clientHexId);
      if (!isWithinRegionBounds(cLat, cLng)) {
        return res
          .status(400)
          .json({ message: 'Territory cell is outside the supported Gujarat / India gameplay region.' });
      }
    }

    // Find requesting user's active team
    const team = await Team.findOne({ members: req.user._id });
    if (!team || team.isBanned || team.status !== 'active') {
      return res.status(400).json({ message: 'Must belong to an active, unbanned party to claim territory.' });
    }

    // Calculate authoritative server H3 cell (Resolution 9 = ~100m hex radius)
    serverHexId = h3.latLngToCell(lat, lng, 9);
    const hexId = serverHexId;
    const centerCoords = h3.cellToLatLng(serverHexId);
    const center = {
      latitude: centerCoords[0],
      longitude: centerCoords[1],
    };

    const teamColor = getTeamColor(team._id.toString());
    const existingHex = await TerritoryHex.findOne({ hexId });

    // Case 1: Hex already owned by player's team (Reinforce)
    if (existingHex && existingHex.teamId.toString() === team._id.toString()) {
      const now = Date.now();
      const lastClaimed = new Date(existingHex.claimedAt).getTime();
      const cooldownMs = 60 * 1000; // 1 minute reinforcement cooldown

      if (now - lastClaimed < cooldownMs) {
        return res.status(200).json({
          success: true,
          message: 'Territory already held by your party! (Reinforcement ready shortly)',
          hex: existingHex,
          alreadyOwned: true,
        });
      }

      existingHex.captureCount += 1;
      existingHex.claimedAt = new Date();
      existingHex.capturedBy = req.user._id;
      existingHex.capturedByName = req.user.name;
      await existingHex.save();

      return res.status(200).json({
        success: true,
        message: '🛡️ Territory reinforced! Defense fortified.',
        hex: existingHex,
        reinforced: true,
      });
    }

    // Case 2: Hex owned by rival team (FLIP)
    if (existingHex && existingHex.teamId.toString() !== team._id.toString()) {
      const previousTeamName = existingHex.teamName;
      existingHex.teamId = team._id;
      existingHex.teamName = team.name;
      existingHex.teamColor = teamColor;
      existingHex.capturedBy = req.user._id;
      existingHex.capturedByName = req.user.name;
      existingHex.captureCount += 1;
      existingHex.lastFlippedAt = new Date();
      existingHex.claimedAt = new Date();
      await existingHex.save();

      // Award +25 XP to capturing party for territory conquest
      await Team.findByIdAndUpdate(team._id, { $inc: { score: 25 } });

      TeamActivity.create({
        teamId: team._id,
        actorId: req.user._id,
        type: 'territory_flipped',
        message: `⚔️ Captured rival territory from ${previousTeamName}! (+25 XP)`,
      }).catch((err) => console.error('[Territory] TeamActivity log failed:', err));

      // Real-time socket broadcast to entire realm
      if (req.app.io) {
        req.app.io.emit('territory:flipped', {
          hex: existingHex,
          previousTeamName,
          newTeamName: team.name,
          capturedByName: req.user.name,
        });
      }

      return res.status(200).json({
        success: true,
        message: `⚔️ Claimed territory hex from ${previousTeamName}! (+25 Guild XP)`,
        hex: existingHex,
        pointsAwarded: 25,
        flipped: true,
      });
    }

    // Case 3: Neutral Hex (First Discovery & Claim)
    const newHex = await TerritoryHex.create({
      hexId,
      teamId: team._id,
      teamName: team.name,
      teamColor,
      capturedBy: req.user._id,
      capturedByName: req.user.name,
      center,
      captureCount: 1,
      claimedAt: new Date(),
      lastFlippedAt: new Date(),
    });

    // Award +15 XP for claiming neutral territory
    await Team.findByIdAndUpdate(team._id, { $inc: { score: 15 } });

    TeamActivity.create({
      teamId: team._id,
      actorId: req.user._id,
      type: 'territory_claimed',
      message: `🚩 Claimed new unexplored territory hex! (+15 XP)`,
    }).catch((err) => console.error('[Territory] TeamActivity log failed:', err));

    if (req.app.io) {
      req.app.io.emit('territory:claimed', {
        hex: newHex,
        teamName: team.name,
        capturedByName: req.user.name,
      });
    }

    return res.status(201).json({
      success: true,
      message: '🚩 Uncharted territory claimed for your guild! (+15 Guild XP)',
      hex: newHex,
      pointsAwarded: 15,
      claimed: true,
    });
  } catch (error) {
    if (error.code === 11000 && serverHexId) {
      // Race condition fallback
      const existing = await TerritoryHex.findOne({ hexId: serverHexId });
      return res.status(200).json({ success: true, hex: existing, raced: true });
    }
    return next(error);
  }
};

const GADGET_COSTS = {
  smoke_veil: 25,
  scanner_pulse: 20,
};

// @desc    Deploy tactical territory gadget (Smoke Veil or Scanner Pulse)
// @route   POST /api/territory/gadget
// @access  Private
const useTerritoryGadget = async (req, res, next) => {
  try {
    const { type, latitude, longitude } = req.body;

    if (!GADGET_COSTS[type]) {
      return res.status(400).json({ message: 'Invalid gadget type.' });
    }

    const cost = GADGET_COSTS[type];
    let lat = null;
    let lng = null;

    if (type === 'smoke_veil') {
      if (latitude == null || longitude == null) {
        return res.status(400).json({ message: 'Valid GPS coordinates required for Smoke Veil.' });
      }
      lat = Number(latitude);
      lng = Number(longitude);
      if (!isValidCoordinate(lat, lng)) {
        return res.status(400).json({ message: 'Valid GPS coordinates required for Smoke Veil.' });
      }
      if (!isWithinRegionBounds(lat, lng)) {
        return res
          .status(400)
          .json({ message: 'GPS coordinates are outside the supported Gujarat / India gameplay region.' });
      }
    }

    const team = await Team.findOne({ members: req.user._id });
    if (!team || team.isBanned || team.status !== 'active') {
      return res.status(400).json({ message: 'Must belong to an active party to use gadgets.' });
    }

    const updatedTeam = await Team.findOneAndUpdate(
      { _id: team._id, score: { $gte: cost } },
      { $inc: { score: -cost } },
      { new: true }
    );

    if (!updatedTeam) {
      return res.status(400).json({
        message: `Insufficient Guild XP. ${type === 'smoke_veil' ? 'Smoke Veil' : 'Scanner Pulse'} requires ${cost} XP.`,
      });
    }

    if (type === 'smoke_veil') {
      const hexId = h3.latLngToCell(lat, lng, 9);
      const smokeUntil = new Date(Date.now() + 5 * 60 * 1000);
      const smokedByTeamId = team._id.toString();

      await TerritoryHex.findOneAndUpdate(
        { hexId },
        { smokeUntil, smokedByTeamId: team._id }
      );

      if (req.app.io) {
        req.app.io.emit('territory:smoke', {
          hexId,
          smokeUntil: smokeUntil.toISOString(),
          smokedByTeamId,
          teamName: team.name,
        });
      }

      return res.status(200).json({
        success: true,
        type,
        hexId,
        smokeUntil: smokeUntil.toISOString(),
        smokedByTeamId,
        remainingScore: updatedTeam.score,
        message: '🌫️ Smoke Veil deployed! Sector shrouded from rivals for 5 minutes.',
      });
    }

    // Scanner Pulse (3 minutes, 300m radius)
    const expiresAt = Date.now() + 3 * 60 * 1000;
    if (req.app.io) {
      req.app.io.to(`squad:${team._id.toString()}`).emit('squad:gadget_activated', {
        type: 'scanner_pulse',
        radiusMeters: 300,
        expiresAt,
        activatedBy: req.user.name,
      });
    }

    return res.status(200).json({
      success: true,
      type,
      radiusMeters: 300,
      expiresAt,
      remainingScore: updatedTeam.score,
      message: '📡 Scanner Pulse active! Waypoint discovery expanded to 300m for 3 minutes.',
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getTerritories,
  claimTerritory,
  useTerritoryGadget,
  getTeamColor,
  GADGET_COSTS,
};
