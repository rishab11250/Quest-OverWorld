const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const EventEmitter = require('node:events');

const { verifyCheckpoint } = require('../controllers/checkpointController');
const {
  createCheckpoint,
  updateCheckpoint,
} = require('../controllers/admin/checkpointController');
const { getLeaderboard } = require('../controllers/leaderboardController');
const { initSocketService } = require('../services/socketService');

const Team = require('../models/Team');
const Quest = require('../models/Quest');
const Checkpoint = require('../models/Checkpoint');
const Progress = require('../models/Progress');
const Submission = require('../models/Submission');
const TeamActivity = require('../models/TeamActivity');
const TeamAchievement = require('../models/TeamAchievement');

const createMockRes = () => ({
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
});

describe('R3 Acceptance: Checkpoint Verification Regional Bounds & Bypass', () => {
  const setupVerifyMocks = (t, { checkpointLat, checkpointLng }) => {
    const teamStub = {
      _id: '660000000000000000000101',
      name: 'Sabarmati Scouts',
      questId: '660000000000000000000201',
      score: 100,
      isBanned: false,
      status: 'active',
    };
    const checkpointStub = {
      _id: '660000000000000000000301',
      questId: teamStub.questId,
      title: 'Sabarmati Ashram Gate',
      order: 2,
      clue: 'Find the spinning wheel plaque',
      points: 100,
      radius: 50,
      latitude: checkpointLat,
      longitude: checkpointLng,
      qrCode: 'QR-GUJ-01',
      prerequisites: [],
    };

    t.mock.method(Team, 'findOne', async () => teamStub);
    t.mock.method(Checkpoint, 'findOne', async () => checkpointStub);
    t.mock.method(Progress, 'findOne', async () => null);
    t.mock.method(Progress, 'create', async (doc) => ({ _id: 'prog-1', ...doc }));
    t.mock.method(Team, 'findByIdAndUpdate', async () => ({
      ...teamStub,
      score: 200,
    }));
    t.mock.method(TeamActivity, 'create', async () => ({}));
    t.mock.method(TeamAchievement, 'find', () => ({
      select: async () => [
        { achievementId: 'first_blood' },
        { achievementId: 'clean_solve' },
        { achievementId: 'night_owl' },
        { achievementId: 'full_house' },
      ],
    }));
    t.mock.method(Checkpoint, 'find', () => ({
      sort: async () => [checkpointStub],
    }));
    t.mock.method(Progress, 'distinct', async () => [checkpointStub._id]);
  };

  test('accepts Gujarat coordinates (Ahmedabad & Surat) within checkpoint radius', async (t) => {
    const prevBypass = process.env.BYPASS_GEOFENCE;
    delete process.env.BYPASS_GEOFENCE;

    try {
      const gujaratSites = [
        { name: 'Ahmedabad', lat: 23.0225, lng: 72.5714 },
        { name: 'Surat', lat: 21.1796, lng: 72.8662 },
      ];

      for (const site of gujaratSites) {
        setupVerifyMocks(t, { checkpointLat: site.lat, checkpointLng: site.lng });

        const res = createMockRes();
        await verifyCheckpoint(
          {
            body: { qrCode: 'QR-GUJ-01', latitude: site.lat, longitude: site.lng },
            user: { _id: '660000000000000000000401', name: 'Kiran' },
          },
          res
        );

        assert.equal(res.statusCode, 200, `Expected 200 for ${site.name}`);
        assert.equal(res.body.success, true);
        assert.equal(res.body.pointsAwarded, 100);
        assert.equal(res.body.isQuestCompleted, true);
      }
    } finally {
      if (prevBypass === undefined) delete process.env.BYPASS_GEOFENCE;
      else process.env.BYPASS_GEOFENCE = prevBypass;
    }
  });

  test('rejects out-of-region coordinates (London & 0,0) with HTTP 400 even when BYPASS_GEOFENCE=true', async (t) => {
    const prevBypass = process.env.BYPASS_GEOFENCE;
    const outOfRegionPoints = [
      { label: 'London', latitude: 51.5074, longitude: -0.1278 },
      { label: 'Null Island', latitude: 0, longitude: 0 },
    ];

    try {
      for (const bypassValue of [undefined, 'true']) {
        if (bypassValue === undefined) delete process.env.BYPASS_GEOFENCE;
        else process.env.BYPASS_GEOFENCE = bypassValue;

        for (const pt of outOfRegionPoints) {
          setupVerifyMocks(t, { checkpointLat: 23.0225, checkpointLng: 72.5714 });

          const res = createMockRes();
          await verifyCheckpoint(
            {
              body: {
                qrCode: 'QR-GUJ-01',
                latitude: pt.latitude,
                longitude: pt.longitude,
              },
              user: { _id: '660000000000000000000401', name: 'Kiran' },
            },
            res
          );

          assert.equal(
            res.statusCode,
            400,
            `Expected 400 for ${pt.label} with BYPASS_GEOFENCE=${bypassValue}`
          );
          assert.match(res.body.message, /Gujarat \/ India/i);
        }
      }

      // Preserve no-GPS bypass behavior when BYPASS_GEOFENCE=true and coords omitted
      process.env.BYPASS_GEOFENCE = 'true';
      setupVerifyMocks(t, { checkpointLat: 23.0225, checkpointLng: 72.5714 });
      const resNoCoords = createMockRes();
      await verifyCheckpoint(
        {
          body: { qrCode: 'QR-GUJ-01' },
          user: { _id: '660000000000000000000401', name: 'Kiran' },
        },
        resNoCoords
      );
      assert.equal(resNoCoords.statusCode, 200);
      assert.equal(resNoCoords.body.success, true);
    } finally {
      if (prevBypass === undefined) delete process.env.BYPASS_GEOFENCE;
      else process.env.BYPASS_GEOFENCE = prevBypass;
    }
  });
});

describe('R3 Acceptance: Admin Checkpoint Regional Bounds (No Campus-Only Lock)', () => {
  test('createCheckpoint accepts Gujarat/India coordinates and returns HTTP 201', async (t) => {
    const questId = '660000000000000000000501';
    const validLocations = [
      { title: 'Ahmedabad Hub', latitude: 23.0225, longitude: 72.5714 },
      { title: 'Surat Riverfront', latitude: 21.1796, longitude: 72.8662 },
      { title: 'Bengaluru Outpost', latitude: 12.9716, longitude: 77.5946 },
    ];

    for (const loc of validLocations) {
      t.mock.method(Quest, 'findById', async () => ({ _id: questId, name: 'Gujarat Quest' }));
      t.mock.method(Checkpoint, 'findOne', () => ({ sort: async () => null }));
      t.mock.method(Checkpoint, 'countDocuments', async () => 0);
      t.mock.method(Checkpoint, 'create', async (doc) => ({
        _id: '660000000000000000000601',
        ...doc,
      }));
      t.mock.method(Quest, 'findByIdAndUpdate', async () => ({ _id: questId }));
      t.mock.method(Checkpoint, 'findById', () => ({
        populate: async () => ({
          _id: '660000000000000000000601',
          questId,
          title: loc.title,
          latitude: loc.latitude,
          longitude: loc.longitude,
          order: 1,
          prerequisites: [],
        }),
      }));

      const res = createMockRes();
      await createCheckpoint(
        {
          body: {
            questId,
            title: loc.title,
            clue: 'Locate the stone marker',
            latitude: loc.latitude,
            longitude: loc.longitude,
          },
        },
        res
      );

      assert.equal(res.statusCode, 201, `Expected 201 for ${loc.title}`);
      assert.equal(res.body.success, true);
      assert.equal(res.body.checkpoint.latitude, loc.latitude);
      assert.equal(res.body.checkpoint.longitude, loc.longitude);
      assert.ok(res.body.qrToken.startsWith('QR-CP-1-'));
    }
  });

  test('createCheckpoint rejects out-of-region coordinates with HTTP 400 before DB writes', async (t) => {
    const questSpy = t.mock.method(Quest, 'findById', async () => ({ _id: 'q1' }));
    const createSpy = t.mock.method(Checkpoint, 'create', async () => ({}));

    const invalidCoords = [
      [51.5074, -0.1278], // London
      [0, 0], // Null Island
      [40.7128, -74.006], // New York
    ];

    for (const [latitude, longitude] of invalidCoords) {
      const res = createMockRes();
      await createCheckpoint(
        {
          body: {
            questId: '660000000000000000000501',
            title: 'Out of Region',
            clue: 'Should fail',
            latitude,
            longitude,
          },
        },
        res
      );

      assert.equal(res.statusCode, 400);
      assert.match(res.body.message, /Gujarat \/ India/i);
    }

    assert.equal(questSpy.mock.calls.length, 0);
    assert.equal(createSpy.mock.calls.length, 0);
  });

  test('updateCheckpoint accepts Gujarat coordinates and rejects out-of-region coordinates with HTTP 400', async (t) => {
    const existingCp = {
      _id: '660000000000000000000602',
      questId: '660000000000000000000501',
      title: 'Old Gate',
      order: 1,
      latitude: 23.0225,
      longitude: 72.5714,
      qrCode: 'QR-CP-1-ABCD1234',
    };

    t.mock.method(Checkpoint, 'findById', async () => existingCp);
    const updateSpy = t.mock.method(Checkpoint, 'findByIdAndUpdate', () => ({
      populate: async () => ({
        ...existingCp,
        latitude: 21.1796,
        longitude: 72.8662,
      }),
    }));

    // Reject London
    const resBadLondon = createMockRes();
    await updateCheckpoint(
      {
        params: { id: existingCp._id },
        body: { latitude: 51.5074, longitude: -0.1278 },
      },
      resBadLondon
    );
    assert.equal(resBadLondon.statusCode, 400);
    assert.match(resBadLondon.body.message, /Gujarat \/ India/i);

    // Reject (0, 0)
    const resBadZero = createMockRes();
    await updateCheckpoint(
      {
        params: { id: existingCp._id },
        body: { latitude: 0, longitude: 0 },
      },
      resBadZero
    );
    assert.equal(resBadZero.statusCode, 400);
    assert.equal(updateSpy.mock.calls.length, 0);

    // Accept Surat coordinates
    const resOk = createMockRes();
    await updateCheckpoint(
      {
        params: { id: existingCp._id },
        body: { latitude: 21.1796, longitude: 72.8662 },
      },
      resOk
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.success, true);
    assert.equal(resOk.body.checkpoint.latitude, 21.1796);
    assert.equal(resOk.body.checkpoint.longitude, 72.8662);
    assert.equal(updateSpy.mock.calls.length, 1);
  });
});

describe('M4 Acceptance: Leaderboard Aggregation Optimization', () => {
  test('maps aggregated Progress & approved Submission counts onto teams without N+1 countDocuments calls', async (t) => {
    const teamAId = '660000000000000000000701';
    const teamBId = '660000000000000000000702';
    const teamCId = '660000000000000000000703';

    const teamsStub = [
      {
        _id: teamAId,
        name: 'Ahmedabad Vanguard',
        code: 'AHM001',
        score: 520,
        members: [{ _id: 'u1', name: 'Aarav' }, { _id: 'u2', name: 'Diya' }],
        leader: { _id: 'u1', name: 'Aarav' },
      },
      {
        _id: teamBId,
        name: 'Surat Strikers',
        code: 'SRT002',
        score: 260,
        members: [{ _id: 'u3', name: 'Rohan' }],
        leader: { _id: 'u3', name: 'Rohan' },
      },
      {
        _id: teamCId,
        name: 'Vadodara Wardens',
        code: 'BRC003',
        score: 0,
        members: [],
        leader: null,
      },
    ];

    t.mock.method(Team, 'findOne', () => ({
      select: () => ({
        lean: async () => ({ _id: teamBId }),
      }),
    }));

    t.mock.method(Team, 'find', () => ({
      populate: () => ({
        populate: () => ({
          sort: () => ({
            lean: async () => teamsStub,
          }),
        }),
      }),
    }));

    const progressAggSpy = t.mock.method(Progress, 'aggregate', async () => [
      { _id: teamAId, count: 4 },
      { _id: teamBId, count: 2 },
    ]);

    const submissionAggSpy = t.mock.method(Submission, 'aggregate', async () => [
      { _id: teamAId, count: 3 },
    ]);

    const progressCountSpy = t.mock.method(Progress, 'countDocuments', async () => {
      throw new Error('Unexpected N+1 Progress.countDocuments call');
    });
    const submissionCountSpy = t.mock.method(Submission, 'countDocuments', async () => {
      throw new Error('Unexpected N+1 Submission.countDocuments call');
    });

    const res = createMockRes();
    await getLeaderboard({ user: { _id: 'u3' } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(progressAggSpy.mock.calls.length, 1);
    assert.equal(submissionAggSpy.mock.calls.length, 1);
    assert.deepEqual(submissionAggSpy.mock.calls[0].arguments[0][0], {
      $match: { status: 'approved' },
    });
    assert.equal(progressCountSpy.mock.calls.length, 0);
    assert.equal(submissionCountSpy.mock.calls.length, 0);

    // Preserved response shape
    assert.equal(res.body.totalTeams, 3);
    assert.ok(Array.isArray(res.body.rankings));
    assert.equal(res.body.rankings.length, 3);

    assert.deepEqual(res.body.rankings[0], {
      rank: 1,
      _id: teamAId,
      name: 'Ahmedabad Vanguard',
      code: 'AHM001',
      score: 520,
      level: 3,
      membersCount: 2,
      leaderName: 'Aarav',
      checkpointsCount: 4,
      challengesCount: 3,
      isCurrentTeam: false,
    });

    assert.deepEqual(res.body.rankings[1], {
      rank: 2,
      _id: teamBId,
      name: 'Surat Strikers',
      code: 'SRT002',
      score: 260,
      level: 2,
      membersCount: 1,
      leaderName: 'Rohan',
      checkpointsCount: 2,
      challengesCount: 0,
      isCurrentTeam: true,
    });

    assert.equal(res.body.rankings[2].checkpointsCount, 0);
    assert.equal(res.body.rankings[2].challengesCount, 0);
    assert.equal(res.body.rankings[2].leaderName, 'Captain');
    assert.deepEqual(res.body.myTeam, res.body.rankings[1]);
  });
});

describe('R3 Acceptance: SocketService Regional Bounds (squad:telemetry & squad:ping)', () => {
  test('allows Gujarat coords and emits squad:error without broadcasting for out-of-region coords', async (t) => {
    const httpServer = http.createServer();
    const io = initSocketService(httpServer);

    try {
      const [onConnection] = io.listeners('connection');
      assert.equal(typeof onConnection, 'function');

      const socketEmits = [];
      const roomEmits = [];
      const ioRoomEmits = [];

      t.mock.method(io, 'to', (room) => ({
        emit(event, payload) {
          ioRoomEmits.push({ room, event, payload });
        },
      }));

      const socket = new EventEmitter();
      socket.id = 'sock-guj-1';
      socket.user = {
        _id: 'user-guj-1',
        name: 'Meera',
        avatar: 'shield-crown',
        teamId: 'team-guj-1',
      };
      socket.join = () => {};
      socket.leave = () => {};
      socket.emit = (event, payload) => {
        socketEmits.push({ event, payload });
      };
      socket.to = (room) => ({
        emit(event, payload) {
          roomEmits.push({ room, event, payload });
        },
      });

      onConnection(socket);

      // 1. Valid Gujarat telemetry (Ahmedabad)
      EventEmitter.prototype.emit.call(socket, 'squad:telemetry', {
        latitude: 23.0225,
        longitude: 72.5714,
        heading: 90,
      });
      assert.equal(socketEmits.length, 0);
      assert.equal(roomEmits.length, 1);
      assert.equal(roomEmits[0].room, 'squad:team-guj-1');
      assert.equal(roomEmits[0].event, 'squad:member_telemetry');
      assert.equal(roomEmits[0].payload.latitude, 23.0225);
      assert.equal(roomEmits[0].payload.longitude, 72.5714);

      // 2. Out-of-region telemetry (London & 0,0) -> emits squad:error, no broadcast
      EventEmitter.prototype.emit.call(socket, 'squad:telemetry', {
        latitude: 51.5074,
        longitude: -0.1278,
        heading: 0,
      });
      EventEmitter.prototype.emit.call(socket, 'squad:telemetry', {
        latitude: 0,
        longitude: 0,
        heading: 0,
      });
      assert.equal(roomEmits.length, 1);
      assert.equal(socketEmits.length, 2);
      assert.equal(socketEmits[0].event, 'squad:error');
      assert.match(socketEmits[0].payload.message, /Gujarat \/ India/i);
      assert.equal(socketEmits[1].event, 'squad:error');

      // 3. Valid Gujarat squad ping (Surat)
      EventEmitter.prototype.emit.call(socket, 'squad:ping', {
        type: 'attack',
        latitude: 21.1796,
        longitude: 72.8662,
      });
      assert.equal(ioRoomEmits.length, 1);
      assert.equal(ioRoomEmits[0].room, 'squad:team-guj-1');
      assert.equal(ioRoomEmits[0].event, 'squad:ping_received');
      assert.equal(ioRoomEmits[0].payload.type, 'attack');
      assert.equal(ioRoomEmits[0].payload.latitude, 21.1796);
      assert.equal(ioRoomEmits[0].payload.longitude, 72.8662);
      assert.ok(ioRoomEmits[0].payload.expiresAt > ioRoomEmits[0].payload.createdAt);

      // 4. Out-of-region squad ping (London & 0,0) -> emits squad:error, no ping_received
      EventEmitter.prototype.emit.call(socket, 'squad:ping', {
        type: 'rally',
        latitude: 51.5074,
        longitude: -0.1278,
      });
      EventEmitter.prototype.emit.call(socket, 'squad:ping', {
        type: 'defend',
        latitude: 0,
        longitude: 0,
      });
      assert.equal(ioRoomEmits.length, 1);
      assert.equal(socketEmits.length, 4);
      assert.equal(socketEmits[2].event, 'squad:error');
      assert.match(socketEmits[2].payload.message, /Gujarat \/ India/i);
      assert.equal(socketEmits[3].event, 'squad:error');

      // Trigger disconnect cleanup so squadPresence map stays clean
      EventEmitter.prototype.emit.call(socket, 'disconnect');
    } finally {
      await io.close();
      httpServer.close();
    }
  });
});
