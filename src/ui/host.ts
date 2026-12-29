import type { Book } from "../core/book.ts";
import type { Flags, Line, Preferences, Profile } from "../core/model.ts";

export interface Host {
  book: Book;
  readerId?: string;
  settings: () => Preferences;
  configure: (patch: Partial<Preferences>) => void;
  flags: () => Flags;
  copy: (text: string) => Promise<void>;
  navigate: (line: Line) => void;
  hover: (line?: Line) => void;
  close: () => void;
  saveProfile: (profile: Profile, secret: string, clear: boolean) => Promise<void>;
  removeProfile: (profile: Profile) => Promise<void>;
  testProfile: (profile: Profile, secret: string, clear: boolean) => Promise<string>;
  hasSecret: (profile: Profile) => boolean;
  uid: () => string;
  demo?: boolean;
  openProviderSettings?: () => void;
}
