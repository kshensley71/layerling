// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppFooter } from "@/components/AppFooter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  window.localStorage.clear();
  vi.useRealTimers();
});

describe("AppFooter without Donate option or support notification", () => {
  it("renders neither the Donate link nor the support nudge in dashboard and editor variants", () => {
    vi.useFakeTimers();
    // Simulate a returning visitor whose support nudge would otherwise be overdue.
    window.localStorage.setItem("layerling.supportNudgeAnswered", String(Date.now() - 30 * 24 * 60 * 60 * 1000));

    for (const variant of ["dashboard", "editor"] as const) {
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      act(() => {
        root!.render(createElement(AppFooter, { variant, version: "1.0.0", updateInfo: null }));
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });

      expect(container.querySelector(".dashboard-legal-sponsor")).toBeNull();
      expect(container.querySelector(".support-nudge")).toBeNull();
      expect(container.textContent).not.toMatch(/Donate|Enjoying 3D Craftsman/i);

      act(() => root?.unmount());
      root = null;
      container.remove();
    }
  });
});
