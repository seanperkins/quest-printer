import { CMD_QUERY_BATTERY, CMD_QUERY_FIRMWARE, CMD_QUERY_NAME, CMD_QUERY_SERIAL } from './protocol';
import { Emitter, PrinterDisconnectedError, type PrinterTransport, type TransportMode } from './transport';

const ascii = (text: string) => new TextEncoder().encode(text);

const REPLIES: [Uint8Array, Uint8Array][] = [
  [CMD_QUERY_NAME, ascii('PeriPage_E04E_SIM')],
  [CMD_QUERY_FIRMWARE, ascii('V1.44_203dpi')],
  [CMD_QUERY_SERIAL, ascii('SIM-A6')],
  [CMD_QUERY_BATTERY, Uint8Array.of(0, 88)],
];

type MockStage = 'connect' | 'write' | 'drain';

export class MockPeriPageTransport implements PrinterTransport {
  readonly written: Uint8Array[] = [];
  autoReply = true;

  private connected = false;
  private paired = false;
  private failures = new Map<MockStage, Error>();
  private replies = new Emitter<Uint8Array>();
  private disconnects = new Emitter<void>();
  private logs = new Emitter<string>();

  failNext(stage: MockStage, error: Error): void {
    this.failures.set(stage, error);
  }

  emitReply(bytes: Uint8Array): void {
    this.replies.emit(bytes);
  }

  emitLog(message: string): void {
    this.logs.emit(message);
  }

  async connect(): Promise<void> {
    this.throwIfFailing('connect');
    this.paired = true;
    this.connected = true;
    this.logs.emit('Connected to simulated printer');
  }

  async reconnect(): Promise<void> {
    if (!this.paired) throw new PrinterDisconnectedError('No previously paired printer');
    await this.connect();
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    this.disconnects.emit();
  }

  isConnected(): boolean {
    return this.connected;
  }

  canSilentReconnect(): boolean {
    return this.paired;
  }

  async write(payload: Uint8Array): Promise<void> {
    if (!this.connected) throw new PrinterDisconnectedError();
    this.throwIfFailing('write');
    this.written.push(payload.slice());
    const reply = REPLIES.find(
      ([command]) => command.length === payload.length && command.every((byte, i) => byte === payload[i]),
    )?.[1];
    if (reply && this.autoReply) queueMicrotask(() => this.emitReply(reply.slice()));
  }

  async waitForDrain(): Promise<void> {
    if (!this.connected) throw new PrinterDisconnectedError();
    this.throwIfFailing('drain');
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
    return 'mock';
  }

  private throwIfFailing(stage: MockStage): void {
    const error = this.failures.get(stage);
    this.failures.delete(stage);
    if (error) throw error;
  }
}
