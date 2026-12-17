export type ThemeId =
  | 'classified'
  | 'fantasy'
  | 'cyberpunk'
  | 'arcade'
  | 'speakeasy'
  | 'scifi'
  | 'occult';

export type SlipFrameStyle =
  | 'dossier'
  | 'scroll'
  | 'brackets'
  | 'pixel'
  | 'deco'
  | 'telemetry'
  | 'tarot';

export type SlipBodyStyle = 'sans' | 'serif' | 'mono';

export interface ThemeDefinition {
  readonly id: ThemeId;
  readonly name: string;
  readonly tagline: string;
  readonly swatches: readonly [string, string, string, string];
  readonly kiosk: {
    readonly emblem: string;
    readonly stamp: string;
    readonly title: string;
    readonly buttonEyebrow: string;
    readonly buttonLabel: string;
    readonly buttonSub: string;
    readonly activeUnit: string;
    readonly printingVerb: string;
    readonly printedUnit: string;
    readonly printedDone: string;
    readonly printedSub: string;
    readonly footerLeft: string;
  };
  readonly slip: {
    readonly bannerText: string;
    readonly unitPrefix: string;
    readonly clearanceText: string;
    readonly assignmentLabel: string;
    readonly checkLeft: string;
    readonly checkRight: string;
    readonly frameStyle: SlipFrameStyle;
    readonly bodyStyle: SlipBodyStyle;
  };
}

export const DEFAULT_THEME_ID: ThemeId = 'classified';

export const THEMES: Record<ThemeId, ThemeDefinition> = {
  classified: {
    id: 'classified',
    name: 'Classified Dossier',
    tagline: 'Cold-war espionage terminal & top-secret directives',
    swatches: ['#0b0d10', '#1b212c', '#f59e0b', '#dc2626'],
    kiosk: {
      emblem: 'FIELD TERMINAL // QP-01',
      stamp: 'TOP SECRET // EYES ONLY',
      title: 'CLASSIFIED DISPATCH TERMINAL',
      buttonEyebrow: 'EYES ONLY',
      buttonLabel: 'PRINT MISSION',
      buttonSub: 'TAP FOR BRIEFING',
      activeUnit: 'ACTIVE DIRECTIVES READY',
      printingVerb: 'TRANSMITTING',
      printedUnit: 'DIRECTIVE',
      printedDone: 'PRINTED',
      printedSub: 'TEAR & CONCEAL — EYES ONLY',
      footerLeft: 'PERIPAGE A6 // 203 DPI',
    },
    slip: {
      bannerText: 'TOP SECRET // EYES ONLY',
      unitPrefix: 'DIRECTIVE',
      clearanceText: 'CLEARANCE: PARTY',
      assignmentLabel: 'YOUR ASSIGNMENT:',
      checkLeft: '[ ] COMPLETE',
      checkRight: '[ ] BURN AFTER',
      frameStyle: 'dossier',
      bodyStyle: 'sans',
    },
  },
  fantasy: {
    id: 'fantasy',
    name: 'Fantastical Quest',
    tagline: 'Candlelit tavern quest board & royal guild scrolls',
    swatches: ['#15100b', '#261c13', '#d99b26', '#b91c1c'],
    kiosk: {
      emblem: 'GUILD NOTICE // TAVERN',
      stamp: 'BY ROYAL DECREE',
      title: 'TAVERN QUEST BOARD',
      buttonEyebrow: 'ADVENTURER',
      buttonLabel: 'ACCEPT QUEST',
      buttonSub: 'CLAIM THY SCROLL',
      activeUnit: 'GUILD QUESTS POSTED',
      printingVerb: 'INSCRIBING',
      printedUnit: 'QUEST',
      printedDone: 'SEALED',
      printedSub: 'TAKE THY SCROLL & DEPART',
      footerLeft: 'ROYAL SCRIBE // 203 DPI',
    },
    slip: {
      bannerText: '+ ROYAL QUEST SCROLL +',
      unitPrefix: 'QUEST',
      clearanceText: 'GUILD: PARTY',
      assignmentLabel: 'THY SIDE QUEST:',
      checkLeft: '[ ] VANQUISHED',
      checkRight: '[ ] LEGENDARY',
      frameStyle: 'scroll',
      bodyStyle: 'serif',
    },
  },
  cyberpunk: {
    id: 'cyberpunk',
    name: 'Neon Bounty',
    tagline: 'Rain-slicked synthwave terminal & netrunner contracts',
    swatches: ['#090616', '#160f30', '#22d3ee', '#ec4899'],
    kiosk: {
      emblem: 'NETLINK // NODE-09',
      stamp: 'ENCRYPTED BOUNTY',
      title: 'NEON CONTRACT TERMINAL',
      buttonEyebrow: 'JACK IN',
      buttonLabel: 'PULL CONTRACT',
      buttonSub: 'TAP FOR PAYLOAD',
      activeUnit: 'OPEN CONTRACTS LIVE',
      printingVerb: 'UPLOADING',
      printedUnit: 'CONTRACT',
      printedDone: 'DEPLOYED',
      printedSub: 'GRAB HARDCOPY & VANISH',
      footerLeft: 'CYBERDECK // 203 DPI',
    },
    slip: {
      bannerText: '/// BOUNTY CONTRACT ///',
      unitPrefix: 'JOB',
      clearanceText: 'PAYOUT: GLORY',
      assignmentLabel: 'TARGET OBJECTIVE:',
      checkLeft: '[ ] EXECUTED',
      checkRight: '[ ] GHOSTED',
      frameStyle: 'brackets',
      bodyStyle: 'mono',
    },
  },
  arcade: {
    id: 'arcade',
    name: '8-Bit Arcade',
    tagline: 'Retro coin-op cabinet & bonus stage challenges',
    swatches: ['#0a0a23', '#171742', '#facc15', '#4ade80'],
    kiosk: {
      emblem: 'CABINET // 1UP',
      stamp: 'INSERT COIN // PLAY',
      title: 'BONUS STAGE DISPENSER',
      buttonEyebrow: 'PLAYER 1',
      buttonLabel: 'PRESS START',
      buttonSub: 'TAP FOR BONUS STAGE',
      activeUnit: 'STAGES IN QUEUE',
      printingVerb: 'LOADING',
      printedUnit: 'STAGE',
      printedDone: 'READY',
      printedSub: 'GRAB TICKET — GOOD LUCK!',
      footerLeft: 'HI-SCORE // 203 DPI',
    },
    slip: {
      bannerText: '* BONUS STAGE TICKET *',
      unitPrefix: 'STAGE',
      clearanceText: '+1000 PTS',
      assignmentLabel: 'BONUS OBJECTIVE:',
      checkLeft: '[ ] CLEARED',
      checkRight: '[ ] HI-SCORE',
      frameStyle: 'pixel',
      bodyStyle: 'mono',
    },
  },
  speakeasy: {
    id: 'speakeasy',
    name: 'Velvet Speakeasy',
    tagline: 'Roaring 20s Art Deco lounge & high-roller wagers',
    swatches: ['#14090d', '#26121a', '#e5c158', '#be123c'],
    kiosk: {
      emblem: 'CLUB 1926 // VIP',
      stamp: 'BY INVITATION ONLY',
      title: 'THE VELVET SPEAKEASY',
      buttonEyebrow: 'HOUSE DEAL',
      buttonLabel: 'DRAW A DARE',
      buttonSub: 'TAP TO DEAL CARD',
      activeUnit: 'HOUSE CARDS REMAINING',
      printingVerb: 'DEALING',
      printedUnit: 'CARD',
      printedDone: 'DEALT',
      printedSub: 'POCKET YOUR CARD & PLAY IT COOL',
      footerLeft: 'HOUSE RULES // 203 DPI',
    },
    slip: {
      bannerText: '= THE VELVET LOUNGE =',
      unitPrefix: 'WAGER',
      clearanceText: 'HOUSE RULES',
      assignmentLabel: "TONIGHT'S DARE:",
      checkLeft: '[ ] COLLECTED',
      checkRight: '[ ] DOUBLE DOWN',
      frameStyle: 'deco',
      bodyStyle: 'serif',
    },
  },
  scifi: {
    id: 'scifi',
    name: 'Starship Log',
    tagline: 'Cassette-futurist bridge console & away-team orders',
    swatches: ['#061317', '#0e242c', '#34d399', '#fb923c'],
    kiosk: {
      emblem: 'BRIDGE // DECK-04',
      stamp: 'STARSHIP AWAY LOG',
      title: 'AWAY MISSION TERMINAL',
      buttonEyebrow: 'CREW BRIEF',
      buttonLabel: 'LAUNCH BRIEF',
      buttonSub: 'TAP FOR ORDERS',
      activeUnit: 'AWAY ORDERS QUEUED',
      printingVerb: 'BEAMING',
      printedUnit: 'LOG',
      printedDone: 'LOGGED',
      printedSub: 'TAKE HARDCOPY TO AIRLOCK',
      footerLeft: 'TELEMETRY // 203 DPI',
    },
    slip: {
      bannerText: ':: STARSHIP AWAY LOG ::',
      unitPrefix: 'LOG',
      clearanceText: 'SECTOR: PARTY',
      assignmentLabel: 'MISSION PARAMETERS:',
      checkLeft: '[ ] COMPLETE',
      checkRight: '[ ] REDACTED',
      frameStyle: 'telemetry',
      bodyStyle: 'mono',
    },
  },
  occult: {
    id: 'occult',
    name: 'Midnight Oracle',
    tagline: 'Mystic parlor fortune-teller & secret tarot omens',
    swatches: ['#110a18', '#20132e', '#c8a24a', '#a855f7'],
    kiosk: {
      emblem: 'PARLOR // ARCANA',
      stamp: 'THE SPIRITS SPEAK',
      title: 'MIDNIGHT ORACLE BOOTH',
      buttonEyebrow: 'FATE AWAITS',
      buttonLabel: 'CONSULT ORACLE',
      buttonSub: 'TAP TO DRAW OMEN',
      activeUnit: 'OMENS IN THE DECK',
      printingVerb: 'DIVINING',
      printedUnit: 'OMEN',
      printedDone: 'REVEALED',
      printedSub: 'HEED THE CARD IN SECRET',
      footerLeft: 'ARCANA // 203 DPI',
    },
    slip: {
      bannerText: '* MIDNIGHT ORACLE *',
      unitPrefix: 'OMEN',
      clearanceText: 'ARCANA: PARTY',
      assignmentLabel: 'YOUR PROPHECY:',
      checkLeft: '[ ] FULFILLED',
      checkRight: '[ ] CURSED',
      frameStyle: 'tarot',
      bodyStyle: 'serif',
    },
  },
};

export const THEME_LIST: readonly ThemeDefinition[] = [
  THEMES.classified,
  THEMES.fantasy,
  THEMES.cyberpunk,
  THEMES.arcade,
  THEMES.speakeasy,
  THEMES.scifi,
  THEMES.occult,
];

export const THEME_IDS: readonly ThemeId[] = THEME_LIST.map((t) => t.id);

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(THEMES, value);
}

export function getTheme(id: unknown): ThemeDefinition {
  return isThemeId(id) ? THEMES[id] : THEMES[DEFAULT_THEME_ID];
}
