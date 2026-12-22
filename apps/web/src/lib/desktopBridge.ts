import type { LylFileHandle } from "@/lib/lylFileAccess";

/**
 * Native desktop bridge exposed by apps/desktop/preload.cjs when running inside
 * the self-contained Electron AppImage. Absent in ordinary browsers.
 */
export interface DesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  showSaveFilePicker(options?: Record<string, unknown>): Promise<LylFileHandle>;
  showOpenFilePicker(options?: Record<string, unknown>): Promise<LylFileHandle[]>;
  onOpenFiles(listener: (handles: LylFileHandle[]) => void): () => void;
  openExternal?(url: string): Promise<void>;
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
