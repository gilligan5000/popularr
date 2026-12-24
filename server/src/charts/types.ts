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

export interface ChartDefinition {
  key: string;
  name: string;
  category: string;
  description?: string;
}

export interface ChartProvider {
  id: string;
  name: string;
  description: string;
  /** Free-form key entry allowed (e.g. any Billboard chart slug). */
  allowCustomKey: boolean;
  customKeyHint?: string;
  listCharts(): Promise<ChartDefinition[]>;
  fetchChart(key: string): Promise<ChartData>;
}
