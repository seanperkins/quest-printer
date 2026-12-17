import { BlePeriPageTransport } from '../ble-transport';
import { MockPeriPageTransport } from '../mock-transport';
import { PeriPageClient } from '../peripage-client';
import {
  CMD_FINALIZE_JOB,
  CMD_INIT_JOB,
  CMD_QUERY_BATTERY,
  CMD_QUERY_FIRMWARE,
  CMD_QUERY_NAME,
  CMD_QUERY_SERIAL,
  PERIPAGE_FLOW_UUID,
  PERIPAGE_NOTIFY_UUID,
  PERIPAGE_SERVICE_UUID,
  PERIPAGE_WRITE_UUID,
  encodeConcentration,
  encodeFeed,
} from '../protocol';
import { PrinterDisconnectedError, PrinterTimeoutError } from '../transport';

const ascii = (text: string) => new TextEncoder().encode(text);
const slip = (height: number) => ({ width: 384, height, data: new Uint8ClampedArray(384 * height * 4).fill(255) });
const options = { darkness: 'normal', feedDots: 96 } as const;

async function mockClient() {
  const transport = new MockPeriPageTransport();
  const client = new PeriPageClient(transport);
  await client.connect();
  return { transport, client };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PeriPageClient', () => {
  const batteryQueries = (transport: MockPeriPageTransport) => transport.written.filter((w) => w[2] === 0x50);

  it('reads device info from the simulator', async () => {
    const { client } = await mockClient();
    await client.queryInfo();
    expect(client.getState()).toMatchObject({
      connected: true,
      busy: false,
      mode: 'mock',
      name: 'PeriPage_E04E_SIM',
      firmware: 'V1.44_203dpi',
      serial: 'SIM-A6',
      battery: 88,
    });
  });

  it('sends a graphic job as concentration, init, bands, feed, finalize', async () => {
    const { client, transport } = await mockClient();
    const drain = vi.spyOn(transport, 'waitForDrain');
    await client.printGraphicSlip(slip(100), { darkness: 'dark', feedDots: 300 });
    const [concentration, init, ...rest] = transport.written;
    expect(concentration).toEqual(encodeConcentration('dark'));
    expect(init).toEqual(CMD_INIT_JOB);
    expect(rest.slice(0, 3).map((band) => [band[6], band.length])).toEqual([
      [48, 2312],
      [48, 2312],
      [4, 200],
    ]);
    expect(rest.slice(3)).toEqual([...encodeFeed(300), CMD_FINALIZE_JOB]);
    expect(drain).toHaveBeenCalledWith(10_000);
  });

  it('sends a plain text job', async () => {
    const { client, transport } = await mockClient();
    await client.printTextSlip(7, 'Do a yoga pose', options);
    expect(transport.written[0]).toEqual(encodeConcentration('normal'));
    expect(transport.written[1]).toEqual(CMD_INIT_JOB);
    expect(new TextDecoder().decode(transport.written[2])).toContain('DIRECTIVE #007');
    expect(transport.written.at(-1)).toEqual(CMD_FINALIZE_JOB);
  });

  it('serializes concurrent queries and prints', async () => {
    const { client, transport } = await mockClient();
    const both = Promise.all([client.queryInfo(), client.printGraphicSlip(slip(1), options)]);
    expect(client.getState().busy).toBe(true);
    await both;
    expect(transport.written.slice(0, 5)).toEqual([
      CMD_QUERY_NAME,
      CMD_QUERY_FIRMWARE,
      CMD_QUERY_SERIAL,
      CMD_QUERY_BATTERY,
      encodeConcentration('normal'),
    ]);
    expect(client.getState().busy).toBe(false);
  });

  it('runs a battery keepalive every 60s and skips it while busy', async () => {
    const { client, transport } = await mockClient();
    client.startKeepalive();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(batteryQueries(transport)).toHaveLength(1);
    expect(client.getState().battery).toBe(88);

    let release!: () => void;
    vi.spyOn(transport, 'waitForDrain').mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
    const job = client.printGraphicSlip(slip(1), options);
    await vi.advanceTimersByTimeAsync(60_000);
    release();
    await job;
    await vi.advanceTimersByTimeAsync(0);
    expect(batteryQueries(transport)).toHaveLength(1);

    client.stopKeepalive();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(batteryQueries(transport)).toHaveLength(1);
  });

  it('drains a late reply in a 500ms quiet window before the next query', async () => {
    const { client, transport } = await mockClient();
    transport.autoReply = false;
    const info = client.queryInfo();

    await vi.advanceTimersByTimeAsync(2000);
    transport.emitReply(ascii('LATE_NAME'));
    await vi.advanceTimersByTimeAsync(499);
    expect(transport.written).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(transport.written).toHaveLength(2);

    transport.emitReply(ascii('V1.44_203dpi'));
    await vi.advanceTimersByTimeAsync(0);
    transport.emitReply(ascii('SERIAL1'));
    await vi.advanceTimersByTimeAsync(0);
    transport.emitReply(Uint8Array.of(0, 50, 0));
    transport.emitReply(Uint8Array.of(0, 50));
    await info;
    expect(client.getState()).toMatchObject({ name: null, firmware: 'V1.44_203dpi', serial: 'SERIAL1', battery: 50 });
  });

  it.each(['write', 'drain'] as const)('disconnects when a %s times out mid-job, then recovers', async (stage) => {
    const { client, transport } = await mockClient();
    const disconnect = vi.spyOn(transport, 'disconnect');
    transport.failNext(stage, new PrinterTimeoutError('stalled'));
    await expect(client.printGraphicSlip(slip(1), options)).rejects.toThrow(PrinterTimeoutError);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(client.getState()).toMatchObject({ connected: false, busy: false });

    await client.reconnect();
    await client.printGraphicSlip(slip(1), options);
    expect(client.getState().connected).toBe(true);
  });

  it('disconnects when a write is rejected mid-job, leaving no half-sent raster behind', async () => {
    const { client, transport } = await mockClient();
    transport.failNext('write', new Error('GATT operation failed'));
    await expect(client.printGraphicSlip(slip(1), options)).rejects.toThrow('GATT operation failed');
    expect(transport.isConnected()).toBe(false);
  });

  it('rejects a print while disconnected', async () => {
    const { client } = await mockClient();
    await client.disconnect();
    await expect(client.printTextSlip(1, 'x', options)).rejects.toThrow(PrinterDisconnectedError);
  });

  it('rejects an outstanding query as soon as the link drops', async () => {
    const { client, transport } = await mockClient();
    transport.autoReply = false;
    const info = expect(client.queryInfo()).rejects.toThrow(PrinterDisconnectedError);
    await vi.advanceTimersByTimeAsync(0);
    await client.disconnect();
    await info;
  });

  it('notifies subscribers and keeps the last 50 log entries', async () => {
    const { client, transport } = await mockClient();
    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);
    for (let i = 0; i < 60; i += 1) transport.emitLog(`line ${i}`);
    expect(client.getState().logs).toHaveLength(50);
    expect(client.getState().logs.at(-1)?.message).toBe('line 59');
    expect(listener).toHaveBeenLastCalledWith(client.getState());
    unsubscribe();
    listener.mockClear();
    transport.emitLog('after');
    expect(listener).not.toHaveBeenCalled();
  });
});

class FakeCharacteristic {
  value?: DataView;
  properties = { writeWithoutResponse: true };
  listeners = new Set<() => void>();
  onStart: () => void = () => {};
  onWrite: () => void = () => {};
  writes: { length: number; response: boolean }[] = [];

  constructor(
    private name: string,
    private calls: string[],
  ) {}

  addEventListener(_type: string, listener: () => void) {
    this.calls.push(`${this.name}:listen`);
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: () => void) {
    this.listeners.delete(listener);
  }
  async startNotifications() {
    this.calls.push(`${this.name}:start`);
    this.onStart();
  }
  async writeValueWithoutResponse(data: Uint8Array) {
    this.record(data, false);
  }
  async writeValueWithResponse(data: Uint8Array) {
    this.record(data, true);
  }
  emit(...bytes: number[]) {
    this.value = new DataView(Uint8Array.from(bytes).buffer);
    for (const listener of this.listeners) listener();
  }
  private record(data: Uint8Array, response: boolean) {
    this.writes.push({ length: data.length, response });
    this.onWrite();
  }
}

function fakeBluetooth() {
  const calls: string[] = [];
  const sessions: { ff01: FakeCharacteristic; ff02: FakeCharacteristic; ff03: FakeCharacteristic }[] = [];
  const disconnected = new Set<() => void>();
  const gatt = {
    connected: false,
    connect: vi.fn(async () => {
      gatt.connected = true;
      const ff01 = new FakeCharacteristic('ff01', calls);
      const ff02 = new FakeCharacteristic('ff02', calls);
      const ff03 = new FakeCharacteristic('ff03', calls);
      ff03.onStart = () => {
        ff03.emit(0x01, 0x04);
        ff03.emit(0x02, 0x64, 0x00);
      };
      ff02.onWrite = () => queueMicrotask(() => ff03.emit(0x01, 0x01));
      const characteristics: Record<string, FakeCharacteristic> = {
        [PERIPAGE_NOTIFY_UUID]: ff01,
        [PERIPAGE_WRITE_UUID]: ff02,
        [PERIPAGE_FLOW_UUID]: ff03,
      };
      sessions.push({ ff01, ff02, ff03 });
      return {
        getPrimaryService: async (uuid: string) => {
          expect(uuid).toBe(PERIPAGE_SERVICE_UUID);
          return { getCharacteristic: async (id: string) => characteristics[id] };
        },
      };
    }),
    disconnect: vi.fn(() => {
      gatt.connected = false;
    }),
  };
  const device = {
    gatt,
    addEventListener: (_type: string, listener: () => void) => {
      disconnected.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      disconnected.delete(listener);
    },
  };
  const bluetooth = { requestDevice: vi.fn(async () => device) };
  const drop = () => {
    gatt.connected = false;
    for (const listener of disconnected) listener();
  };
  return { bluetooth, gatt, calls, sessions, disconnected, drop };
}

describe('BlePeriPageTransport', () => {
  it('listens before subscribing, ff01 first and ff03 last, and catches the handshake', async () => {
    const fake = fakeBluetooth();
    const transport = new BlePeriPageTransport(fake.bluetooth);
    await transport.connect();
    expect(fake.calls).toEqual(['ff01:listen', 'ff03:listen', 'ff01:start', 'ff03:start']);
    expect(transport.getMode()).toBe('credit');
    expect(transport.isConnected()).toBe(true);
    expect(fake.bluetooth.requestDevice).toHaveBeenCalledWith({
      filters: [{ namePrefix: 'PeriPage' }],
      optionalServices: [PERIPAGE_SERVICE_UUID],
    });
  });

  it('can scan all devices', async () => {
    const fake = fakeBluetooth();
    await new BlePeriPageTransport(fake.bluetooth).connect({ scanAllDevices: true });
    expect(fake.bluetooth.requestDevice).toHaveBeenCalledWith({
      acceptAllDevices: true,
      optionalServices: [PERIPAGE_SERVICE_UUID],
    });
  });

  it('writes without response in chunks and drains on acknowledgements', async () => {
    const fake = fakeBluetooth();
    const transport = new BlePeriPageTransport(fake.bluetooth);
    await transport.connect();
    const writing = transport.write(new Uint8Array(250));
    await vi.advanceTimersByTimeAsync(100);
    await writing;
    await transport.waitForDrain();
    expect(fake.sessions[0].ff02.writes).toEqual([
      { length: 100, response: false },
      { length: 100, response: false },
      { length: 50, response: false },
    ]);
  });

  it('writes with response when the characteristic requires it', async () => {
    const fake = fakeBluetooth();
    const transport = new BlePeriPageTransport(fake.bluetooth);
    await transport.connect();
    fake.sessions[0].ff02.properties.writeWithoutResponse = false;
    const writing = transport.write(Uint8Array.of(1));
    await vi.advanceTimersByTimeAsync(50);
    await writing;
    expect(fake.sessions[0].ff02.writes).toEqual([{ length: 1, response: true }]);
  });

  it('gives up on a connect after 5000ms and disconnects', async () => {
    const fake = fakeBluetooth();
    fake.gatt.connect.mockReturnValueOnce(new Promise(() => {}));
    const transport = new BlePeriPageTransport(fake.bluetooth);
    const connect = expect(transport.connect()).rejects.toThrow(PrinterTimeoutError);
    await vi.advanceTimersByTimeAsync(5000);
    await connect;
    expect(fake.gatt.disconnect).toHaveBeenCalled();
    expect(transport.isConnected()).toBe(false);
  });

  it('notifies and rejects pending writes when the device drops, then rediscovers on reconnect', async () => {
    const fake = fakeBluetooth();
    const transport = new BlePeriPageTransport(fake.bluetooth);
    const onDisconnect = vi.fn();
    const replies: Uint8Array[] = [];
    transport.onDisconnect(onDisconnect);
    transport.onReply((bytes) => replies.push(bytes));
    await transport.connect();
    const first = fake.sessions[0];
    first.ff02.onWrite = () => {};
    const write = expect(transport.write(new Uint8Array(600))).rejects.toThrow(PrinterDisconnectedError);
    await vi.advanceTimersByTimeAsync(100);
    fake.drop();
    await write;
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(transport.canSilentReconnect()).toBe(true);
    await expect(transport.waitForDrain()).rejects.toThrow(PrinterDisconnectedError);

    await transport.reconnect();
    expect(fake.sessions).toHaveLength(2);
    expect(first.ff01.listeners.size + first.ff03.listeners.size).toBe(0);
    expect(fake.disconnected.size).toBe(1);
    expect(fake.bluetooth.requestDevice).toHaveBeenCalledTimes(1);
    fake.sessions[1].ff01.emit(1, 2);
    expect(replies).toEqual([Uint8Array.of(1, 2)]);
    const writing2 = transport.write(new Uint8Array(1));
    await vi.advanceTimersByTimeAsync(50);
    await writing2;
    await transport.waitForDrain();
  });

  it('cannot reconnect before a device was ever chosen', async () => {
    const transport = new BlePeriPageTransport(fakeBluetooth().bluetooth);
    expect(transport.canSilentReconnect()).toBe(false);
    await expect(transport.reconnect()).rejects.toThrow(PrinterDisconnectedError);
  });

  it('reports a browser without Web Bluetooth', async () => {
    await expect(new BlePeriPageTransport().connect()).rejects.toThrow(/Web Bluetooth/);
  });
});
