import {
  PERIPAGE_FLOW_UUID,
  PERIPAGE_NOTIFY_UUID,
  PERIPAGE_SERVICE_UUID,
  PERIPAGE_WRITE_UUID,
} from './protocol';
import {
  CreditPacer,
  Emitter,
  PrinterDisconnectedError,
  withTimeout,
  type PrinterTransport,
  type TransportMode,
} from './transport';

const CONNECT_TIMEOUT_MS = 5000;

// The DOM lib has no Web Bluetooth types; these cover only what the driver calls.
export interface BleCharacteristic {
  value?: DataView;
  properties: { writeWithoutResponse: boolean };
  startNotifications(): Promise<unknown>;
  writeValueWithoutResponse(data: Uint8Array): Promise<void>;
  writeValueWithResponse(data: Uint8Array): Promise<void>;
  addEventListener(type: 'characteristicvaluechanged', listener: () => void): void;
  removeEventListener(type: 'characteristicvaluechanged', listener: () => void): void;
}

export interface BleDevice {
  gatt: {
    connected: boolean;
    connect(): Promise<{
      getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<BleCharacteristic> }>;
    }>;
    disconnect(): void;
  };
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void;
  removeEventListener(type: 'gattserverdisconnected', listener: () => void): void;
}

export interface Ble {
  requestDevice(options: object): Promise<BleDevice>;
}

export class BlePeriPageTransport implements PrinterTransport {
  private device: BleDevice | null = null;
  private writeCharacteristic: BleCharacteristic | null = null;
  private detachers: (() => void)[] = [];
  private replies = new Emitter<Uint8Array>();
  private disconnects = new Emitter<void>();
  private logs = new Emitter<string>();
  private pacer = new CreditPacer((message) => this.logs.emit(message));

  constructor(private bluetooth = (globalThis.navigator as { bluetooth?: Ble } | undefined)?.bluetooth) {}

  async connect(options?: { scanAllDevices?: boolean }): Promise<void> {
    if (!this.bluetooth) throw new Error('Web Bluetooth is not available in this browser');
    // Must run directly off the tap: the browser only shows the picker during a user gesture.
    const device = await this.bluetooth.requestDevice({
      ...(options?.scanAllDevices ? { acceptAllDevices: true } : { filters: [{ namePrefix: 'PeriPage' }] }),
      optionalServices: [PERIPAGE_SERVICE_UUID],
    });
    if (this.device && this.device !== device) await this.disconnect();
    this.device = device;
    await this.initGattSession();
  }

  async reconnect(): Promise<void> {
    if (!this.device) throw new PrinterDisconnectedError('No previously paired printer');
    await this.initGattSession();
  }

  async disconnect(): Promise<void> {
    this.handleDisconnect();
    this.detach();
    this.device?.gatt.disconnect();
  }

  isConnected(): boolean {
    return this.writeCharacteristic !== null;
  }

  canSilentReconnect(): boolean {
    return this.device !== null;
  }

  async write(payload: Uint8Array): Promise<void> {
    const characteristic = this.writeCharacteristic;
    if (!characteristic) throw new PrinterDisconnectedError();
    await this.pacer.sendPayload(payload, (chunk) =>
      characteristic.properties.writeWithoutResponse
        ? characteristic.writeValueWithoutResponse(chunk)
        : characteristic.writeValueWithResponse(chunk),
    );
  }

  async waitForDrain(timeoutMs?: number): Promise<void> {
    if (!this.isConnected()) throw new PrinterDisconnectedError();
    await this.pacer.waitForDrain(timeoutMs);
  }

  onReply(cb: (bytes: Uint8Array) => void): () => void {
    return this.replies.add(cb);
  }

  onDisconnect(cb: () => void): () => void {
    return this.disconnects.add(cb);
  }

  onLog(cb: (msg: string) => void): () => void {
    return this.logs.add(cb);
  }

  getMode(): TransportMode {
    return this.pacer.mode;
  }

  private async initGattSession(): Promise<void> {
    const device = this.device!;
    this.detach();
    this.writeCharacteristic = null;
    this.pacer.reset();
    try {
      const server = await withTimeout(device.gatt.connect(), CONNECT_TIMEOUT_MS, 'Timed out connecting to printer');
      const service = await server.getPrimaryService(PERIPAGE_SERVICE_UUID);
      const notify = await service.getCharacteristic(PERIPAGE_NOTIFY_UUID);
      const write = await service.getCharacteristic(PERIPAGE_WRITE_UUID);
      const flow = await service.getCharacteristic(PERIPAGE_FLOW_UUID);

      const onDrop = () => this.handleDisconnect();
      device.addEventListener('gattserverdisconnected', onDrop);
      this.detachers.push(() => device.removeEventListener('gattserverdisconnected', onDrop));
      // Listen before subscribing so the handshake burst cannot be missed; ff03 goes last.
      this.listen(notify, (bytes) => this.replies.emit(bytes));
      this.listen(flow, (bytes) => this.pacer.handleFlowNotification(bytes));
      await notify.startNotifications();
      await flow.startNotifications();

      await this.pacer.waitForInit();
      if (!device.gatt.connected) throw new PrinterDisconnectedError();
      const hwMax = (write as BleCharacteristic & { maxWriteWithoutResponseSize?: number }).maxWriteWithoutResponseSize;
      if (typeof hwMax === 'number' && hwMax >= 20 && hwMax < this.pacer.maxChunkBytes) {
        this.pacer.maxChunkBytes = hwMax;
      }
      this.writeCharacteristic = write;
      this.logs.emit(`Connected (${this.pacer.mode} mode, ${this.pacer.maxChunkBytes}B chunks)`);
    } catch (error) {
      this.detach();
      device.gatt.disconnect();
      throw error;
    }
  }

  private listen(characteristic: BleCharacteristic, handle: (bytes: Uint8Array) => void): void {
    const listener = () => {
      const view = characteristic.value;
      if (view) handle(new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice());
    };
    characteristic.addEventListener('characteristicvaluechanged', listener);
    this.detachers.push(() => characteristic.removeEventListener('characteristicvaluechanged', listener));
  }

  private detach(): void {
    for (const remove of this.detachers.splice(0)) remove();
  }

  private handleDisconnect(): void {
    this.pacer.abortAll(new PrinterDisconnectedError());
    if (!this.writeCharacteristic) return;
    this.writeCharacteristic = null;
    this.disconnects.emit();
  }
}
