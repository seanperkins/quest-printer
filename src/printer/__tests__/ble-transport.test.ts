import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlePeriPageTransport } from '../ble-transport';
import {
  PERIPAGE_FLOW_UUID,
  PERIPAGE_NOTIFY_UUID,
  PERIPAGE_SERVICE_UUID,
  PERIPAGE_WRITE_UUID,
} from '../protocol';

function createFakeBleDevice() {
  const listeners = new Map<string, Set<() => void>>();
  let connected = false;
  let handshakeOnSubscribe = true;
  const writes: number[] = [];

  function makeChar(onSubscribe?: () => void) {
    const charListeners = new Set<() => void>();
    const ch = {
      value: undefined as DataView | undefined,
      properties: { writeWithoutResponse: true, write: true },
      addEventListener: (_: string, fn: () => void) => charListeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => charListeners.delete(fn),
      startNotifications: async () => {
        onSubscribe?.();
      },
      writeValueWithoutResponse: async (data: BufferSource) => {
        writes.push(data.byteLength);
      },
      writeValueWithResponse: async (data: BufferSource) => {
        writes.push(data.byteLength);
      },
      emit(bytes: Uint8Array) {
        ch.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (const fn of [...charListeners]) fn();
      },
    };
    return ch;
  }

  let flowChar = makeChar();
  const buildService = () => {
    const notifyChar = makeChar();
    const writeChar = makeChar();
    flowChar = makeChar(() => {
      if (handshakeOnSubscribe) {
        flowChar.emit(Uint8Array.of(0x01, 0x04));
        flowChar.emit(Uint8Array.of(0x02, 0xc8, 0x00)); // 200 bytes
      }
    });
    return {
      getCharacteristic: async (uuid: string) => {
        if (uuid === PERIPAGE_NOTIFY_UUID) return notifyChar;
        if (uuid === PERIPAGE_WRITE_UUID) return writeChar;
        if (uuid === PERIPAGE_FLOW_UUID) return flowChar;
        throw new Error(`Unexpected characteristic ${uuid}`);
      },
    };
  };

  const device = {
    name: 'PeriPage_E04E_BLE',
    gatt: {
      get connected() {
        return connected;
      },
      connect: async () => {
        connected = true;
        return {
          getPrimaryService: async (uuid: string) => {
            expect(uuid).toBe(PERIPAGE_SERVICE_UUID);
            return buildService();
          },
        };
      },
      disconnect: () => {
        if (!connected) return;
        connected = false;
        for (const fn of [...(listeners.get('gattserverdisconnected') ?? [])]) fn();
      },
    },
    addEventListener: (event: string, fn: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeEventListener: (event: string, fn: () => void) => {
      listeners.get(event)?.delete(fn);
    },
  };

  return {
    device,
    writes,
    setHandshakeOnSubscribe(v: boolean) {
      handshakeOnSubscribe = v;
    },
  };
}

describe('BlePeriPageTransport', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('resets CreditPacer state on reconnect so stale credits and chunk sizes do not carry over', async () => {
    vi.useFakeTimers();
    const fake = createFakeBleDevice();
    vi.stubGlobal('navigator', {
      bluetooth: {
        requestDevice: vi.fn(async () => fake.device),
      },
    });

    const transport = new BlePeriPageTransport();
    await transport.connect();
    expect(transport.getMode()).toBe('credit');

    // First session uses the advertised 200-byte chunk size.
    const firstWrite = transport.write(new Uint8Array(150));
    await vi.advanceTimersByTimeAsync(50);
    await firstWrite;
    expect(fake.writes).toEqual([150]);

    // Disconnect, then reconnect to a session that sends no ff03 handshake.
    // Without pacer.reset() in initGattSession(), mode would stay 'credit' and chunks stay 200 bytes.
    fake.device.gatt.disconnect();
    fake.setHandshakeOnSubscribe(false);

    const reconnecting = transport.reconnect();
    await vi.advanceTimersByTimeAsync(1000);
    await reconnecting;

    expect(transport.getMode()).toBe('fallback');
    fake.writes.length = 0;
    const writePromise = transport.write(new Uint8Array(45));
    await vi.advanceTimersByTimeAsync(100);
    await writePromise;
    expect(fake.writes).toEqual([20, 20, 5]);
  });
});
