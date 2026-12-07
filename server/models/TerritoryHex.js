const mongoose = require('mongoose');

const territoryHexSchema = new mongoose.Schema(
  {
    hexId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: true,
      index: true,
    },
    teamName: {
      type: String,
      required: true,
    },
    teamColor: {
      type: String,
      default: '#f59e0b',
    },
    capturedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    capturedByName: {
      type: String,
      default: 'Adventurer',
    },
    center: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    captureCount: {
      type: Number,
      default: 1,
    },
    claimedAt: {
      type: Date,
      default: Date.now,
    },
    lastFlippedAt: {
      type: Date,
      default: Date.now,
    },
    smokeUntil: {
      type: Date,
      default: null,
    },
    smokedByTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('TerritoryHex', territoryHexSchema);
