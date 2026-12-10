import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

// Chromium closes a modal dialog by itself when Escape comes without user
// activation since the dialog opened: after several Escape presses in a row,
// or when the dialog was opened by script. It still sends a cancel event, but
// one the page cannot refuse. The panel's dialogs treat such a close as
// Escape: an idle dialog closes cleanly and gives focus back, a dialog that is
// saving opens again at once and stays until the request has finished.
//
// An idle dialog's Escape handler already closes it on that cancel event, so
// the idle cases guard against regressions; the saving editors are the ones
// the browser closed behind the panel's back.
interface DialogHarness { messages: Array<Record<string, unknown>>; unexpected: string[]; holdNext: Record<string, boolean>; release(key: string): void }
type HarnessWindow = { __smartPlantsHarness: DialogHarness };
const url = "/frontend/e2e/harness.html";
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const panelDialogs = (page: Page) => page.locator("smart-plants-panel dialog");
const escapes = async (page: Page, count = 4) => { for (let i = 0; i < count; i++) await page.keyboard.press("Escape"); };
const modal = (dialog: Locator) => dialog.evaluate(d => d.matches(":modal"));
// A click by script carries no user activation, so the browser closes the
// dialog it opens on the first Escape.
const scriptClick = (target: Locator) => target.evaluate(el => { (el as HTMLElement).focus(); (el as HTMLElement).click(); });
const focusedName = (page: Page) => page.evaluate(() => {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active?.textContent?.trim() ?? "";
});

async function audit(page: Page, info: TestInfo, name: string) {
  const result = await new AxeBuilder({ page }).analyze();
  const path = info.outputPath(`axe-${name}.json`);
  await writeFile(path, JSON.stringify(result, null, 2));
  await info.attach(`axe-${name}`, { path, contentType: "application/json" });
  process.stdout.write(`AXE ${info.project.name}/${name}: ${result.passes.length} rule passes; ${result.violations.length} violations; ${result.incomplete.length} incomplete (${result.incomplete.map(r => r.id).join(", ") || "none"})\n`);
  expect(result.violations, `${name}: ${JSON.stringify(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })))}`).toEqual([]);
  // axe can't always see the colour behind text in the top layer.
  for (const rule of result.incomplete) expect(rule.id).toBe("color-contrast");
}

async function openSettings(page: Page) {
  await page.goto(`${url}?seed&tz=UTC`);
  await button(page, "Office Aloe").click();
  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  await expect(page.locator("smart-plants-panel #manage-heading")).toBeVisible();
}

test.beforeEach(async ({ page }) => { page.on("pageerror", error => { throw error; }); });
test.afterEach(async ({ page }) => { expect(await page.evaluate(() => (window as unknown as { __smartPlantsHarness?: DialogHarness }).__smartPlantsHarness?.unexpected ?? [])).toEqual([]); });

for (const kind of ["Delete", "Retire"] as const) {
  test(`regression guard: the ${kind} dialog closed by the browser leaves the page in sync and opens again`, async ({ page }, info) => {
    await openSettings(page);
    const opener = page.locator("smart-plants-panel .sp-card[aria-labelledby=manage-heading]").getByRole("button", { name: kind, exact: true });
    await scriptClick(opener);
    await expect(panelDialogs(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(panelDialogs(page)).toHaveCount(0);
    expect(await focusedName(page)).toBe(kind);
    expect(await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness.messages.some(m => m.type === "smart_plants/plants/delete" || m.type === "smart_plants/plants/archive"))).toBe(false);
    await opener.click();
    await expect(panelDialogs(page)).toBeVisible();
    expect(await modal(panelDialogs(page))).toBe(true);
    await audit(page, info, `${kind.toLowerCase()}-dialog-again`);
    await escapes(page);
    await expect(panelDialogs(page)).toHaveCount(0);
  });
}

test("regression guard: the snooze dialog closed by the browser closes as Cancel", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-24T12:00:00Z"));
  await page.goto(`${url}?seed&tz=UTC`);
  await button(page, "Office Aloe").click();
  await page.locator("smart-plants-panel .plant-menu").evaluate(menu => menu.dispatchEvent(new CustomEvent("wa-select", { detail: { item: { value: "snooze" } } })));
  const dialog = page.locator("smart-plants-panel dialog.snooze-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await button(page, /^More actions for /).click();
  await page.getByRole("menuitem", { name: "Snooze alerts…", exact: true }).click();
  await expect(dialog).toBeVisible();
  expect(await modal(dialog)).toBe(true);
});

test("the care task editor stays open while it saves, whatever Escape does", async ({ page }, info) => {
  await page.goto(`${url}?seed&care`);
  await button(page, "Office Aloe").click();
  await page.getByRole("tab", { name: "Care", exact: true }).click();
  const plan = page.locator("smart-plants-panel .care-plan");
  await plan.getByRole("button", { name: "Add task", exact: true }).click();
  const dialog = page.locator("smart-plants-panel dialog.care-dialog");
  await dialog.getByRole("button", { name: "Custom task Your own name and schedule", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Mist leaves");
  await page.evaluate(() => { (window as unknown as HarnessWindow).__smartPlantsHarness.holdNext["smart_plants/care_tasks/create"] = true; });
  await dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await escapes(page, 6);
  await expect(dialog).toBeVisible();
  expect(await modal(dialog)).toBe(true);
  // The Save button is disabled while saving, so focus goes to the heading.
  await expect(dialog.locator("#dialog-title")).toBeFocused();
  await audit(page, info, "care-task-saving");
  await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness.release("smart_plants/care_tasks/create"));
  await expect(dialog).toHaveCount(0);
  await expect(plan).toContainText("Mist leaves");
});

test("the winter editor stays open while it saves, whatever Escape does", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-22T12:00:00Z"));
  await page.goto(`${url}?seed&reading&dormant&tz=UTC`);
  await button(page, "Office Aloe").click();
  const header = page.locator("smart-plants-panel .header-card");
  await header.getByRole("button", { name: "Add winter values" }).click();
  const dialog = page.locator("smart-plants-panel dialog.winter-dialog");
  await dialog.getByLabel("Too cold below").fill("0");
  await page.evaluate(() => { (window as unknown as HarnessWindow).__smartPlantsHarness.holdNext["smart_plants/plants/set_winter_thresholds"] = true; });
  await button(page, "Save winter values").click();
  await escapes(page, 6);
  await expect(dialog).toBeVisible();
  expect(await modal(dialog)).toBe(true);
  // The Save button is disabled while saving, so focus goes to the heading.
  await expect(dialog.locator("#dialog-title")).toBeFocused();
  await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness.release("smart_plants/plants/set_winter_thresholds"));
  await expect(dialog).toHaveCount(0);
  await expect(header.locator(".winter-chip")).toBeVisible();
});

test("regression guard: the restore dialog of a retired plant closed by the browser closes as Cancel", async ({ page }) => {
  await page.goto(`${url}?seed&tz=UTC`);
  await button(page, "Office Aloe").click();
  await button(page, /^More actions for /).click();
  await page.getByRole("menuitem", { name: "Retire plant…", exact: true }).click();
  await panelDialogs(page).getByRole("button", { name: "Retire", exact: true }).click();
  await expect(button(page, "Office Aloe")).toHaveCount(0);
  await button(page, "Menu").click();
  await page.getByRole("menuitem", { name: /^Retired plants/ }).click();
  const archive = page.locator("smart-plants-archive");
  await archive.getByRole("button", { name: /Office Aloe/ }).click();
  const restore = archive.getByRole("button", { name: "Restore", exact: true });
  await scriptClick(restore);
  const dialog = archive.locator("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(restore).toBeFocused();
  await restore.click();
  await expect(dialog).toBeVisible();
  expect(await modal(dialog)).toBe(true);
});

test("regression guard: the notification dialog closed by the browser closes and opens again", async ({ page }) => {
  await page.goto(`${url}?seed&notifications`);
  await button(page, "Menu").click();
  await page.getByRole("menuitem", { name: /^Notifications( \d+)?$/ }).click();
  const add = page.locator("smart-plants-panel smart-plants-notifications-page").getByRole("button", { name: "Add notification", exact: true });
  await scriptClick(add);
  const dialog = page.locator("smart-plants-panel smart-plants-notifications dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("smart-plants-panel smart-plants-notifications")).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await expect(dialog).toBeVisible();
  expect(await modal(dialog)).toBe(true);
});
