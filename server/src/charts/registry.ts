import type { ChartProvider } from './types.js';
import { BillboardProvider } from './billboard.js';
import { AppleMusicProvider } from './apple.js';
import { RollingStoneProvider } from './rollingstone.js';
import { PitchforkProvider } from './pitchfork.js';
import { GrammyProvider } from './grammy.js';

/** Register new list providers here. */
const providers = new Map<string, ChartProvider>();

export function registerProvider(p: ChartProvider): void {
  providers.set(p.id, p);
}

export function getProvider(id: string): ChartProvider {
  const p = providers.get(id);
  if (!p) throw new Error(`Unknown chart provider "${id}"`);
  return p;
}

export function listProviders(): ChartProvider[] {
  return [...providers.values()];
}

registerProvider(new BillboardProvider());
registerProvider(new AppleMusicProvider());
registerProvider(new RollingStoneProvider());
registerProvider(new PitchforkProvider());
registerProvider(new GrammyProvider());
