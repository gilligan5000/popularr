import type { ChartData, ChartDefinition, ChartProvider } from './types.js';
import { httpJson } from '../util/http.js';

/**
 * Apple Music "Top Songs" via Apple's public marketing RSS JSON feed.
 * Included mainly to demonstrate that non-Billboard list providers plug into the same system.
 */
interface AppleFeed {
  feed: {
    title: string;
    updated?: string;
    results: Array<{ artistName: string; name: string; artworkUrl100?: string }>;
  };
}

const COUNTRIES: Record<string, string> = {
  us: 'United States', gb: 'United Kingdom', ca: 'Canada', au: 'Australia', de: 'Germany',
  fr: 'France', nl: 'Netherlands', se: 'Sweden', jp: 'Japan', br: 'Brazil', mx: 'Mexico',
};

export function parseAppleFeed(json: AppleFeed, country: string): ChartData {
  const updated = json.feed.updated ? new Date(json.feed.updated) : new Date();
  const date = Number.isNaN(updated.getTime()) ? new Date() : updated;
  return {
    name: `Apple Music Top Songs (${COUNTRIES[country] ?? country.toUpperCase()})`,
    chartDate: date.toISOString().slice(0, 10),
    entries: json.feed.results.map((r, i) => ({
      rank: i + 1,
      artist: r.artistName,
      title: r.name,
      imageUrl: r.artworkUrl100?.replace('100x100bb', '300x300bb'),
    })),
  };
}

export class AppleMusicProvider implements ChartProvider {
  id = 'apple';
  name = 'Apple Music';
  description = 'Daily Apple Music "Top Songs" chart per country (public RSS feed).';
  allowCustomKey = true;
  customKeyHint = 'Two-letter country code, e.g. "us" or "gb"';

  async listCharts(): Promise<ChartDefinition[]> {
    return Object.entries(COUNTRIES).map(([key, name]) => ({
      key,
      name: `Top Songs - ${name}`,
      category: 'Apple Music Top Songs',
    }));
  }

  async fetchChart(key: string): Promise<ChartData> {
    if (!/^[a-z]{2}$/.test(key)) throw new Error('Invalid country code');
    const json = await httpJson<AppleFeed>(
      `https://rss.marketingtools.apple.com/api/v2/${key}/music/most-played/100/songs.json`,
    );
    return parseAppleFeed(json, key);
  }
}
