import { RegistryProvider } from "@effect/atom-react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarNavigationSettings } from "./SidebarNavigationSettings";

import { AppNavigationRail } from "../sidebar/AppNavigationRail";
import { SidebarProvider } from "../ui/sidebar";

import { environmentSummaries, hasMcpFailuresAtom } from "../../state/presentation";

const STORAGE_KEY = "t3code.hiddenNavigationEntries";

function withCleanHiddenEntries(): Disposable {
  localStorage.removeItem(STORAGE_KEY);
  return {
    [Symbol.dispose]() {
      localStorage.removeItem(STORAGE_KEY);
    },
  };
}

describe("SidebarNavigationSettings", () => {
  it("toggles entries from the menu and resets hidden entries", async () => {
    using _cleanup = withCleanHiddenEntries();
    await page.viewport(900, 600);
    await using screen = await render(
      <RegistryProvider
        initialValues={[
          [environmentSummaries.issuesSupportedAtom, true],
          [environmentSummaries.pullRequestsSupportedAtom, true],
          [hasMcpFailuresAtom, true],
        ]}
      >
        <SidebarProvider>
          <AppNavigationRail mode="home" />
          <SidebarNavigationSettings />
        </SidebarProvider>
      </RegistryProvider>,
    );
    const issues = screen.getByTestId("nav-rail-issues");
    await expect.element(issues).toBeVisible();
    await expect.element(screen.getByTestId("nav-rail-pull-requests")).toBeVisible();

    const trigger = screen.getByRole("button", { name: "Navigation entries: 3 of 3 on" });
    await expect.element(trigger).toBeVisible();
    await userEvent.click(trigger);

    const issuesItem = page.getByRole("menuitemcheckbox", { name: "Issues" });
    await expect.element(issuesItem).toHaveAttribute("aria-checked", "true");
    await userEvent.click(issuesItem);
    await expect.element(issuesItem).toHaveAttribute("aria-checked", "false");

    await expect
      .element(screen.getByRole("button", { name: "Navigation entries: 2 of 3 on" }))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(issues).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("nav-rail-settings")).toBeVisible();
    expect(
      screen.getByTestId("nav-rail-settings").element().querySelector(".bg-warning"),
    ).not.toBeNull();
    const resetButton = screen.getByRole("button", { name: "Show all navigation entries" });
    await expect.element(resetButton).toBeVisible();
    await userEvent.click(resetButton);
    await expect.element(issues).toBeVisible();

    await expect
      .element(screen.getByRole("button", { name: "Navigation entries: 3 of 3 on" }))
      .toBeVisible();
    await expect.element(resetButton).not.toBeInTheDocument();
  });
});
