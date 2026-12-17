import { DEFAULT_MISSIONS } from '../../shared/default-missions';
import { DEFAULT_THEME_ID, getTheme, isThemeId } from '../../shared/themes';
import type {
  HostMission,
  HostSnapshot,
  HostStateResponse,
  KioskSnapshot,
  MissionPatch,
  PendingDeal,
  PrinterTelemetry,
  SettingsPatch,
} from '../../shared/types';
import type { PartyStore } from './index';
import type { ActionResult, ApiResult, KioskStoreState } from './remote-store';

const PARTY_KEY = 'qp_local_party';
const CHANNEL = 'quest-printer-sync';

const failure = (status: number, message: string) =>
  ({ ok: false, kind: 'http', status, message }) as const;
const success = async (): Promise<ActionResult> => ({ ok: true });

const sanitize = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
const isValidText = (text: string) => text.length >= 1 && text.length <= 500;

const defaultMissions = (): HostMission[] =>
  DEFAULT_MISSIONS.map(({ id, text }) => ({
    id,
    text,
    inDeck: true,
    queueOrder: null,
    enabled: true,
    isDefault: true,
    createdAt: new Date().toISOString(),
  }));

const seedParty = (): HostSnapshot => ({
  version: 1,
  resetEpoch: 1,
  nextDirectiveNum: 1,
  cooldownSeconds: 5,
  theme: DEFAULT_THEME_ID,
  printerStatus: {
    connected: false,
    battery: null,
    name: null,
    firmware: null,
    updatedAt: null,
  },
  missions: defaultMissions(),
  dealtLog: [],
});

const nextQueueOrder = (party: HostSnapshot) =>
  Math.max(0, ...party.missions.map((m) => m.queueOrder ?? 0)) + 1;

function toKiosk(party: HostSnapshot): KioskSnapshot {
  const { version, resetEpoch, nextDirectiveNum, cooldownSeconds } = party;
  const missions = party.missions
    .filter((m) => m.enabled)
    .sort((a, b) => (a.queueOrder ?? Infinity) - (b.queueOrder ?? Infinity) || 0)
    .map(({ id, text, inDeck, queueOrder }) => ({ id, text, inDeck, queueOrder }));
  return { version, resetEpoch, nextDirectiveNum, cooldownSeconds, theme: getTheme(party.theme).id, missions };
}

/** Dev-only stand-in for the server, shared between browser tabs. */
export class LocalPartyStore implements PartyStore {
  private readonly storage: Storage;
  private readonly listeners = new Set<() => void>();
  private readonly channel =
    typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  private state: KioskStoreState;

  constructor({ storage = localStorage }: { storage?: Storage } = {}) {
    this.storage = storage;
    this.state = {
      mode: 'local-dev',
      snapshot: toKiosk(this.load()),
      pendingDeals: [],
      authStatus: 'authorized',
      syncHealth: 'online',
      lastError: null,
    };
    if (this.channel) this.channel.onmessage = () => this.refresh();
  }

  getState = (): KioskStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  startPolling(): void {
    this.refresh();
  }

  stopPolling(): void {}

  async pollNow(): Promise<void> {
    this.refresh();
  }

  async prepareForPrint(): Promise<KioskSnapshot | null> {
    this.refresh();
    return this.state.snapshot;
  }

  async recordLocalDeal(deal: PendingDeal): Promise<void> {
    if (deal.resetEpoch < this.load().resetEpoch) return;
    this.mutate((party) => {
      const mission = party.missions.find((m) => m.id === deal.missionId);
      party.dealtLog.unshift({
        id: party.version,
        directiveNum: party.nextDirectiveNum++,
        printedDirectiveNum: deal.printedDirectiveNum,
        missionId: deal.missionId,
        missionText: mission?.text ?? deal.missionText,
        dealtAt: new Date().toISOString(),
      });
      party.dealtLog.splice(100);
      if (mission) Object.assign(mission, { inDeck: false, queueOrder: null });
      if (!party.missions.some((m) => m.enabled && m.inDeck)) {
        for (const m of party.missions) m.inDeck = m.enabled;
      }
    });
  }

  async reportPrinterStatus(telemetry: Omit<PrinterTelemetry, 'updatedAt'>): Promise<void> {
    const party = this.load();
    party.printerStatus = { ...telemetry, updatedAt: new Date().toISOString() };
    this.save(party);
  }

  enrollKiosk = success;
  verifyHostPin = success;
  logoutHost = success;
  revokeAllKiosks = success;

  async fetchHostState(since?: number): Promise<ApiResult<HostStateResponse>> {
    const party = this.load();
    const { version, resetEpoch, printerStatus } = party;
    const data: HostStateResponse =
      since === version
        ? { unchanged: true, version, resetEpoch, printerStatus }
        : { unchanged: false, ...party };
    return { ok: true, data };
  }

  async addMission(text: string, queueNext = false): Promise<ApiResult<HostSnapshot>> {
    const clean = sanitize(text);
    if (!isValidText(clean)) return failure(400, 'Mission text must be 1-500 characters');
    return this.mutate((party) => {
      party.missions.push({
        id: `local-${party.version}`,
        text: clean,
        inDeck: true,
        queueOrder: queueNext ? nextQueueOrder(party) : null,
        enabled: true,
        isDefault: false,
        createdAt: new Date().toISOString(),
      });
    });
  }

  async updateMission(id: string, patch: MissionPatch): Promise<ApiResult<HostSnapshot>> {
    if (!this.load().missions.some((m) => m.id === id)) return failure(404, 'Mission not found');
    const text = patch.text === undefined ? undefined : sanitize(patch.text);
    if (text !== undefined && !isValidText(text)) {
      return failure(400, 'Mission text must be 1-500 characters');
    }
    return this.mutate((party) => {
      const mission = party.missions.find((m) => m.id === id)!;
      if (text !== undefined) mission.text = text;
      if (patch.enabled !== undefined) {
        mission.enabled = mission.inDeck = patch.enabled;
        if (!patch.enabled) mission.queueOrder = null;
      }
      if (patch.queueNext) {
        const queueOrder = nextQueueOrder(party);
        Object.assign(mission, { enabled: true, inDeck: true, queueOrder });
      } else if (patch.queueNext === false) {
        mission.queueOrder = null;
      }
    });
  }

  async deleteMission(id: string): Promise<ApiResult<HostSnapshot>> {
    if (!this.load().missions.some((m) => m.id === id)) return failure(404, 'Mission not found');
    return this.mutate((party) => {
      party.missions = party.missions.filter((m) => m.id !== id);
    });
  }

  async reshuffleDeck(): Promise<ApiResult<HostSnapshot>> {
    return this.mutate((party) => {
      for (const m of party.missions) Object.assign(m, { inDeck: m.enabled, queueOrder: null });
    });
  }

  async resetParty(): Promise<ApiResult<HostSnapshot>> {
    return this.mutate((party) => {
      party.missions = defaultMissions();
      party.resetEpoch++;
      party.nextDirectiveNum = 1;
      party.dealtLog = [];
    });
  }

  async updateSettings(patch: SettingsPatch): Promise<ApiResult<HostSnapshot>> {
    const { cooldownSeconds, theme } = patch;
    if (cooldownSeconds === undefined && theme === undefined) {
      return failure(400, 'At least one setting is required');
    }
    if (cooldownSeconds !== undefined && (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 30)) {
      return failure(400, 'Cooldown must be 0-30 seconds');
    }
    if (theme !== undefined && !isThemeId(theme)) {
      return failure(400, 'Unknown theme');
    }
    return this.mutate((party) => {
      if (cooldownSeconds !== undefined) party.cooldownSeconds = cooldownSeconds;
      if (theme !== undefined) party.theme = theme;
    });
  }

  private load(): HostSnapshot {
    try {
      const party = JSON.parse(this.storage.getItem(PARTY_KEY) ?? 'null');
      if (Array.isArray(party?.missions)) {
        return { ...party, theme: getTheme(party.theme).id };
      }
    } catch {
      // Corrupt dev data is replaced with a fresh seed below.
    }
    const party = seedParty();
    this.storage.setItem(PARTY_KEY, JSON.stringify(party));
    return party;
  }

  private save(party: HostSnapshot): void {
    this.storage.setItem(PARTY_KEY, JSON.stringify(party));
    this.channel?.postMessage(null);
  }

  private mutate(change: (party: HostSnapshot) => void): { ok: true; data: HostSnapshot } {
    const party = this.load();
    change(party);
    party.version++;
    this.save(party);
    this.refresh();
    return { ok: true, data: party };
  }

  private refresh(): void {
    const snapshot = toKiosk(this.load());
    if (JSON.stringify(snapshot) === JSON.stringify(this.state.snapshot)) return;
    this.state = { ...this.state, snapshot };
    this.listeners.forEach((listener) => listener());
  }
}
