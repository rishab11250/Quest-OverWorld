const express = require('express');
const router = express.Router();
const { getTerritories, claimTerritory } = require('../controllers/territoryController');
const { protect } = require('../middleware/auth');

router.get('/', getTerritories);
router.post('/claim', protect, claimTerritory);

module.exports = router;
