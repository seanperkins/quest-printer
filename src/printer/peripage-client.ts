import type { DarknessLevel, ThemeId } from '../../shared/types';
import {
  CMD_FINALIZE_JOB,
  CMD_INIT_JOB,
  CMD_QUERY_BATTERY,
  CMD_QUERY_FIRMWARE,
  CMD_QUERY_NAME,
  CMD_QUERY_SERIAL,
  encodeConcentration,
  encodeFeed,
  encodePlainTextSlip,
  encodeRasterBand,
  parseAsciiReply,
  parseBatteryReply,
} from './protocol';
import { rasterizeImageData, sliceRasterBands } from './rasterizer';
import {
  PrinterDisconnectedError,
  PrinterTimeoutError,
  sleep,
  withTimeout,
  type PrinterTransport,
} from './transport';

const QUERY_TIMEOUT_MS = 2000;
const QUIET_WINDOW_MS = 500;
const DRAIN_TIMEOUT_MS = 10_000;
const KEEPALIVE_MS = 60_000;
const MAX_LOGS = 50;

export interface PrinterLogEntry {
  timestamp: string;
  message: string;
}

export interface PrinterState {
  connected: boolean;
  busy: boolean;
  mode: string;
  name: string | null;
  firmware: string | null;
  serial: string | null;
  battery: number | null;
  logs: PrinterLogEntry[];
}

interface PrintOptions {
  darkness: DarknessLevel;
  feedDots: number;
  theme?: ThemeId;
}

export class PeriPageClient {
  private state: PrinterState;
  private listeners = new Set<(state: PrinterState) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private jobs = 0;
  private keepalive: ReturnType<typeof setInterval> | null = null;

  constructor(private transport: PrinterTransport) {
    this.state = {
      connected: transport.isConnected(),
      busy: false,
      mode: transport.getMode(),
      name: null,
      firmware: null,
      serial: null,
      battery: null,
      logs: [],
    };
    transport.onDisconnect(() => {
      this.log('Printer disconnected');
      this.update({ connected: false });
    });
    transport.onLog((message) => this.log(message));
  }

  getState(): PrinterState {
    return this.state;
  }

  subscribe(listener: (state: PrinterState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  connect(options?: { scanAllDevices?: boolean }): Promise<void> {
    return this.enqueue(async () => {
      await this.transport.connect(options);
      this.update({ name: null, firmware: null, serial: null, battery: null });
    });
  }

  reconnect(): Promise<void> {
    return this.enqueue(() => this.transport.reconnect());
  }

  /** Deliberately not queued, so it can cut off a job that is stuck. */
  async disconnect(): Promise<void> {
    await this.transport.disconnect();
    this.update({ connected: this.transport.isConnected() });
  }

  queryInfo(): Promise<void> {
    return this.enqueue(async () => {
      await this.query('name', CMD_QUERY_NAME, parseAsciiReply);
      await this.query('firmware', CMD_QUERY_FIRMWARE, parseAsciiReply);
      await this.query('serial', CMD_QUERY_SERIAL, parseAsciiReply);
      await this.query('battery', CMD_QUERY_BATTERY, parseBatteryReply);
    });
  }

  startKeepalive(): void {
    this.stopKeepalive();
    this.keepalive = setInterval(() => {
      // Skip rather than queue: a ping is worthless behind a print job.
      if (this.jobs > 0 || !this.transport.isConnected()) return;
      this.enqueue(() => this.query('battery', CMD_QUERY_BATTERY, parseBatteryReply)).catch((error: Error) =>
        this.log(`Keepalive failed: ${error.message}`),
      );
    }, KEEPALIVE_MS);
  }

  stopKeepalive(): void {
    if (this.keepalive !== null) clearInterval(this.keepalive);
    this.keepalive = null;
  }

  async printGraphicSlip(
    imageData: { width: number; height: number; data: Uint8ClampedArray },
    options: PrintOptions,
  ): Promise<void> {
    const bands = sliceRasterBands(rasterizeImageData(imageData), imageData.height);
    await this.runJob([
      encodeConcentration(options.darkness),
      CMD_INIT_JOB,
      ...bands.map((band) => encodeRasterBand(band.rows, band.data)),
      ...encodeFeed(options.feedDots),
      CMD_FINALIZE_JOB,
    ]);
  }

  printTextSlip(directiveNum: number, missionText: string, options: PrintOptions): Promise<void> {
    return this.runJob([
      encodeConcentration(options.darkness),
      ...encodePlainTextSlip(directiveNum, missionText, options.feedDots, options.theme),
    ]);
  }

  private runJob(commands: Uint8Array[]): Promise<void> {
    return this.enqueue(async () => {
      try {
        for (const command of commands) await this.transport.write(command);
        await this.transport.waitForDrain(DRAIN_TIMEOUT_MS);
      } catch (error) {
        // A half-sent job would swallow the next one as raster data, so start over on a new session.
        await this.dropLink(error as Error);
        throw error;
      }
    });
  }

  private async query<K extends 'name' | 'firmware' | 'serial' | 'battery'>(
    field: K,
    command: Uint8Array,
    parse: (bytes: Uint8Array) => PrinterState[K],
  ): Promise<void> {
    let stopListening = () => {};
    let stopWatching = () => {};
    const reply = new Promise<PrinterState[K]>((resolve, reject) => {
      stopListening = this.transport.onReply((bytes) => {
        const value = parse(bytes);
        if (value === null) this.log(`Discarded invalid ${field} reply`);
        else resolve(value);
      });
      stopWatching = this.transport.onDisconnect(() => reject(new PrinterDisconnectedError()));
    });
    // The link can drop while the command is still being written, before `reply` is awaited.
    reply.catch(() => {});

    try {
      try {
        await this.transport.write(command);
      } catch (error) {
        await this.dropLink(error as Error);
        throw error;
      }
      this.update({ [field]: await withTimeout(reply, QUERY_TIMEOUT_MS, `No ${field} reply`) });
    } catch (error) {
      if (!(error instanceof PrinterTimeoutError) || !this.transport.isConnected()) throw error;
      // Replies are untagged, so let a late one arrive with nobody listening.
      this.log(error.message);
      stopListening();
      await sleep(QUIET_WINDOW_MS);
    } finally {
      stopListening();
      stopWatching();
    }
  }

  private async dropLink(cause: Error): Promise<void> {
    this.log(`${cause.message}; disconnecting`);
    await this.disconnect().catch((error: Error) => this.log(`Disconnect failed: ${error.message}`));
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.jobs += 1;
    this.update({ busy: true });
    const result = this.queue.then(async () => {
      try {
        return await job();
      } finally {
        this.jobs -= 1;
        this.update({
          busy: this.jobs > 0,
          connected: this.transport.isConnected(),
          mode: this.transport.getMode(),
        });
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private log(message: string): void {
    const entry = { timestamp: new Date().toISOString(), message };
    this.update({ logs: [...this.state.logs, entry].slice(-MAX_LOGS) });
  }

  private update(patch: Partial<PrinterState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}
