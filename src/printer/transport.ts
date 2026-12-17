import { parseFlowControl } from './protocol';

const WRITE_TIMEOUT_MS = 5000;
const CREDIT_TIMEOUT_MS = 10_000;
const CREDIT_CHUNK_DELAY_MS = 15;
const FALLBACK_CHUNK_BYTES = 20;
const FALLBACK_DELAY_MS = 25;
const DEFAULT_CHUNK_BYTES = 100;
const DEFAULT_INIT_TIMEOUT_MS = 1000;

export class PrinterDisconnectedError extends Error {
  override name = 'PrinterDisconnectedError';
  constructor(message = 'Printer disconnected') {
    super(message);
  }
}

export class PrinterTimeoutError extends Error {
  override name = 'PrinterTimeoutError';
}

export type TransportMode = 'initializing' | 'credit' | 'fallback' | 'mock';

export interface PrinterTransport {
  connect(options?: { scanAllDevices?: boolean }): Promise<void>;
  reconnect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  canSilentReconnect(): boolean;
  write(payload: Uint8Array): Promise<void>;
  waitForDrain(timeoutMs?: number): Promise<void>;
  onReply(cb: (bytes: Uint8Array) => void): () => void;
  onDisconnect(cb: () => void): () => void;
  onLog(cb: (msg: string) => void): () => void;
  getMode(): TransportMode;
}

export class Emitter<T> {
  private listeners = new Set<(value: T) => void>();

  add(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(value: T): void {
    for (const listener of this.listeners) listener(value);
  }
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PrinterTimeoutError(message)), timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Waiter {
  check(): void;
  fail(error: Error): void;
}

/** `ff03` credit flow control, with a paced fallback for printers that never send the handshake. */
export class CreditPacer {
  credits = 0;
  handshakeBaseline = 0;
  inFlightCreditWrites = 0;
  maxChunkBytes = DEFAULT_CHUNK_BYTES;
  mode: 'initializing' | 'credit' | 'fallback' = 'initializing';

  private waiters = new Set<Waiter>();
  private epoch = 0;
  private abortError: Error = new PrinterDisconnectedError();
  private unackedFallbackWrites = 0;

  constructor(private log: (message: string) => void = () => {}) {}

  reset(): void {
    this.abortAll(new PrinterDisconnectedError('Printer session reset'));
    this.credits = 0;
    this.handshakeBaseline = 0;
    this.inFlightCreditWrites = 0;
    this.unackedFallbackWrites = 0;
    this.maxChunkBytes = DEFAULT_CHUNK_BYTES;
    this.mode = 'initializing';
  }

  abortAll(error: Error): void {
    this.epoch += 1;
    this.abortError = error;
    for (const waiter of [...this.waiters]) waiter.fail(error);
  }

  handleFlowNotification(bytes: Uint8Array): void {
    const event = parseFlowControl(bytes);
    if (!event) return;
    if (event.type === 'chunkSize') {
      this.maxChunkBytes = event.bytes;
      this.log(`ff03 chunk size: ${event.bytes}B`);
      return;
    }
    if (event.count === 0) return;

    if (this.mode === 'credit') {
      const cap = Math.max(this.handshakeBaseline, 4);
      this.credits = Math.min(cap, this.credits + event.count);
      this.inFlightCreditWrites = Math.max(0, this.inFlightCreditWrites - event.count);
    } else {
      if (this.mode === 'fallback' && event.count === 1 && this.unackedFallbackWrites > 0) {
        this.unackedFallbackWrites -= 1;
        return;
      }
      this.unackedFallbackWrites = 0;
      const wasFallback = this.mode === 'fallback';
      this.mode = 'credit';
      this.handshakeBaseline = event.count;
      this.credits = event.count;
      if (wasFallback) {
        this.log(`Late ff03 handshake (${event.count} credits, ${this.maxChunkBytes}B): upgraded to credit mode`);
      } else {
        this.log(`ff03 handshake: ${event.count} credits`);
      }
    }
    for (const waiter of [...this.waiters]) waiter.check();
  }

  async waitForInit(timeoutMs = DEFAULT_INIT_TIMEOUT_MS): Promise<'credit' | 'fallback'> {
    if (this.mode === 'initializing') {
      try {
        await this.waitUntil(() => this.mode !== 'initializing', timeoutMs, 'ff03 handshake');
      } catch (error) {
        if (!(error instanceof PrinterTimeoutError)) throw error;
        this.mode = 'fallback';
        this.log('Entered paced fallback mode (no ff03 handshake)');
      }
    }
    return this.mode as 'credit' | 'fallback';
  }

  async sendPayload(payload: Uint8Array, writeChunk: (chunk: Uint8Array) => Promise<void>): Promise<void> {
    const epoch = this.epoch;
    const assertLive = () => {
      if (epoch !== this.epoch) throw this.abortError;
    };
    if (this.mode === 'initializing') await this.waitForInit();

    let offset = 0;
    while (offset < payload.length) {
      assertLive();
      const paced = this.mode === 'fallback';
      if (paced) {
        this.unackedFallbackWrites += 1;
      } else {
        await this.waitUntil(() => this.credits > 0, CREDIT_TIMEOUT_MS, 'printer credit');
        assertLive();
        this.credits -= 1;
        this.inFlightCreditWrites += 1;
      }
      const size = paced ? FALLBACK_CHUNK_BYTES : this.maxChunkBytes;
      const chunk = payload.slice(offset, offset + size);
      try {
        await withTimeout(writeChunk(chunk), WRITE_TIMEOUT_MS, 'Timed out writing to printer');
      } catch (error) {
        if (
          !paced &&
          chunk.length > FALLBACK_CHUNK_BYTES &&
          !(error instanceof PrinterDisconnectedError) &&
          !(error instanceof PrinterTimeoutError)
        ) {
          this.maxChunkBytes = FALLBACK_CHUNK_BYTES;
          this.credits = Math.min(Math.max(this.handshakeBaseline, 4), this.credits + 1);
          this.inFlightCreditWrites = Math.max(0, this.inFlightCreditWrites - 1);
          this.log(`Write failed at ${chunk.length}B; shrinking chunk size to ${FALLBACK_CHUNK_BYTES}B`);
          continue;
        }
        throw error;
      }
      offset += chunk.length;
      await sleep(paced ? FALLBACK_DELAY_MS : CREDIT_CHUNK_DELAY_MS);
    }
    assertLive();
  }

  /** Resolves once every credit-mode chunk is acknowledged. Fallback writes have no acknowledgement. */
  waitForDrain(timeoutMs = 10_000): Promise<void> {
    return this.waitUntil(() => this.inFlightCreditWrites === 0, timeoutMs, 'printer to drain');
  }

  private waitUntil(done: () => boolean, timeoutMs: number, what: string): Promise<void> {
    if (done()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
      };
      const waiter: Waiter = {
        check: () => {
          if (!done()) return;
          settle();
          resolve();
        },
        fail: (error) => {
          settle();
          reject(error);
        },
      };
      const timer = setTimeout(() => waiter.fail(new PrinterTimeoutError(`Timed out waiting for ${what}`)), timeoutMs);
      this.waiters.add(waiter);
    });
  }
}
