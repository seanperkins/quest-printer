import { CreditPacer, PrinterDisconnectedError, PrinterTimeoutError } from '../transport';

const grant = (n: number) => Uint8Array.of(0x01, n);
const chunkSize = (n: number) => Uint8Array.of(0x02, n & 0xff, n >> 8);

function setup() {
  const log: string[] = [];
  const sizes: number[] = [];
  const pacer = new CreditPacer((message) => log.push(message));
  const write = async (chunk: Uint8Array) => {
    sizes.push(chunk.length);
  };
  return { pacer, log, sizes, write };
}

function track(promise: Promise<unknown>) {
  const state = { done: false };
  void promise.then(() => {
    state.done = true;
  });
  return state;
}

describe('CreditPacer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('chunks by the advertised size once the handshake arrives', async () => {
    const { pacer, sizes, write } = setup();
    pacer.handleFlowNotification(grant(4));
    pacer.handleFlowNotification(chunkSize(100));
    await expect(pacer.waitForInit()).resolves.toBe('credit');
    await pacer.sendPayload(new Uint8Array(250), write);
    expect(sizes).toEqual([100, 100, 50]);
    expect(pacer).toMatchObject({ credits: 1, handshakeBaseline: 4, inFlightCreditWrites: 3 });
  });

  it('blocks at zero credits and resumes on 01 01', async () => {
    const { pacer, sizes, write } = setup();
    pacer.handleFlowNotification(grant(1));
    const sent = track(pacer.sendPayload(new Uint8Array(200), write));
    await vi.advanceTimersByTimeAsync(2000);
    expect(sizes).toEqual([100]);
    pacer.handleFlowNotification(grant(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.done).toBe(true);
    expect(sizes).toEqual([100, 100]);
  });

  it('times out after 3000ms without a credit', async () => {
    const { pacer, write } = setup();
    pacer.handleFlowNotification(grant(1));
    const sent = expect(pacer.sendPayload(new Uint8Array(200), write)).rejects.toThrow(PrinterTimeoutError);
    await vi.advanceTimersByTimeAsync(3000);
    await sent;
  });

  it('times out a write that never settles', async () => {
    const { pacer } = setup();
    pacer.handleFlowNotification(grant(4));
    const hang = () => new Promise<void>(() => {});
    const sent = expect(pacer.sendPayload(new Uint8Array(1), hang)).rejects.toThrow(PrinterTimeoutError);
    await vi.advanceTimersByTimeAsync(3000);
    await sent;
  });

  it('falls back to paced 20-byte chunks when no handshake arrives in 500ms', async () => {
    const { pacer, log, sizes, write } = setup();
    const init = pacer.waitForInit();
    await vi.advanceTimersByTimeAsync(499);
    expect(pacer.mode).toBe('initializing');
    await vi.advanceTimersByTimeAsync(1);
    await expect(init).resolves.toBe('fallback');
    expect(log).toContain('Entered paced fallback mode (no ff03 handshake)');

    const sent = track(pacer.sendPayload(new Uint8Array(50), write));
    await vi.advanceTimersByTimeAsync(0);
    expect(sizes).toEqual([20]);
    await vi.advanceTimersByTimeAsync(24);
    expect(sizes).toEqual([20]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sizes).toEqual([20, 20]);
    await vi.advanceTimersByTimeAsync(50);
    expect(sizes).toEqual([20, 20, 10]);
    expect(sent.done).toBe(true);
    expect(pacer.inFlightCreditWrites).toBe(0);
  });

  it('holds drain until credit-mode writes are acknowledged after a late handshake (absorbing fallback ack)', async () => {
    const { pacer, log, sizes, write } = setup();
    void pacer.waitForInit();
    await vi.advanceTimersByTimeAsync(500);
    void pacer.sendPayload(new Uint8Array(20), write);
    await vi.advanceTimersByTimeAsync(100);

    // A 01 01 ack for a fallback write must not falsely upgrade fallback mode to credit mode.
    pacer.handleFlowNotification(grant(1));
    expect(pacer.mode).toBe('fallback');

    // Send another fallback chunk whose ack will arrive after the late handshake.
    void pacer.sendPayload(new Uint8Array(20), write);
    await vi.advanceTimersByTimeAsync(100);

    pacer.handleFlowNotification(grant(4));
    expect(pacer).toMatchObject({ mode: 'credit', handshakeBaseline: 4 });
    expect(log.some((line) => line.includes('upgraded to credit mode'))).toBe(true);

    await pacer.sendPayload(new Uint8Array(4), write);
    expect(sizes).toEqual([20, 20, 4]);
    const drained = track(pacer.waitForDrain());
    await vi.advanceTimersByTimeAsync(100);
    expect(drained.done).toBe(false);

    // First grant(1) is absorbed by the unacked fallback chunk; credit-mode write is still in flight.
    pacer.handleFlowNotification(grant(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(drained.done).toBe(false);

    // Second grant(1) acknowledges the credit-mode write and resolves drain.
    pacer.handleFlowNotification(grant(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(drained.done).toBe(true);
  });

  it('never lets in-flight writes go negative', () => {
    const { pacer } = setup();
    pacer.handleFlowNotification(grant(4));
    pacer.handleFlowNotification(grant(1));
    expect(pacer).toMatchObject({ credits: 5, inFlightCreditWrites: 0 });
  });

  it('times out a drain that is never acknowledged', async () => {
    const { pacer, write } = setup();
    pacer.handleFlowNotification(grant(4));
    await pacer.sendPayload(new Uint8Array(1), write);
    const drain = expect(pacer.waitForDrain(3000)).rejects.toThrow(PrinterTimeoutError);
    await vi.advanceTimersByTimeAsync(3000);
    await drain;
  });

  it('rejects credit and drain waiters on abort', async () => {
    const { pacer, write } = setup();
    pacer.handleFlowNotification(grant(1));
    const sent = expect(pacer.sendPayload(new Uint8Array(200), write)).rejects.toThrow(PrinterDisconnectedError);
    await vi.advanceTimersByTimeAsync(0);
    const drain = expect(pacer.waitForDrain()).rejects.toThrow(PrinterDisconnectedError);
    pacer.abortAll(new PrinterDisconnectedError());
    await Promise.all([sent, drain]);
  });

  it('stops a paced fallback stream on abort, even after a reset', async () => {
    const { pacer, sizes, write } = setup();
    void pacer.waitForInit();
    await vi.advanceTimersByTimeAsync(500);
    const sent = expect(pacer.sendPayload(new Uint8Array(100), write)).rejects.toThrow(PrinterDisconnectedError);
    await vi.advanceTimersByTimeAsync(0);
    pacer.abortAll(new PrinterDisconnectedError());
    pacer.reset();
    await vi.advanceTimersByTimeAsync(1000);
    await sent;
    expect(sizes).toEqual([20]);
  });

  it('clears all state on reset', async () => {
    const { pacer, write } = setup();
    pacer.handleFlowNotification(grant(4));
    pacer.handleFlowNotification(chunkSize(200));
    await pacer.sendPayload(new Uint8Array(1), write);
    pacer.reset();
    expect(pacer).toMatchObject({
      credits: 0,
      handshakeBaseline: 0,
      inFlightCreditWrites: 0,
      maxChunkBytes: 100,
      mode: 'initializing',
    });
  });
});
