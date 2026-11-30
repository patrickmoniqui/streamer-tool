export type DanceTrigger = 'reward' | 'bits' | 'sub' | 'resub' | 'gift';
export const MAX_DANCE_SECONDS = 600;
export const MAX_TRIGGER_VARIANTS = 20;
export type DancefloorSubTier = 'any' | '1000' | '2000' | '3000';
export interface DancefloorVariant {
  durationSeconds: number;
  rewardId?: string;
  minimumBits?: number;
  minimumGifts?: number;
  tier?: DancefloorSubTier;
}
export interface DancefloorConfig {
  rewardId: string;
  triggers: Record<DanceTrigger, { enabled: boolean; durationSeconds: number; variants?: DancefloorVariant[] }>;
  minimumBits: number;
  maxDancers: number;
  dancerSize: number;
  showNames: boolean;
  showFloor: boolean;
  transparent: boolean;
  accentColor: string;
}
export interface DancefloorDancer {
  id: string;
  name: string;
  avatarUrl: string;
  chatColor?: string;
  enteredAt: number;
  expiresAt: number;
}
export interface DancefloorConnection {
  state: 'idle' | 'connecting' | 'listening' | 'reconnecting' | 'delayed' | 'error' | 'auth-required';
  message: string;
  lastEvent?: string;
  lastReceivedAt?: number;
}
export interface DancefloorSnapshot {
  config: DancefloorConfig;
  dancers: DancefloorDancer[];
  serverTime: number;
  revision: number;
  connection?: DancefloorConnection;
  queueCount: number;
  droppedCount: number;
}
export const DANCE_TRIGGERS: DanceTrigger[] = ['reward', 'bits', 'sub', 'resub', 'gift'];
export const DEFAULT_DANCEFLOOR_CONFIG: DancefloorConfig = {
  rewardId: '',
  triggers: Object.fromEntries(DANCE_TRIGGERS.map(key => [key, { enabled: false, durationSeconds: 60 }])) as DancefloorConfig['triggers'],
  minimumBits: 100, maxDancers: 20, dancerSize: 96,
  showNames: true, showFloor: false, transparent: true, accentColor: '#b68cff',
};
// Existing saved single-trigger profiles remain valid without a database migration.
export function dancefloorVariants(config: DancefloorConfig, trigger: DanceTrigger): DancefloorVariant[] {
  const rule = config.triggers[trigger];
  return rule.variants ?? [{ durationSeconds: rule.durationSeconds,
    ...(trigger === 'reward' ? { rewardId: config.rewardId } : {}),
    ...(trigger === 'bits' ? { minimumBits: config.minimumBits } : {}),
    ...(['sub', 'resub', 'gift'].includes(trigger) ? { tier: 'any' as const } : {}),
    ...(trigger === 'gift' ? { minimumGifts: 1 } : {}),
  }];
}
export function validateDancefloorConfig(value: unknown): DancefloorConfig {
  const v = value as DancefloorConfig;
  const integer = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const invalid = (message: string): never => { throw new Error(message); };
  if (!v || typeof v !== 'object') invalid('Dancefloor settings must be an object.');
  if (typeof v.rewardId !== 'string' || v.rewardId.length > 100) invalid('Choose a valid channel point reward.');
  if (!integer(v.minimumBits, 1, 1000000)) invalid('Minimum Bits must be a whole number between 1 and 1,000,000.');
  if (!integer(v.maxDancers, 1, 50)) invalid('Maximum dancers must be a whole number between 1 and 50.');
  if (!integer(v.dancerSize, 48, 180)) invalid('Dancer size must be a whole number between 48 and 180 pixels.');
  if (typeof v.accentColor !== 'string' || !/^#[a-f\d]{6}$/i.test(v.accentColor)) invalid('Choose a valid accent color.');
  for (const key of ['showNames', 'showFloor', 'transparent'] as const) {
    if (typeof v[key] !== 'boolean') invalid(`The ${key} setting must be on or off.`);
  }
  const labels: Record<DanceTrigger, string> = { reward: 'Channel point', bits: 'Bits', sub: 'New subscription', resub: 'Resub announcement', gift: 'Gift subscription' };
  for (const key of DANCE_TRIGGERS) {
    if (typeof v.triggers?.[key]?.enabled !== 'boolean') invalid(`${labels[key]} trigger must be on or off.`);
    if (!integer(v.triggers[key].durationSeconds, 1, MAX_DANCE_SECONDS)) invalid(`${labels[key]} duration must be a whole number between 1 and 600 seconds.`);
  }
  const triggers = {} as DancefloorConfig['triggers'];
  for (const key of DANCE_TRIGGERS) {
    const rule = v.triggers[key];
    triggers[key] = { enabled: rule.enabled, durationSeconds: rule.durationSeconds };
    if (rule.variants === undefined) continue;
    if (!Array.isArray(rule.variants) || rule.variants.length > MAX_TRIGGER_VARIANTS || (rule.enabled && !rule.variants.length)) invalid(`${labels[key]} needs between 1 and ${MAX_TRIGGER_VARIANTS} variants when enabled.`);
    const conditions = new Set<string>();
    triggers[key].variants = rule.variants.map((variant, index) => {
      const label = `${labels[key]} variant ${index + 1}`;
      if (!variant || !integer(variant.durationSeconds, 1, MAX_DANCE_SECONDS)) invalid(`${label} duration must be a whole number between 1 and 600 seconds.`);
      const next: DancefloorVariant = { durationSeconds: variant.durationSeconds };
      if (key === 'reward') {
        if (typeof variant.rewardId !== 'string' || variant.rewardId.length > 100 || (rule.enabled && !variant.rewardId.trim())) invalid(`${label}: select an existing channel point reward.`);
        next.rewardId = variant.rewardId!.trim();
      }
      if (key === 'bits') {
        if (!integer(variant.minimumBits!, 1, 1000000)) invalid(`${label}: minimum Bits must be a whole number between 1 and 1,000,000.`);
        next.minimumBits = variant.minimumBits;
      }
      if (key === 'sub' || key === 'resub' || key === 'gift') {
        if (!['any', '1000', '2000', '3000'].includes(variant.tier ?? 'any')) invalid(`${label}: choose a valid subscription tier.`);
        next.tier = variant.tier ?? 'any';
      }
      if (key === 'gift') {
        if (!integer(variant.minimumGifts ?? 1, 1, 1000000)) invalid(`${label}: minimum gifts must be a whole number between 1 and 1,000,000.`);
        next.minimumGifts = variant.minimumGifts ?? 1;
      }
      const condition = JSON.stringify({ rewardId: next.rewardId, minimumBits: next.minimumBits, tier: next.tier, minimumGifts: next.minimumGifts });
      if (conditions.has(condition)) invalid(`${labels[key]} has duplicate variant conditions. Give each variant a different reward, threshold, or tier.`);
      conditions.add(condition);
      return next;
    });
    triggers[key].durationSeconds = triggers[key].variants![0]?.durationSeconds ?? rule.durationSeconds;
  }
  const firstReward = triggers.reward.variants?.[0]?.rewardId ?? v.rewardId;
  if (triggers.reward.enabled && !triggers.reward.variants && !firstReward.trim()) invalid('Select an existing channel point reward, or turn off the channel point trigger.');
  return {
    rewardId: firstReward, minimumBits: triggers.bits.variants?.[0]?.minimumBits ?? v.minimumBits, maxDancers: v.maxDancers,
    dancerSize: v.dancerSize, showNames: v.showNames, showFloor: v.showFloor,
    transparent: v.transparent, accentColor: v.accentColor.toLowerCase(), triggers,
  };
}

export function dancerSeed(id: string): number {
  return Array.from(id).reduce((hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0, 7);
}
export function dancefloorOverlayUrl(channel: string): string {
  const url = new URL(window.location.href);
  url.pathname = url.pathname.replace(/\/dancefloor(?:\/.*)?$/, `/dancefloor/${encodeURIComponent(channel)}`);
  url.search = ''; url.hash = '';
  return url.toString();
}
