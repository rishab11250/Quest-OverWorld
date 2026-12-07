const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Team = require('../models/Team');
const { isValidCoordinate, isWithinRegionBounds } = require('../utils/geo');

// In-memory squad presence tracking
// squadPresence: Map<teamId, Map<userId, { socketId, userId, userName, userAvatar, latitude, longitude, heading, updatedAt }>>
const squadPresence = new Map();

// Stale telemetry timeout: 90 seconds
const STALE_TIMEOUT_MS = 90 * 1000;

function initSocketService(httpServer) {
  const corsOrigin = process.env.CORS_ORIGIN || '*';
  const io = new Server(httpServer, {
    cors: {
      origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((o) => o.trim()),
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingInterval: 10000,
    pingTimeout: 5000,
  });

  // JWT Authentication & Team Membership Authorization Middleware
  io.use(async (socket, next) => {
    try {
      const rawToken =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '');

      if (!rawToken) {
        return next(new Error('Authentication error: Missing JWT token.'));
      }

      if (!process.env.JWT_SECRET) {
        return next(new Error('Server configuration error: JWT_SECRET not set.'));
      }

      const decoded = jwt.verify(rawToken, process.env.JWT_SECRET);
      if (!decoded?.id) {
        return next(new Error('Authentication error: Invalid token payload.'));
      }

      const user = await User.findById(decoded.id).select('name avatar isBanned status');
      if (!user || user.isBanned || user.status === 'banned') {
        return next(new Error('Authentication error: User not found or banned.'));
      }

      // Authoritative DB team membership lookup
      const team = await Team.findOne({ members: user._id }).select('_id name isBanned status');

      // Attach authoritative verified identity to socket
      socket.user = {
        _id: user._id.toString(),
        name: user.name,
        avatar: user.avatar || 'shield-crown',
        teamId: team && !team.isBanned && team.status !== 'banned' ? team._id.toString() : null,
      };

      next();
    } catch (err) {
      return next(new Error(`Authentication error: ${err.message}`));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user._id;
    let teamId = socket.user.teamId;

    // Teammate joins their squad room (ID parameters ignored; derived strictly from authenticated user)
    socket.on('squad:join', async () => {
      // Re-verify team membership if team was joined recently
      if (!teamId) {
        const team = await Team.findOne({ members: userId }).select('_id isBanned status');
        if (team && !team.isBanned && team.status !== 'banned') {
          teamId = team._id.toString();
          socket.user.teamId = teamId;
        }
      }

      if (!teamId) {
        socket.emit('squad:error', { message: 'Must belong to an active, unbanned squad.' });
        return;
      }

      const roomName = `squad:${teamId}`;
      socket.join(roomName);

      if (!squadPresence.has(teamId)) {
        squadPresence.set(teamId, new Map());
      }

      const teamMap = squadPresence.get(teamId);
      teamMap.set(userId, {
        socketId: socket.id,
        userId,
        userName: socket.user.name,
        userAvatar: socket.user.avatar,
        latitude: null,
        longitude: null,
        heading: 0,
        updatedAt: Date.now(),
      });

      // Send initial snapshot of all active squad members to newly joined member
      const activeMembers = Array.from(teamMap.values())
        .filter((m) => m.userId !== userId)
        .map(({ socketId, ...rest }) => rest);

      socket.emit('squad:roster_snapshot', activeMembers);

      // Notify others in squad room
      socket.to(roomName).emit('squad:member_joined', {
        userId,
        userName: socket.user.name,
        userAvatar: socket.user.avatar,
      });
    });

    // Teammate streams GPS location & compass heading
    socket.on('squad:telemetry', (payload = {}) => {
      if (!teamId) return;

      const { latitude, longitude, heading } = payload;
      if (latitude == null || longitude == null) return;
      const lat = Number(latitude);
      const lng = Number(longitude);
      if (!isValidCoordinate(lat, lng)) return;
      if (!isWithinRegionBounds(lat, lng)) {
        socket.emit('squad:error', {
          message: 'Telemetry coordinates are outside the supported Gujarat / India gameplay region.',
        });
        return;
      }

      const roomName = `squad:${teamId}`;
      if (!squadPresence.has(teamId)) {
        squadPresence.set(teamId, new Map());
      }

      const memberData = {
        socketId: socket.id,
        userId,
        userName: socket.user.name,
        userAvatar: socket.user.avatar,
        latitude: lat,
        longitude: lng,
        heading: Number(heading) || 0,
        updatedAt: Date.now(),
      };

      squadPresence.get(teamId).set(userId, memberData);

      // Broadcast telemetry to other squad members in real-time
      const { socketId, ...broadcastPayload } = memberData;
      socket.to(roomName).emit('squad:member_telemetry', broadcastPayload);
    });

    // Teammate drops a tactical ping on the map (Rally, Attack, Defend)
    socket.on('squad:ping', (payload = {}) => {
      if (!teamId) return;

      const { type = 'rally', latitude, longitude } = payload;
      const allowedTypes = ['rally', 'attack', 'defend'];
      const safeType = allowedTypes.includes(type) ? type : 'rally';

      if (latitude == null || longitude == null) return;
      const lat = Number(latitude);
      const lng = Number(longitude);
      if (!isValidCoordinate(lat, lng)) return;
      if (!isWithinRegionBounds(lat, lng)) {
        socket.emit('squad:error', {
          message: 'Ping coordinates are outside the supported Gujarat / India gameplay region.',
        });
        return;
      }

      const now = Date.now();
      const pingData = {
        id: `${userId}-${now}`,
        type: safeType,
        latitude: lat,
        longitude: lng,
        userId,
        userName: socket.user.name,
        createdAt: now,
        expiresAt: now + 2 * 60 * 1000, // 2 minute tactical ping TTL
      };

      io.to(`squad:${teamId}`).emit('squad:ping_received', pingData);
    });

    // Teammate leaves squad room
    socket.on('squad:leave', () => {
      if (!teamId) return;

      const roomName = `squad:${teamId}`;
      socket.leave(roomName);

      if (squadPresence.has(teamId)) {
        const teamMap = squadPresence.get(teamId);
        teamMap.delete(userId);
        if (teamMap.size === 0) {
          squadPresence.delete(teamId);
        }
      }

      socket.to(roomName).emit('squad:member_left', { userId });
      teamId = null;
    });

    // Disconnect cleanup
    socket.on('disconnect', () => {
      if (teamId) {
        const roomName = `squad:${teamId}`;
        if (squadPresence.has(teamId)) {
          const teamMap = squadPresence.get(teamId);
          teamMap.delete(userId);
          if (teamMap.size === 0) {
            squadPresence.delete(teamId);
          }
        }
        socket.to(roomName).emit('squad:member_left', { userId });
      }
    });
  });

  // Background cleanup for inactive/stale heartbeats
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [tId, teamMap] of squadPresence.entries()) {
      for (const [uId, member] of teamMap.entries()) {
        if (now - member.updatedAt > STALE_TIMEOUT_MS) {
          teamMap.delete(uId);
          io.to(`squad:${tId}`).emit('squad:member_left', { userId: uId });
        }
      }
      if (teamMap.size === 0) {
        squadPresence.delete(tId);
      }
    }
  }, 30000);
  cleanupInterval.unref?.();

  const stopCleanup = () => clearInterval(cleanupInterval);
  io.on('close', stopCleanup);
  io.engine?.on?.('close', stopCleanup);
  httpServer?.once?.('close', stopCleanup);

  return io;
}

module.exports = { initSocketService };
