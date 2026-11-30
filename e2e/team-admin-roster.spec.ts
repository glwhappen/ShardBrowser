import { expect, test } from "@playwright/test";
import { openApp } from "./support/app";
import { ADMIN_INVITE, ADMIN_TEAM, dialog, joinTeam, memberRow, menu, openTeamPage, rowMenu, server, toast } from "./support/team";

type MockMember = { id: string; active: boolean; epoch: number; last_seen_at: number | null };

type MockWindow = {
  __TAURI_INTERNALS__: { invoke: (command: string, ...args: unknown[]) => Promise<unknown> };
  __shardxMock: {
    state: { teamServers: Record<string, { members: MockMember[] }> };
    emit: (event: string, payload: string) => void;
  };
  __releaseMemberUpdate?: () => void;
};

test("an open team overview follows invite acceptance and member removal on other devices", async ({ page }) => {
  await openApp(page, { section: "profiles" });
  await joinTeam(page, ADMIN_INVITE);
  await openTeamPage(page);

  await page.locator("main header").getByRole("button", { name: "Add member" }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("Riley Chen");
  await dialog(page).getByRole("button", { name: "Add member" }).click();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  const riley = (await server(page)).members.find((m: { name: string }) => m.name === "Riley Chen");
  const status = memberRow(page, riley.id).locator("[data-member-status]");
  await expect(status).toHaveText("Invited");

  await page.evaluate(({ teamId, memberId }) => {
    const mock = (window as unknown as MockWindow).__shardxMock;
    const member = mock.state.teamServers[teamId].members.find((m) => m.id === memberId)!;
    member.last_seen_at = Math.floor(Date.now() / 1000);
    mock.emit("store-changed", "team-roster");
  }, { teamId: ADMIN_TEAM, memberId: riley.id as string });
  await expect(status).toHaveText("Active");

  const lee = memberRow(page, "m-lee");
  await expect(lee).toBeVisible();
  await page.evaluate((teamId) => {
    const mock = (window as unknown as MockWindow).__shardxMock;
    const team = mock.state.teamServers[teamId];
    team.members = team.members.filter((m) => m.id !== "m-lee");
    mock.emit("store-changed", "team-roster");
  }, ADMIN_TEAM);
  await expect(lee).toHaveCount(0);
  await expect(status).toHaveText("Active");
});

test("a late local member reply preserves a newer change from another admin", async ({ page }) => {
  await openApp(page, { section: "profiles" });
  await joinTeam(page, ADMIN_INVITE);
  await openTeamPage(page);

  const dana = memberRow(page, "m-dana");
  const lee = memberRow(page, "m-lee");
  const status = dana.locator("[data-member-status]");
  await expect(status).toHaveText("Active");
  await expect(lee).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const ipc = w.__TAURI_INTERNALS__;
    const invoke = ipc.invoke.bind(ipc);
    ipc.invoke = async (command, ...args) => {
      const result = await invoke(command, ...args);
      if (command === "team_admin_member_set_active") {
        await new Promise<void>((resolve) => {
          w.__releaseMemberUpdate = () => { ipc.invoke = invoke; resolve(); };
        });
      }
      return result;
    };
  });
  await rowMenu(page, dana);
  await menu(page).getByRole("menuitem", { name: "Switch off" }).click();
  await page.waitForFunction(() => (window as unknown as MockWindow).__releaseMemberUpdate !== undefined);
  expect((await server(page)).members.find((m: MockMember) => m.id === "m-dana").active).toBe(false);

  await page.evaluate((teamId) => {
    const mock = (window as unknown as MockWindow).__shardxMock;
    const team = mock.state.teamServers[teamId];
    const dana = team.members.find((m) => m.id === "m-dana")!;
    dana.active = true;
    dana.epoch++;
    team.members = team.members.filter((m) => m.id !== "m-lee");
    mock.emit("store-changed", "team-roster");
  }, ADMIN_TEAM);
  await expect(lee).toHaveCount(0);
  await expect(status).toHaveText("Active");

  await page.evaluate(() => (window as unknown as MockWindow).__releaseMemberUpdate?.());
  await expect(toast(page, "Switched off “Dana Kim”")).toBeVisible();
  await expect(status).toHaveText("Active");
});
