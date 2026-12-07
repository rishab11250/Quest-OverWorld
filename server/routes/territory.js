const express = require('express');
const router = express.Router();
const {
  getTerritories,
  claimTerritory,
  useTerritoryGadget,
} = require('../controllers/territoryController');
const { protect } = require('../middleware/auth');

router.get('/', getTerritories);
router.post('/claim', protect, claimTerritory);
router.post('/gadget', protect, useTerritoryGadget);

module.exports = router;
