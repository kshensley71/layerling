// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppFooter } from "@/components/AppFooter";
import { DashboardWelcome } from "@/components/DashboardWelcome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("lean launch page layout and attribution", () => {
  it("renders DashboardWelcome collapsed on start and allows expanding on toggle", () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root!.render(createElement(DashboardWelcome, { onHide: () => undefined }));
    });

    const details = container.querySelector("details.dashboard-welcome") as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(container.querySelector(".dashboard-welcome-summary-title")?.textContent).toBe("Welcome to 3D Craftsman");

    act(() => {
      details!.open = true;
      details!.dispatchEvent(new Event("toggle"));
    });
    expect(details!.open).toBe(true);
  });

  it("includes the Layerling open-source fork attribution and updated footer links", () => {
    for (const variant of ["dashboard", "editor"] as const) {
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);

      act(() => {
        root!.render(createElement(AppFooter, { variant, version: "1.210.0", updateInfo: null }));
      });

      const anchors = Array.from(container.querySelectorAll("a"));
      expect(anchors.some((a) => /facebook/i.test(a.textContent ?? "") || /facebook\.com/i.test(a.href))).toBe(false);
      const githubAnchor = anchors.find((a) => a.textContent?.trim() === "GitHub");
      expect(githubAnchor?.getAttribute("href")).toBe("https://github.com/kshensley71");

      if (variant === "dashboard") {
        const disclaimer = container.querySelector(".dashboard-trademark")?.textContent ?? "";
        expect(disclaimer).toContain("3D Craftsman is a fork of the open source project Layerling.");
      }

      act(() => root?.unmount());
      root = null;
      container.remove();
    }
  });

  it("omits version-check and announcement boxes from page.tsx and places DashboardWelcome at the bottom", () => {
    const pageSource = readFileSync(path.resolve(__dirname, "../../apps/web/src/app/page.tsx"), "utf8");
    expect(pageSource).not.toContain("dashboard-update-notice");
    expect(pageSource).not.toContain("AnnouncementCard");
    expect(pageSource).not.toContain("useAppUpdate");
    expect(pageSource).not.toContain("useAnnouncements");
    const designsEnd = pageSource.indexOf("</section>\n        {welcome.hidden === false");
    const welcomePos = pageSource.indexOf("<DashboardWelcome open={welcomeReopened}");
    const footerPos = pageSource.indexOf("<AppFooter version={LYL_CREATED_WITH_VERSION} updateInfo={null}");
    expect(designsEnd).toBeGreaterThan(-1);
    expect(welcomePos).toBeGreaterThan(designsEnd);
    expect(footerPos).toBeGreaterThan(welcomePos);
  });
});
