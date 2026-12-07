import { Platform } from 'react-native';

let mmkvInstance = null;
const memoryFallback = new Map();

try {
  if (Platform.OS !== 'web') {
    const { MMKV } = require('react-native-mmkv');
    mmkvInstance = new MMKV({ id: 'quest-overworld-storage' });
  }
} catch {
  mmkvInstance = null;
}

export const kvStorage = {
  getItem: (key) => {
    try {
      if (mmkvInstance) {
        return mmkvInstance.getString(key) ?? null;
      }
      if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
        return localStorage.getItem(key);
      }
      return memoryFallback.get(key) ?? null;
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      const strVal = typeof value === 'string' ? value : JSON.stringify(value);
      if (mmkvInstance) {
        mmkvInstance.set(key, strVal);
        return;
      }
      if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
        localStorage.setItem(key, strVal);
        return;
      }
      memoryFallback.set(key, strVal);
    } catch (err) {
      console.error('[KVStorage] setItem error:', err);
    }
  },
  removeItem: (key) => {
    try {
      if (mmkvInstance) {
        mmkvInstance.delete(key);
        return;
      }
      if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
        localStorage.removeItem(key);
        return;
      }
      memoryFallback.delete(key);
    } catch (err) {
      console.error('[KVStorage] removeItem error:', err);
    }
  },
};

export function getJsonItem(key, fallback = null) {
  const raw = kvStorage.getItem(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function setJsonItem(key, value) {
  kvStorage.setItem(key, JSON.stringify(value));
}
