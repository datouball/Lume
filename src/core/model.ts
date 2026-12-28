export type Rect = [number, number, number, number];
export interface Position {
  pageIndex: number;
  rects: Rect[];
  nextPageRects?: Rect[];
}

export interface Passage {
  text: string;
  position: Position;
  sortIndex: string;
  pageLabel: string;
  // If character geometry was unavailable, don't invent a per-sentence position.
  grouped?: boolean;
  part?: number;
}
export type FreeService = "google" | "googleapi" | "bing" | "cnki";
export type ServiceID = FreeService | `ai:${string}`;
export const names: Record<FreeService, string> = {
  google: "Google",
  googleapi: "Google API",
  bing: "Bing",
  cnki: "CNKI",
};
export const LUME_ID = "lume-reader@lume.local";

export interface Profile {
  id: `ai:${string}`;
  name: string;
  base: string;
  model: string;
  temperature: number;
  seconds: number;
}
export type Theme = "paper" | "white" | "night";
export type Face = "serif" | "sans" | "kai";
export interface Preferences {
  theme: Theme;
  font: Face;
  size: number;
  leading: number;
  width: number;
  engine: ServiceID;
  profiles: Profile[];
  autoComment: boolean;
  autoSelect: boolean;
}
export function defaults(): Preferences {
  return {
    theme: "paper",
    font: "serif",
    size: 18,
    leading: 1.85,
    width: 0, // Fit the reading area until the divider is dragged.
    engine: "bing",
    profiles: [],
    autoComment: true,
    autoSelect: true,
  };
}
export function serviceName(settings: Preferences, id: ServiceID = settings.engine): string {
  return (
    settings.profiles.find((p) => p.id === id)?.name ?? names[id as FreeService] ?? "自定义 AI"
  );
}

export interface Term {
  source: string;
  target: string;
  keep: boolean;
}
export interface Result {
  translation: string;
  warning?: string;
}
export interface Line extends Passage {
  id: string;
  translation: string;
  service: ServiceID;
  termsKey: string;
  edited?: boolean;
  warning?: string;
}
export interface Link {
  key: string;
  ids: string[];
  // Exact prefix last written by Lume. Never infer ownership by language.
  written: string;
  source: string;
}
export interface Paper {
  version: 1;
  lines: Line[];
  terms: Term[];
  links: Link[];
  lastId?: string;
}
export function blank(): Paper {
  return { version: 1, lines: [], terms: [], links: [] };
}
export interface Request {
  source: string;
  terms: Term[];
  service: ServiceID;
  profile?: Profile;
}
export type Provider = (request: Request) => Promise<Result>;
export interface PaperStore {
  load(key: string): Promise<Paper>;
  save(key: string, paper: Paper): Promise<void>;
}
export interface Flags {
  auto: boolean;
  comment: boolean;
  provider: boolean;
}
export interface NativeNotes {
  create(line: Passage, comment: string): Promise<string>;
  replace(link: Link, next: string): Promise<"updated" | "missing" | "changed">;
}
export class Notice extends Error {}
export function message(e: unknown): string {
  return e instanceof Notice ? e.message : "操作未完成，请重试。";
}
