const crypto = require('crypto');
const QRCode = require('qrcode');
const Quest = require('../../models/Quest');
const Checkpoint = require('../../models/Checkpoint');
const { isValidCoordinate, isWithinRegionBounds } = require('../../utils/geo');

const getAllAdminCheckpoints = async (req, res) => {
  try {
    const query = {};
    if (req.query.questId) query.questId = req.query.questId;
    const checkpoints = await Checkpoint.find(query).sort({ order: 1 });
    return res.status(200).json({ checkpoints });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error fetching checkpoints' });
  }
};

const checkPrerequisitesValidity = async (questId, targetCheckpointId, prerequisites) => {
  if (!prerequisites || !Array.isArray(prerequisites) || prerequisites.length === 0) {
    return { valid: true, cleanPrereqs: [] };
  }

  const prereqDocs = await Checkpoint.find({
    _id: { $in: prerequisites },
  }).select('_id questId prerequisites');

  if (prereqDocs.length !== prerequisites.length) {
    return { valid: false, message: 'One or more prerequisite checkpoints do not exist.' };
  }

  for (const doc of prereqDocs) {
    if (doc.questId.toString() !== questId.toString()) {
      return {
        valid: false,
        message: 'All prerequisite checkpoints must belong to the same quest.',
      };
    }
  }

  if (targetCheckpointId) {
    const questCheckpoints = await Checkpoint.find({ questId })
      .select('_id prerequisites')
      .lean();
    const byId = new Map(
      questCheckpoints.map((cp) => [cp._id.toString(), cp.prerequisites || []])
    );

    const targetStr = targetCheckpointId.toString();
    const visited = new Set();
    const queue = prerequisites.map((p) => p.toString());
    let head = 0;

    while (head < queue.length) {
      const curr = queue[head++];
      if (curr === targetStr) {
        return {
          valid: false,
          message: 'Prerequisite configuration would create a circular dependency.',
        };
      }
      if (visited.has(curr)) continue;
      visited.add(curr);

      const nextPrereqs = byId.get(curr);
      if (Array.isArray(nextPrereqs)) {
        for (const nextP of nextPrereqs) {
          queue.push(nextP.toString());
        }
      }
    }
  }

  return { valid: true, cleanPrereqs: prerequisites };
};

const createCheckpoint = async (req, res) => {
  try {
    let { questId, title, clue, latitude, longitude, radius, points, order, prerequisites, hints } =
      req.body;

    if (!questId || !title || !clue || latitude === undefined || longitude === undefined) {
      return res.status(400).json({
        message: 'Quest ID, title, clue, latitude, and longitude are required.',
      });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!isValidCoordinate(lat, lng)) {
      return res.status(400).json({ message: 'Invalid GPS coordinates provided.' });
    }
    if (!isWithinRegionBounds(lat, lng)) {
      return res.status(400).json({
        message: 'Checkpoint coordinates must be within the Gujarat / India gameplay region.',
      });
    }

    const quest = await Quest.findById(questId);
    if (!quest) return res.status(404).json({ message: 'Target Quest not found.' });

    if (prerequisites === undefined) {
      const highestOrderCheckpoint = await Checkpoint.findOne({ questId }).sort({ order: -1 });
      if (highestOrderCheckpoint) {
        prerequisites = [highestOrderCheckpoint._id];
      } else {
        prerequisites = [];
      }
    }

    const prereqCheck = await checkPrerequisitesValidity(questId, null, prerequisites);
    if (!prereqCheck.valid) {
      return res.status(400).json({ message: prereqCheck.message });
    }

    let finalOrder = order;
    if (!finalOrder) {
      const count = await Checkpoint.countDocuments({ questId });
      finalOrder = count + 1;
    }

    const qrToken = `QR-CP-${finalOrder}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    const checkpoint = await Checkpoint.create({
      questId,
      title,
      clue,
      latitude: lat,
      longitude: lng,
      radius: radius || 50,
      qrCode: qrToken,
      points: points || 100,
      order: finalOrder,
      prerequisites: prereqCheck.cleanPrereqs,
      hints: hints || [],
    });

    await Quest.findByIdAndUpdate(questId, { $push: { checkpoints: checkpoint._id } });

    const qrImage = await QRCode.toDataURL(checkpoint.qrCode, {
      width: 400,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    });

    const populated = await Checkpoint.findById(checkpoint._id).populate(
      'prerequisites',
      'title order'
    );

    return res.status(201).json({
      success: true,
      checkpoint: populated,
      qrImage,
      qrToken: checkpoint.qrCode,
      message: 'Checkpoint station beacon created with secure QR code!',
    });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error creating checkpoint' });
  }
};

const updateCheckpoint = async (req, res) => {
  try {
    const {
      title,
      clue,
      latitude,
      longitude,
      radius,
      points,
      order,
      qrCode,
      regenerateQr,
      prerequisites,
      hints,
    } = req.body;

    const existingCheckpoint = await Checkpoint.findById(req.params.id);
    if (!existingCheckpoint) return res.status(404).json({ message: 'Checkpoint not found' });

    const updateData = {};
    if (title) updateData.title = title;
    if (clue) updateData.clue = clue;
    if (radius !== undefined) updateData.radius = radius;
    if (points !== undefined) updateData.points = points;
    if (order !== undefined) updateData.order = order;
    if (qrCode) updateData.qrCode = qrCode;
    if (hints !== undefined) updateData.hints = hints;

    if (latitude !== undefined || longitude !== undefined) {
      const lat = latitude !== undefined ? Number(latitude) : existingCheckpoint.latitude;
      const lng = longitude !== undefined ? Number(longitude) : existingCheckpoint.longitude;
      if (!isValidCoordinate(lat, lng)) {
        return res.status(400).json({ message: 'Invalid GPS coordinates provided.' });
      }
      if (!isWithinRegionBounds(lat, lng)) {
        return res.status(400).json({
          message: 'Checkpoint coordinates must be within the Gujarat / India gameplay region.',
        });
      }
      if (latitude !== undefined) updateData.latitude = lat;
      if (longitude !== undefined) updateData.longitude = lng;
    }

    if (prerequisites !== undefined) {
      const prereqCheck = await checkPrerequisitesValidity(
        existingCheckpoint.questId,
        existingCheckpoint._id,
        prerequisites
      );
      if (!prereqCheck.valid) {
        return res.status(400).json({ message: prereqCheck.message });
      }
      updateData.prerequisites = prereqCheck.cleanPrereqs;
    }

    if (regenerateQr) {
      const cpOrder = order || existingCheckpoint.order || 1;
      updateData.qrCode = `QR-CP-${cpOrder}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    }

    const checkpoint = await Checkpoint.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
    }).populate('prerequisites', 'title order');

    let qrImage = null;
    if (checkpoint.qrCode) {
      qrImage = await QRCode.toDataURL(checkpoint.qrCode, {
        width: 400,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' },
      });
    }

    return res.status(200).json({
      success: true,
      checkpoint,
      qrImage,
      qrToken: checkpoint.qrCode,
      message: req.body.regenerateQr
        ? 'Checkpoint updated and new QR code generated.'
        : 'Checkpoint updated.',
    });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error updating checkpoint' });
  }
};

const getCheckpointQr = async (req, res) => {
  try {
    const checkpoint = await Checkpoint.findById(req.params.id);
    if (!checkpoint) return res.status(404).json({ message: 'Checkpoint not found' });

    const qrImage = await QRCode.toDataURL(checkpoint.qrCode, {
      width: 400,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    });

    return res.status(200).json({
      success: true,
      checkpoint: {
        _id: checkpoint._id,
        title: checkpoint.title,
        order: checkpoint.order,
        qrCode: checkpoint.qrCode,
      },
      qrImage,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error generating QR code' });
  }
};

const deleteCheckpoint = async (req, res) => {
  try {
    const checkpoint = await Checkpoint.findByIdAndDelete(req.params.id);
    if (!checkpoint) return res.status(404).json({ message: 'Checkpoint not found' });
    await Quest.findByIdAndUpdate(checkpoint.questId, { $pull: { checkpoints: checkpoint._id } });
    return res.status(200).json({ success: true, message: 'Checkpoint deleted.' });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error deleting checkpoint' });
  }
};

module.exports = {
  getAllAdminCheckpoints,
  createCheckpoint,
  updateCheckpoint,
  getCheckpointQr,
  deleteCheckpoint,
};
