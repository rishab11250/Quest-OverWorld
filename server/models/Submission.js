const mongoose = require('mongoose');

const submissionSchema = new mongoose.Schema(
  {
    challengeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Challenge',
      required: [true, 'Challenge reference is required'],
      index: true,
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Team',
      required: [true, 'Team reference is required'],
      index: true,
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User submitting challenge is required'],
    },
    photoUrl: {
      type: String,
      trim: true,
    },
    textResponse: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true,
    },
    pointsAwarded: {
      type: Number,
      default: 0,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    reviewedAt: {
      type: Date,
    },
    feedback: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for team challenge lookups and review queues
submissionSchema.index({ challengeId: 1, teamId: 1 });
submissionSchema.index({ status: 1, createdAt: 1 });
submissionSchema.index({ teamId: 1, status: 1 });

module.exports = mongoose.model('Submission', submissionSchema);
