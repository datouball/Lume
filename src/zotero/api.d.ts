import type { Bridge } from "../core/services.ts";
import type { Position, Rect } from "../core/model.ts";
import type { Pages } from "../core/text.ts";

export interface ZItem {
  id: number;
  key: string;
  libraryID: number;
  parentID: number;
  getField(field: string): string | number | false;
  attachmentFilename?: string;
  deleted?: boolean;
  isAnnotation(): boolean;
  isEditable(): boolean;
  isPDFAttachment(): boolean;
  getAnnotations(): ZItem[];
  annotationIsExternal?: boolean;
  annotationText: string;
  annotationComment: string;
  annotationType: string;
  annotationPosition: string;
  annotationPageLabel: string;
  annotationSortIndex: string;
  saveTx(options?: Record<string, unknown>): Promise<unknown>;
}
export interface ReaderView {
  _pdfPages: Pages;
  _selectionRanges?: (PopupData & { collapsed?: boolean })[];
  _iframe?: HTMLElement;
  getClientRectForPopup?(position: Position): Rect;
  _highlightedPosition?: Position | null;
  _render?(): void;
  _iframeWindow?: Window;
}
export interface Reader {
  type: string;
  itemID: number;
  tabID?: string;
  _instanceID: string;
  _initPromise?: Promise<void>;
  _isUninitialized?: boolean;
  _iframe: HTMLElement;
  _iframeWindow: Window;
  _internalReader?: {
    _primaryView?: ReaderView;
    _secondaryView?: ReaderView;
    _lastView?: ReaderView;
    _state?: { readOnly?: boolean };
  };
  navigate(loc: { position?: Position; pageIndex?: number }): Promise<void>;
}
export interface PopupData {
  text: string;
  position: Position;
  sortIndex: string;
  pageLabel?: string;
}
export interface ReaderEvent {
  reader: Reader;
  doc: Document;
  params: { annotation?: PopupData };
  append: (el: Element | { label: string; onCommand: () => void }) => void;
}
export type ReaderHandler = (ev: ReaderEvent) => void;
export type Extra = Record<
  string,
  { instanceID?: string; libraryID?: number; key?: string; skipAutoSync?: boolean; lume?: boolean }
>;
interface Login {
  username: string;
  password: string;
}
interface SQLiteRow {
  getResultByName(name: string): unknown;
}
export interface SQLite {
  execute(sql: string, params?: Record<string, string>): Promise<SQLiteRow[]>;
  close(): Promise<void>;
}

declare global {
  const Zotero: {
    initializationPromise: Promise<void>;
    uiReadyPromise: Promise<void>;
    version: string;
    locale?: string;
    Profile: { dir: string };
    getMainWindow(): Window & typeof globalThis;
    debug(s: string): void;
    logError(e: unknown): void;
    Reader: {
      _readers: Reader[];
      registerEventListener(name: string, fn: ReaderHandler, id: string): void;
      unregisterEventListener(name: string, fn: ReaderHandler): void;
    };
    Prefs: {
      get(key: string): unknown;
      set(key: string, v: string | boolean | number): void;
      registerObserver(key: string, fn: () => void): string;
      unregisterObserver(id: string): void;
    };
    Notifier: {
      registerObserver(
        target: {
          notify: (event: string, type: string, ids: (string | number)[], extra: Extra) => void;
        },
        types: string[],
        name: string,
      ): string;
      unregisterObserver(id: string): void;
    };
    PDFTranslate?: { api?: { translate: Bridge } };
    DataObjectUtilities: { generateKey(): string };
    PreferencePanes?: { pluginPanes: { id: string; pluginID: string }[] };
    Utilities: { Internal: { openPreferences(pane?: string): void } };
    Items: {
      get(id: number): ZItem | undefined;
      getByLibraryAndKey(library: number, key: string): ZItem | undefined;
    };
    Annotations: {
      saveFromJSON(
        parent: ZItem,
        json: Record<string, unknown>,
        options?: Record<string, unknown>,
      ): Promise<ZItem>;
    };
  };
  const ChromeUtils: {
    importESModule(uri: string): {
      Sqlite: { openConnection(options: { path: string }): Promise<SQLite> };
    };
  };
  const Services: {
    logins: {
      findLogins(origin: string, form: null, realm: string): Login[];
      addLoginAsync(login: Login): Promise<unknown>;
      modifyLogin(login: Login, next: Login): void;
      removeLogin(login: Login): void;
    };
  };
  const Components: {
    Constructor: new (
      name: string,
      iface: unknown,
      init: string,
    ) => new (...args: unknown[]) => Login;
    interfaces: Record<string, unknown>;
    classes: Record<string, { getService(iface: unknown): { copyString(text: string): void } }>;
    utils: { cloneInto<T>(value: T, scope: Window): T };
  };
  const PathUtils: { join(...parts: string[]): string };
}
