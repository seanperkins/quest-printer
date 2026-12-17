import type { ThemeId } from './themes';

export type { ThemeId } from './themes';

export type DarknessLevel = 'light' | 'normal' | 'dark';

export type PrintMode = 'graphic' | 'text';

export interface PrinterSettings {
  darkness: DarknessLevel;
  feedDots: number;
  printMode: PrintMode;
  simulatorMode: boolean;
  scanAllDevices: boolean;
}

export interface KioskMission {
  id: string;
  text: string;
  inDeck: boolean;
  queueOrder: number | null;
}

export interface HostMission extends KioskMission {
  enabled: boolean;
  isDefault: boolean;
  createdAt: string;
}

export interface PrinterTelemetry {
  connected: boolean;
  battery: number | null;
  name: string | null;
  firmware: string | null;
  updatedAt: string | null;
}

export interface DealtEntry {
  id: number;
  directiveNum: number;
  printedDirectiveNum: number | null;
  missionId: string | null;
  missionText: string;
  dealtAt: string;
}

export interface KioskSnapshot {
  version: number;
  resetEpoch: number;
  nextDirectiveNum: number;
  cooldownSeconds: number;
  theme: ThemeId;
  missions: KioskMission[];
}

export type KioskStateResponse =
  | {
      unchanged: true;
      version: number;
      resetEpoch: number;
    }
  | ({
      unchanged: false;
    } & KioskSnapshot);

export interface HostSnapshot {
  version: number;
  resetEpoch: number;
  nextDirectiveNum: number;
  cooldownSeconds: number;
  theme: ThemeId;
  printerStatus: PrinterTelemetry;
  missions: HostMission[];
  dealtLog: DealtEntry[];
}

export type HostStateResponse =
  | {
      unchanged: true;
      version: number;
      resetEpoch: number;
      printerStatus: PrinterTelemetry;
    }
  | ({
      unchanged: false;
    } & HostSnapshot);

export interface PendingDeal {
  idempotencyKey: string;
  missionId: string;
  resetEpoch: number;
  printedDirectiveNum: number;
  missionText: string;
  dealtAt: string;
}

export interface DealRequest {
  missionId: string;
  idempotencyKey: string;
  resetEpoch: number;
  printedDirectiveNum?: number;
}

export type DealResponse =
  | {
      discarded: true;
      reason: 'stale_epoch';
      state: KioskSnapshot;
    }
  | {
      duplicate: true;
      directiveNum: number;
      state: KioskSnapshot;
    }
  | {
      directiveNum: number;
      state: KioskSnapshot;
    };

export interface MissionPatch {
  text?: string;
  enabled?: boolean;
  queueNext?: boolean;
}

export interface SettingsPatch {
  cooldownSeconds?: number;
  theme?: ThemeId;
}
