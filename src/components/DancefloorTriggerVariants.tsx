import { dancefloorVariants, MAX_DANCE_SECONDS, MAX_TRIGGER_VARIANTS, type DancefloorConfig, type DancefloorVariant, type DanceTrigger } from '../lib/dancefloor';

interface Reward { id: string; title: string; is_enabled: boolean }
const TIERS = [['any', 'Any tier'], ['1000', 'Tier 1 / Prime'], ['2000', 'Tier 2'], ['3000', 'Tier 3']] as const;
export function DancefloorTriggerVariants({ config, trigger, rewards, onChange }: {
  config: DancefloorConfig; trigger: DanceTrigger; rewards: Reward[]; onChange: (variants: DancefloorVariant[]) => void;
}) {
  const variants = dancefloorVariants(config, trigger);
  const isSubscription = trigger === 'sub' || trigger === 'resub';
  const unusedTier = TIERS.find(([tier]) => !variants.some(v => v.tier === tier));
  const edit = (index: number, patch: Partial<DancefloorVariant>) => onChange(variants.map((v, i) => i === index ? { ...v, ...patch } : v));
  const add = () => {
    const next: DancefloorVariant = { durationSeconds: 60 };
    if (trigger === 'reward') next.rewardId = rewards.find(r => r.is_enabled && !variants.some(v => v.rewardId === r.id))?.id ?? '';
    if (trigger === 'bits') {
      const used = new Set(variants.map(v => v.minimumBits));
      let threshold = Math.min(1000000, Math.max(10, ...variants.map(v => v.minimumBits ?? 100)) * 10);
      while (used.has(threshold) && threshold > 1) threshold--;
      next.minimumBits = threshold;
    }
    if (trigger === 'gift') {
      next.tier = 'any';
      next.minimumGifts = Math.min(1000000, Math.max(0, ...variants.map(v => v.minimumGifts ?? 1)) + 1);
    }
    if (isSubscription) next.tier = unusedTier?.[0] ?? 'any';
    onChange([...variants, next]);
  };
  return <div className="dance-variants">
    {variants.map((variant, index) => <div className="dance-variant" key={index}>
      {trigger === 'reward' && <label>Existing reward<select aria-label={`Reward variant ${index + 1}`} value={variant.rewardId ?? ''} onChange={e => edit(index, { rewardId: e.target.value })}>
        <option value="">Select a reward</option>
        {variant.rewardId && !rewards.some(r => r.id === variant.rewardId) && <option value={variant.rewardId}>Saved reward (unavailable)</option>}
        {rewards.map(r => <option key={r.id} value={r.id} disabled={!r.is_enabled}>{r.title}{r.is_enabled ? '' : ' (disabled)'}</option>)}
      </select></label>}
      {trigger === 'bits' && <label>At least Bits<input aria-label={`Bits variant ${index + 1} minimum`} type="number" min="1" max="1000000" value={variant.minimumBits ?? 100} onChange={e => edit(index, { minimumBits: Number(e.target.value) })}/></label>}
      {trigger === 'gift' && <label>At least gifts<input aria-label={`Gift variant ${index + 1} minimum`} type="number" min="1" max="1000000" value={variant.minimumGifts ?? 1} onChange={e => edit(index, { minimumGifts: Number(e.target.value) })}/></label>}
      {(isSubscription || trigger === 'gift') && <label>Subscription tier<select aria-label={`${trigger} variant ${index + 1} tier`} value={variant.tier ?? 'any'} onChange={e => edit(index, { tier: e.target.value as DancefloorVariant['tier'] })}>{TIERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      <label>Dance seconds<input aria-label={`${trigger} variant ${index + 1} duration in seconds`} type="number" min="1" max={MAX_DANCE_SECONDS} value={variant.durationSeconds} onChange={e => edit(index, { durationSeconds: Number(e.target.value) })}/></label>
      <button type="button" aria-label={`Remove ${trigger} variant ${index + 1}`} disabled={variants.length <= 1} onClick={() => onChange(variants.filter((_, i) => i !== index))}>Remove</button>
    </div>)}
    <div><button type="button" disabled={variants.length >= MAX_TRIGGER_VARIANTS || (isSubscription && !unusedTier)} onClick={add}>+ Add variant</button></div>
    <p className="dance-variant-help">{trigger === 'bits' ? 'Per cheer: only the highest matching Bits threshold applies. Amounts do not accumulate.' : trigger === 'gift' ? 'One duration per gift batch. The highest matching gift count wins; an exact tier wins a tie.' : isSubscription ? 'An exact tier overrides Any tier. One duration per subscription event.' : 'Each selected reward grants its own duration.'}</p>
  </div>;
}
