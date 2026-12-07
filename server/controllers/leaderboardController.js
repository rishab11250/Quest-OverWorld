const Team = require('../models/Team');
const Progress = require('../models/Progress');
const Submission = require('../models/Submission');

// @desc    Get real-time leaderboard rankings
// @route   GET /api/leaderboard
// @access  Private
const getLeaderboard = async (req, res) => {
  try {
    const [userTeam, teams, progressCounts, submissionCounts] = await Promise.all([
      Team.findOne({ members: req.user._id }).select('_id').lean(),
      Team.find({})
        .populate('members', 'name')
        .populate('leader', 'name')
        .sort({ score: -1, updatedAt: 1 })
        .lean(),
      Progress.aggregate([{ $group: { _id: '$teamId', count: { $sum: 1 } } }]),
      Submission.aggregate([
        { $match: { status: 'approved' } },
        { $group: { _id: '$teamId', count: { $sum: 1 } } },
      ]),
    ]);

    const userTeamId = userTeam ? userTeam._id.toString() : null;
    const checkpointsMap = new Map(progressCounts.map((p) => [String(p._id), p.count]));
    const challengesMap = new Map(submissionCounts.map((s) => [String(s._id), s.count]));

    const rankings = teams.map((team, index) => {
      const rank = index + 1;
      const teamIdStr = team._id.toString();
      const level = Math.floor((team.score || 0) / 250) + 1;

      return {
        rank,
        _id: team._id,
        name: team.name,
        code: team.code,
        score: team.score || 0,
        level,
        membersCount: team.members?.length || 0,
        leaderName: team.leader?.name || 'Captain',
        checkpointsCount: checkpointsMap.get(teamIdStr) || 0,
        challengesCount: challengesMap.get(teamIdStr) || 0,
        isCurrentTeam: userTeamId === teamIdStr,
      };
    });

    const myTeam = rankings.find((r) => r.isCurrentTeam) || null;

    return res.status(200).json({
      rankings,
      myTeam,
      totalTeams: rankings.length,
    });
  } catch (error) {
    return res.status(500).json({ message: error.message || 'Server error fetching leaderboard' });
  }
};

module.exports = {
  getLeaderboard,
};
