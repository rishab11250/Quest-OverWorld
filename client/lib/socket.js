import { io } from 'socket.io-client';
import { Platform } from 'react-native';
import { getToken } from './secureStore';

const getSocketUrl = () => {
  if (process.env.EXPO_PUBLIC_API_URL) {
    return process.env.EXPO_PUBLIC_API_URL.replace(/\/api\/?$/, '');
  }
  if (Platform.OS === 'android') {
    return 'http://10.0.2.2:5000';
  }
  return 'http://localhost:5000';
};

let socketInstance = null;
let lastTelemetrySent = 0;
const TELEMETRY_THROTTLE_MS = 1500; // Throttle socket GPS transmissions to 1.5s

/**
 * Get or initialize persistent authenticated Socket.io connection
 */
export async function getSocket() {
  const token = await getToken();

  if (!socketInstance) {
    const url = getSocketUrl();
    socketInstance = io(url, {
      auth: { token },
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    });
  } else if (token && socketInstance.auth?.token !== token) {
    socketInstance.auth = { token };
    if (!socketInstance.connected) {
      socketInstance.connect();
    }
  }

  return socketInstance;
}

/**
 * Join team squad room (identity derived from verified JWT on server)
 */
export async function joinSquadRoom() {
  const socket = await getSocket();
  if (!socket.connected) {
    socket.connect();
  }
  socket.emit('squad:join');
}

/**
 * Leave team squad room
 */
export async function leaveSquadRoom() {
  const socket = await getSocket();
  if (socket?.connected) {
    socket.emit('squad:leave');
  }
}

/**
 * Broadcast GPS location & heading to fellow squad mates (throttled)
 */
export async function sendSquadTelemetry({ latitude, longitude, heading = 0 }) {
  if (latitude == null || longitude == null) return;

  const now = Date.now();
  if (now - lastTelemetrySent < TELEMETRY_THROTTLE_MS) return;
  lastTelemetrySent = now;

  const socket = await getSocket();
  if (!socket?.connected) {
    socket.connect();
  }

  socket.emit('squad:telemetry', {
    latitude,
    longitude,
    heading,
  });
}

/**
 * Broadcast tactical map ping (rally | attack | defend) to squad room
 */
export async function sendSquadPing({ type = 'rally', latitude, longitude }) {
  if (latitude == null || longitude == null) return;

  const socket = await getSocket();
  if (!socket?.connected) {
    socket.connect();
  }

  socket.emit('squad:ping', {
    type,
    latitude,
    longitude,
  });
}
