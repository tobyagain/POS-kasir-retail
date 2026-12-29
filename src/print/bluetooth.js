// bluetooth.js — kirim byte ESC/POS ke printer Bluetooth
// Web Bluetooth API — hanya jalan di HTTPS atau localhost

let device = null;
let characteristic = null;
let boundDisconnectDevice = null;

// UUID standar untuk printer thermal (bisa beda per vendor)
const SERVICE_UUID = '000018f0-0000-1000-8000-00805f9b34fb'; // printer service
const CHAR_UUID = '00002af1-0000-1000-8000-00805f9b34fb';    // print data

// Default chunk aman untuk ATT MTU Bluetooth LE (20 byte) agar tidak gagal GATT / terpotong
export const DEFAULT_BLE_CHUNK_SIZE = 20;
const DEFAULT_BLE_CHUNK_DELAY_MS = 20;

function handleDisconnected() {
  characteristic = null;
}

function detachDisconnectListener() {
  if (boundDisconnectDevice && typeof boundDisconnectDevice.removeEventListener === 'function') {
    boundDisconnectDevice.removeEventListener('gattserverdisconnected', handleDisconnected);
  }
  boundDisconnectDevice = null;
}

async function ensureConnected() {
  if (characteristic && device?.gatt?.connected) {
    return characteristic;
  }
  if (!device || !device.gatt) {
    throw new Error('Printer belum dipair. Panggil pairPrinter() dulu.');
  }
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(SERVICE_UUID);
  characteristic = await service.getCharacteristic(CHAR_UUID);
  return characteristic;
}

/**
 * Pair printer Bluetooth.
 * Browser akan tampilkan dialog pilih device.
 */
export async function pairPrinter() {
  if (!isBluetoothSupported()) {
    return { success: false, error: 'Browser tidak mendukung Web Bluetooth. Gunakan Chrome/Edge.' };
  }

  try {
    // Request device baru
    const nextDevice = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }],
      optionalServices: [SERVICE_UUID]
    });

    // Lepas listener dari printer lama jika berganti device
    if (boundDisconnectDevice && boundDisconnectDevice !== nextDevice) {
      detachDisconnectListener();
    }
    if (device && device !== nextDevice && device.gatt?.connected) {
      try { device.gatt.disconnect(); } catch (_) {}
    }

    device = nextDevice;
    characteristic = null;

    if (device && typeof device.addEventListener === 'function' && boundDisconnectDevice !== device) {
      device.addEventListener('gattserverdisconnected', handleDisconnected);
      boundDisconnectDevice = device;
    }

    // Connect
    await ensureConnected();

    return { success: true, name: device.name };
  } catch (err) {
    characteristic = null;
    return { success: false, error: err.message };
  }
}

/**
 * Kirim byte array ke printer.
 * Data di-chunk 20 byte secara default (aman untuk ATT MTU Bluetooth LE) dengan auto-reconnect bila putus.
 */
export async function printBytes(data, { chunkSize = DEFAULT_BLE_CHUNK_SIZE, delayMs = DEFAULT_BLE_CHUNK_DELAY_MS } = {}) {
  const char = await ensureConnected();
  const safeChunkSize = Math.max(1, Math.min(512, Math.floor(Number(chunkSize) || DEFAULT_BLE_CHUNK_SIZE)));
  const safeDelay = Math.max(0, Math.floor(Number(delayMs) || 0));

  for (let i = 0; i < data.length; i += safeChunkSize) {
    const chunk = data.slice(i, i + safeChunkSize);
    await char.writeValue(chunk);
    // Delay kecil agar buffer printer BLE tidak overflow
    if (safeDelay > 0 && i + safeChunkSize < data.length) {
      await new Promise(resolve => setTimeout(resolve, safeDelay));
    }
  }
}

/**
 * Disconnect printer.
 */
export function disconnect() {
  detachDisconnectListener();
  if (device && device.gatt?.connected) {
    device.gatt.disconnect();
  }
  device = null;
  characteristic = null;
}

/**
 * Cek apakah browser support Web Bluetooth.
 */
export function isBluetoothSupported() {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}
