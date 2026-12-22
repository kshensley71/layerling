import type { LylFileHandle } from "@/lib/lylFileAccess";

/**
 * Native desktop bridge exposed by apps/desktop/preload.cjs when running inside
 * the self-contained Electron AppImage. Absent in ordinary browsers.
 */
export interface DesktopBackupFolderInfo {
  readonly path: string;
  readonly name: string;
}

export interface DesktopBackupStat {
  readonly exists: boolean;
  readonly size?: number;
  readonly lastModified?: number;
}

export interface DesktopBackupReadResult {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  readonly bytes: Uint8Array;
}

export type DesktopPickBackupResult =
  | { readonly status: "unavailable" | "cancelled" }
  | { readonly status: "picked"; readonly file: LylFileHandle };

export interface DesktopSlicerDetection {
  readonly id: string;
  readonly name: string;
  readonly found: boolean;
  readonly source: "custom" | "binary" | "appimage" | "flatpak" | "none";
  readonly displayPath: string;
}

export type DesktopLaunchSlicerResult =
  | { readonly ok: true; readonly slicerName: string; readonly filePath: string; readonly displayPath: string }
  | { readonly ok: false; readonly code: "not-found" | "launch-failed"; readonly slicerName?: string; readonly error: string };

export interface DesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  showSaveFilePicker(options?: Record<string, unknown>): Promise<LylFileHandle>;
  showOpenFilePicker(options?: Record<string, unknown>): Promise<LylFileHandle[]>;
  onOpenFiles(listener: (handles: LylFileHandle[]) => void): () => void;
  openExternal?(url: string): Promise<void>;
  getBackupFolder?(): Promise<DesktopBackupFolderInfo | null>;
  chooseBackupFolder?(options?: { suggestedName?: string }): Promise<DesktopBackupFolderInfo | null>;
  forgetBackupFolder?(): Promise<void>;
  listBackupFolder?(): Promise<string[]>;
  statBackupFile?(fileName: string): Promise<DesktopBackupStat>;
  readBackupFile?(fileName: string): Promise<DesktopBackupReadResult>;
  writeBackupFile?(fileName: string, bytes: Uint8Array): Promise<{ size: number; lastModified: number }>;
  removeBackupFile?(fileName: string): Promise<void>;
  pickBackupFile?(): Promise<DesktopPickBackupResult>;
  detectSlicers?(customPaths?: Record<string, string>): Promise<DesktopSlicerDetection[]>;
  browseSlicerExecutable?(options?: { slicerId?: string; currentPath?: string }): Promise<string | null>;
  syncSlicerMenu?(enabledIds: string[]): Promise<void>;
  launchSlicer?(payload: { slicerId: string; customPath?: string; fileName: string; bytes: Uint8Array }): Promise<DesktopLaunchSlicerResult>;
  onSendToSlicer?(listener: (slicerId: string) => void): () => void;
}

interface DesktopWindow {
  desktop3DBuilder?: DesktopBridge;
}

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as DesktopWindow).desktop3DBuilder;
  return bridge && bridge.isDesktop === true ? bridge : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}
