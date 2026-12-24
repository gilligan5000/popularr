/**
 * Chart provider contract. Any list source (Billboard, Apple Music, a custom URL, ...) implements this
 * interface and registers itself in ./registry.ts. Charts are tracked by (provider id, chart key).
 */
export interface ChartEntry {
  rank: number;
  artist: string;
  title: string;
  imageUrl?: string;
  lastWeek?: number | null;
  peak?: number | null;
  weeksOnChart?: number | null;
}

export interface ChartData {
  /** Name as published by the provider. */
  name: string;
  /** Chart issue date (YYYY-MM-DD). Providers without issue dates use the fetch date. */
  chartDate: string;
  entries: ChartEntry[];
}

/**
 * How often a list changes. "weekly"/"daily" charts are regular charts; "rolling" lists gain new items
 * now and then (e.g. a feed of picks); "yearly" lists are published once a year (award nominees,
 * best-of-the-year lists); "fixed" lists are one-off rankings that rarely if ever change.
 */
export type ChartKind = 'daily' | 'weekly' | 'rolling' | 'yearly' | 'fixed';

export interface ChartDefinition {
  key: string;
  name: string;
  category: string;
  description?: string;
  kind?: ChartKind;
  /** False when the site does not rank the list; entries then keep page order. Default true. */
  ranked?: boolean;
  /** Refresh interval used when the chart is added without one (hours). */
  defaultRefreshHours?: number;
}

export interface ChartProvider {
  id: string;
  name: string;
  description: string;
  /** Free-form key entry allowed (e.g. any Billboard chart slug). */
  allowCustomKey: boolean;
  customKeyHint?: string;
  listCharts(): Promise<ChartDefinition[]>;
  /** List type and ranking for a chart key, when it differs from a regular weekly chart. */
  chartMeta?(key: string): Pick<ChartDefinition, 'kind' | 'ranked'> | undefined;
  fetchChart(key: string): Promise<ChartData>;
}
