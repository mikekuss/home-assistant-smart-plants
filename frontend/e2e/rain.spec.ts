import { expect, test, type Page } from "@playwright/test";
import { audit } from "./audit.js";

// The Rain and irrigation page and rain in a plant's care history, in the packaged artifact
// with synthetic data.
type HarnessWindow = { __smartPlantsHarness: { messages: Array<Record<string, unknown>>; unexpected: string[] } };
const sent = (page: Page, type: string) => page.evaluate(name => (window as unknown as HarnessWindow).__smartPlantsHarness.messages.filter(m => m.type === `smart_plants/water/${name}`), type);
const rainPage = (page: Page) => page.locator("smart-plants-panel smart-plants-water-page");
const history = (page: Page) => page.locator("smart-plants-panel .care-history");

test("a rain sensor is chosen with a preview, changed and removed", async ({ page }, info) => {
  await page.goto("/frontend/e2e/harness.html?seed&rain");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rain and irrigation", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rain and irrigation", exact: true })).toBeVisible();
  await audit(page, info, "rain-empty");

  await rainPage(page).getByRole("button", { name: "Choose a rain sensor" }).focus();
  await page.keyboard.press("Enter");
  const dialog = rainPage(page).getByRole("dialog", { name: "Rain" });
  await expect(dialog.getByRole("heading", { name: "Last 7 days, in mm" })).toBeVisible();
  await expect(dialog.getByRole("switch", { name: "Office Aloe" })).toBeChecked();
  await audit(page, info, "rain-dialog");
  // The dialog keeps the focus and gives it back.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(rainPage(page).getByRole("button", { name: "Choose a rain sensor" })).toBeFocused();

  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rainPage(page).getByRole("button", { name: /Rain gauge.*Last yesterday, 2\.3\smm · 2 plants/ })).toBeVisible();
  expect(await sent(page, "set_rain_sensor")).toMatchObject([{ entity_id: "sensor.mock_rain", excluded_plant_ids: [] }]);
  await audit(page, info, "rain-saved");

  await rainPage(page).getByRole("button", { name: /Rain gauge/ }).click();
  page.once("dialog", confirm => void confirm.accept());
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(rainPage(page).getByRole("button", { name: "Choose a rain sensor" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness.unexpected)).toEqual([]);
});

test("a failed read of the sources can be tried again", async ({ page }, info) => {
  await page.goto("/frontend/e2e/harness.html?seed&rain");
  const failures = (code: string | null) => page.evaluate(value => { (window as unknown as { __smartPlantsHarness: { failures: Record<string, string | null> } }).__smartPlantsHarness.failures["smart_plants/water/sources"] = value; }, code);
  await failures("unknown_error");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rain and irrigation", exact: true }).click();
  await page.evaluate(() => { (document.querySelector("smart-plants-panel") as unknown as { _refresh(quiet: boolean): Promise<void> })._refresh(false); });
  const alert = rainPage(page).getByRole("alert");
  await expect(alert).toContainText("Rain and irrigation couldn't be loaded: Something went wrong.");
  await expect(rainPage(page).getByRole("button", { name: "Choose a rain sensor" })).toHaveCount(0);
  await audit(page, info, "rain-load-error");
  await failures(null);
  await alert.getByRole("button", { name: "Try again" }).focus();
  await page.keyboard.press("Enter");
  await expect(rainPage(page).getByRole("button", { name: "Choose a rain sensor" })).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Rain and irrigation" })).toBeFocused();
});

test("rainy days share a line in the care history, and wet soil can be explained", async ({ page }, info) => {
  await page.goto("/frontend/e2e/harness.html?seed&rain");
  await page.getByRole("button", { name: "Office Aloe", exact: true }).click();
  await page.getByRole("tab", { name: "Care", exact: true }).click();
  const days = history(page).getByRole("button", { name: /3 rainy days, 20\smm/ });
  await expect(days).toHaveAttribute("aria-expanded", "false");
  await days.focus(); await page.keyboard.press("Enter");
  await expect(days).toHaveAttribute("aria-expanded", "true");
  await expect(history(page)).toContainText("Exact time unknown");
  await audit(page, info, "rain-history");

  await history(page).getByRole("group", { name: "What was it?" }).getByRole("button", { name: "Rain", exact: true }).click();
  await expect(history(page)).not.toContainText("Soil got wet");
  expect(await sent(page, "answer")).toMatchObject([{ record_id: "rise-u", answer: "rain" }]);
  await history(page).getByRole("button", { name: "Rain", exact: true }).click();
  await expect(history(page)).toContainText("Last 30 days: 3 rainy days, 20 mm");
  await expect(history(page).getByRole("listitem")).toHaveCount(3);
});
