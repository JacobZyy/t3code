import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../test/render";
import {
  SidebarFooter,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const cloud = vi.hoisted(() => ({
  configured: vi.fn(() => false),
  auth: vi.fn(() => ({ isLoaded: true, isSignedIn: false })),
  openSignIn: vi.fn(),
}));
vi.mock(import("../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: cloud.configured,
}));
vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useAuth: cloud.auth as never,
  useClerk: (() => ({ status: "ready", openSignIn: cloud.openSignIn })) as never,
  UserButton: (() => <button type="button">Account</button>) as never,
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

vi.mock(import("./assistant/AssistantSidebar"), () => ({ AssistantSidebar: () => <div /> }));

import { AppSidebarLayout } from "./AppSidebarLayout";

function NavigationLayout() {
  return (
    <AppSidebarLayout>
      <SidebarInset>
        <WorkspacePageHeader>
          <span>Page title</span>
        </WorkspacePageHeader>
      </SidebarInset>
    </AppSidebarLayout>
  );
}

describe("board navigation", () => {
  it("keeps the rail in place and preserves the Home sidebar's width and collapse state", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<NavigationLayout />, { router: "/home" });
    expect(
      Array.from(screen.container.querySelectorAll("[data-testid^='nav-rail-']"), (item) =>
        item.getAttribute("data-testid"),
      ),
    ).toEqual([
      "nav-rail-assistant",
      "nav-rail-jtao",
      "nav-rail-bugs",
      "nav-rail-home",
      "nav-rail-usage",
      "nav-rail-settings",
    ]);
    const settings = screen.getByTestId("nav-rail-settings");
    expect(settings.element().querySelector(".bg-warning")).toBeNull();
    expect(cloud.auth).not.toHaveBeenCalled();
    const home = screen.getByTestId("nav-rail-home");
    const workItems = screen.getByTestId("nav-rail-jtao");
    const bugs = screen.getByTestId("nav-rail-bugs");
    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" });
    const main = screen.getByRole("main");
    const homeWidth = main.element().getBoundingClientRect().left;
    const { x, y } = home.element().getBoundingClientRect();
    expect(homeWidth).toBeGreaterThan(48);

    await workItems.click();
    await expect.element(workItems).toHaveAttribute("aria-pressed", "true");
    const filters = screen.getByTestId("jtao-sidebar");
    await expect.element(filters).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.container.querySelector('[data-sidebar="rail"]')).toBeNull();
    expect(home.element().getBoundingClientRect()).toMatchObject({ x, y });
    expect(main.element().getBoundingClientRect().left).toBeGreaterThan(48);
    await toggle.click();
    await expect.element(filters).not.toBeVisible();
    await expect.element(settings).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Local Mode" })).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    expect(home.element().getBoundingClientRect()).toMatchObject({ x, y });
    expect(main.element().getBoundingClientRect().left).toBe(48);
    const title = screen.getByText("Page title");
    const boardTitleLeft = title.element().getBoundingClientRect().left;
    const assistant = screen.getByTestId("nav-rail-assistant");
    await assistant.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect.element(assistant).toBeVisible();
    expect(main.element().getBoundingClientRect().left).toBe(48);
    expect(title.element().getBoundingClientRect().left).toBe(boardTitleLeft);
    await act(() => screen.router!.navigate({ to: "/workflows" }));
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await assistant.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await act(() => screen.router!.navigate({ to: "/home" }));
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    expect(main.element().getBoundingClientRect().left).toBe(homeWidth);
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");

    await act(() => screen.router!.navigate({ to: "/jtao", search: { mode: "bugs" } }));
    await expect.element(bugs).toHaveAttribute("aria-pressed", "true");
    const stories = screen.getByTestId("jtao-bug-story-sidebar");
    await expect.element(stories).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    expect(main.element().getBoundingClientRect().left).toBeGreaterThan(48);
    await userEvent.keyboard("{Control>}b{/Control}");
    await expect.element(stories).not.toBeVisible();
    expect(home.element().getBoundingClientRect()).toMatchObject({ x, y });
    expect(main.element().getBoundingClientRect().left).toBe(48);
    expect(title.element().getBoundingClientRect().left).toBe(boardTitleLeft);
    await toggle.click();
    await expect.element(stories).toBeVisible();
    await workItems.click();
    await expect.element(filters).not.toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.keyboard("{Control>}b{/Control}");
    await expect.element(filters).toBeVisible();
    await home.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
  });

  it("keeps the sync badge with the signed-out prompt and the signed-in account", async () => {
    await page.viewport(1280, 800);
    cloud.configured.mockReturnValue(true);
    using _reset = {
      [Symbol.dispose]() {
        cloud.configured.mockReset();
        cloud.auth.mockReset();
        cloud.openSignIn.mockReset();
      },
    };
    {
      await using screen = await render(<NavigationLayout />);
      const signIn = screen.getByRole("button", { name: "Sign in to T3 Connect" });
      await signIn.click();
      expect(cloud.openSignIn).toHaveBeenCalledOnce();
      await expect.element(screen.getByRole("status", { name: /jtao/i })).toBeVisible();
    }
    cloud.auth.mockReturnValue({ isLoaded: true, isSignedIn: true });
    await using screen = await render(<NavigationLayout />);
    await expect.element(screen.getByRole("button", { name: "Account" })).toBeVisible();
    await expect.element(screen.getByRole("status", { name: /jtao/i })).toBeVisible();
  });

  it("closes the mobile navigation sheet after switching and lets each view reopen it", async () => {
    await page.viewport(375, 800);
    await using screen = await render(<NavigationLayout />);
    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" });
    const title = screen.getByText("Page title");
    for (const [mode, href] of [
      ["bugs", "/jtao?mode=bugs"],
      ["jtao", "/jtao"],
      ["home", "/home"],
    ]) {
      await expect.element(toggle).toBeVisible();
      expect(title.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
        toggle.element().getBoundingClientRect().right,
      );
      await toggle.click();
      const sheet = page.getByRole("dialog");
      await sheet.getByTestId(`nav-rail-${mode}`).click();
      await expect.element(sheet).not.toBeInTheDocument();
      expect(screen.router!.state.location.href).toBe(href);
      expect(screen.getByRole("main").element().getBoundingClientRect().left).toBe(0);
      if (mode === "jtao") {
        await toggle.click();
        await sheet.getByRole("button", { name: /^Running/ }).click();
        await expect.element(sheet).not.toBeInTheDocument();
        expect(screen.router!.state.location.search).toEqual({ filter: "running" });
      }
    }
    await page.viewport(375, 320);
    await toggle.click();
    const sheet = page.getByRole("dialog");
    await expect.element(sheet.getByRole("status", { name: /jtao/i })).toBeVisible();
    await sheet.getByRole("button", { name: "Local Mode" }).click();
    await expect.element(sheet).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Providers" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Connections" }).click();
    await expect.element(sheet).not.toBeInTheDocument();
    expect(screen.router!.state.location.href).toBe("/settings/connections");
  });
});

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-0 w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar-control] [data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});
