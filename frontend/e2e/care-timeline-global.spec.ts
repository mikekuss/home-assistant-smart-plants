import { expect, test, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

// The care timeline page for all plants in the packaged artifact, with
// synthetic data: the entry points, the plant chip and the filter, paging,
// the viewer across entries and the way back to a plant.
interface TimelineHarness { unexpected: string[]; timelineRequests: Record<string, unknown>[]; timelineFail: number }
type HarnessWindow = { __smartPlantsHarness: TimelineHarness };

const seeded = "/frontend/e2e/harness.html?seed&carephotos&timeline&globaltimeline";
const harness = (page: Page) => page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness);
const panel = (page: Page) => page.locator("smart-plants-panel");
const timelinePage = (page: Page) => page.locator("smart-plants-panel smart-plants-timeline");
const entries = (page: Page) => timelinePage(page).locator(".tl-entry");
const headerButton = (page: Page) => page.locator("smart-plants-panel ha-icon-button.header-timeline");
const filterButton = (page: Page) => timelinePage(page).locator("button.fbtn");

async function audit(page: Page, info: TestInfo, name: string) {
  const result = await new AxeBuilder({ page }).analyze();
  const path = info.outputPath(`axe-${name}.json`);
  await writeFile(path, JSON.stringify(result, null, 2));
  await info.attach(`axe-${name}`, { path, contentType: "application/json" });
  process.stdout.write(`AXE ${info.project.name}/${name}: ${result.passes.length} rule passes; ${result.violations.length} violations; ${result.incomplete.length} incomplete (${result.incomplete.map(r => r.id).join(", ") || "none"})\n`);
  expect(result.violations, `${name}: ${JSON.stringify(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })))}`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name}: no horizontal scroll`).toBe(true);
}

// Synthetic dark Home Assistant tokens.
const dark = (page: Page) => page.evaluate(() => {
  for (const [key, value] of Object.entries({ "primary-text-color": "#eeeeee", "secondary-text-color": "#bdbdbd", "card-background-color": "#252525", "ha-card-background": "#252525", "secondary-background-color": "#303030", "divider-color": "#666666", "primary-color": "#64b5f6", "text-primary-color": "#121212", "success-color": "#81c784", "primary-background-color": "#111111" })) document.documentElement.style.setProperty(`--${key}`, value);
  document.body.style.background = "#111111";
});

async function openFromMenu(page: Page) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Care timeline" }).dispatchEvent("click");
  await expect(timelinePage(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => { page.on("pageerror", error => { throw error; }); });
test.afterEach(async ({ page }) => { expect((await harness(page)).unexpected).toEqual([]); });

test("the menu always offers the care timeline; the header button comes with the first photo", async ({ page }, info) => {
  await page.goto("/frontend/e2e/harness.html?seed");
  await expect(panel(page).getByText("Office Aloe").first()).toBeVisible();
  await expect(headerButton(page)).toHaveCount(0);
  await openFromMenu(page);
  // No care at all: an empty state and no controls.
  await expect(timelinePage(page).getByRole("heading", { name: "No care recorded yet" })).toBeVisible();
  await expect(filterButton(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Care timeline" })).toBeFocused();
  expect(new URL(page.url()).pathname).toBe("/smart-plants/timeline");
  await audit(page, info, "timeline-empty");
  await panel(page).locator(".back").click();
  await expect(timelinePage(page)).toHaveCount(0);
  await page.goto("/frontend/e2e/harness.html?seed&carephotos");
  await expect(headerButton(page)).toBeVisible();
});

test("the page shows the entries of all plants, a retired one marked, in light and dark", async ({ page }, info) => {
  await page.goto(seeded);
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(4);
  await expect(page.getByRole("heading", { level: 2, name: "Entries" })).toBeAttached();
  await expect(timelinePage(page).locator(".tl-plant")).toHaveText([/Office Aloe/, /Garden Fern/, /Old Basil/, /Office Aloe/]);
  await expect(entries(page).nth(2).locator(".tl-retired")).toHaveText("Retired");
  await expect(filterButton(page)).toHaveAccessibleName("Filter, 1 active");
  await audit(page, info, "timeline");
  await dark(page);
  await audit(page, info, "timeline-dark");
});

test("the filter applies at once, counts what is on, and folds plain waterings", async ({ page }, info) => {
  await page.goto(seeded);
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(4);
  await filterButton(page).click();
  await expect(filterButton(page)).toHaveAttribute("aria-expanded", "true");
  const filter = page.getByRole("dialog", { name: "Filter" });
  await expect(filter).toBeVisible();
  // On a phone the options are slotted into the sheet, so they are looked up on the page.
  const option = (name: string) => timelinePage(page).getByRole("checkbox", { name });
  await expect(option("Only entries with photos")).toBeChecked();
  if (info.project.name === "mobile") await audit(page, info, "timeline-filter-sheet");
  await option("Only entries with photos").uncheck();
  // The waterings of two plants on one day share a row.
  await expect(timelinePage(page).locator(".tl-slim").first()).toHaveText(/Watering: (Garden Fern, Office Aloe 2×|Office Aloe 2×, Garden Fern)/);
  await expect(filterButton(page)).toHaveAccessibleName("Filter");
  await option("Pruning").check();
  await expect(entries(page)).toHaveCount(1);
  await expect(filterButton(page)).toHaveAccessibleName("Filter, 1 active");
  await expect(timelinePage(page).locator(".badge")).toHaveText("1");
  await timelinePage(page).getByRole("button", { name: "Reset", exact: true }).click();
  await expect(option("Pruning")).not.toBeChecked();
  if (info.project.name === "mobile") await timelinePage(page).getByRole("button", { name: "Done" }).click();
  else await page.keyboard.press("Escape");
  await expect(filter).toHaveCount(0);
  await expect(filterButton(page)).toBeFocused();
  // Nothing matches: a way back.
  await filterButton(page).click();
  await option("Watering").check();
  await option("Only entries with photos").check();
  await expect(timelinePage(page).getByRole("heading", { name: "No entries with photos for this selection." })).toBeVisible();
  if (info.project.name === "mobile") await timelinePage(page).getByRole("button", { name: "Done" }).click();
  else await page.keyboard.press("Escape");
  await timelinePage(page).getByRole("button", { name: "Reset filters" }).click();
  await expect(timelinePage(page).locator(".tl-slim").first()).toBeVisible();
});

test("the plant chip narrows to one plant, retired ones listed apart, with its age", async ({ page }, info) => {
  await page.goto(seeded);
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(4);
  const chip = timelinePage(page).getByRole("button", { name: "Plant: All plants" });
  await expect(chip).toHaveAttribute("aria-haspopup", "menu");
  await chip.click();
  const items = timelinePage(page).locator("ha-dropdown-item");
  await expect(items).toHaveText([/All plants/, /Garden Fern/, /Office Aloe/, /Resting Cactus/, /Old Basil\s*Retired/]);
  await timelinePage(page).getByRole("menuitem", { name: /Old Basil/ }).click();
  await expect(timelinePage(page).getByRole("button", { name: "Plant: Old Basil" })).toBeVisible();
  await expect(entries(page)).toHaveCount(1);
  await expect(timelinePage(page).locator(".tl-plant")).toHaveCount(0);
  await expect(timelinePage(page).locator(".tl-age").first()).toHaveText(/· 1 y \d+ m/);
  expect((await harness(page)).timelineRequests.at(-1)).toMatchObject({ plant_id: "00000000-0000-4000-8000-000000000070" });
  await audit(page, info, "timeline-one-plant");
});

test("a plant button opens the plant's care with the entry highlighted, a retired one its page", async ({ page }) => {
  await page.goto(seeded);
  await headerButton(page).click();
  await timelinePage(page).getByRole("button", { name: "Open Garden Fern" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Garden Fern" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Care", exact: true })).toHaveAttribute("aria-selected", "true");
  const row = panel(page).locator(".care-history [data-event].flash");
  await expect(row).toContainText("Cut back the brown fronds");
  await expect(row).toBeFocused();
  await panel(page).locator(".back").click();
  await headerButton(page).click();
  await timelinePage(page).getByRole("button", { name: "Open Old Basil" }).click();
  await expect(page.locator("smart-plants-panel smart-plants-archive")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/smart-plants/retired/00000000-0000-4000-8000-000000000070");
});

test("older entries load while scrolling and with Show older; a failed page offers Try again", async ({ page }) => {
  await page.goto(`${seeded}&timelinepages`);
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(50);
  // By keyboard: Show older, then focus on the first new entry.
  const more = timelinePage(page).getByRole("button", { name: "Show older" });
  await page.evaluate(() => { (window as unknown as HarnessWindow).__smartPlantsHarness.timelineFail = 1; });
  // Reaching the button scrolls the end into view, which asks by itself.
  await more.focus();
  await expect(timelinePage(page).getByRole("alert")).toHaveText("Couldn't load older entries.");
  await expect(entries(page)).toHaveCount(50);
  const retry = timelinePage(page).getByRole("button", { name: "Try again" });
  await expect(retry).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entries(page)).toHaveCount(64);
  await expect(timelinePage(page).locator(".tl-entry:focus")).toContainText("Growth note 47");
  await expect(timelinePage(page).getByRole("button", { name: "Show older" })).toHaveCount(0);
  // Back to the first page: scrolling to the end loads the rest by itself.
  await panel(page).locator(".back").click();
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(50);
  await entries(page).last().scrollIntoViewIfNeeded();
  await expect(entries(page)).toHaveCount(64);
  expect((await harness(page)).timelineRequests.filter(r => r.cursor).length).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("the viewer pages across plants and on into the next page", async ({ page }, info) => {
  await page.goto(`${seeded}&timelinepages`);
  await headerButton(page).click();
  await expect(entries(page)).toHaveCount(50);
  await timelinePage(page).getByRole("button", { name: /^Open photo 1 of 2: Office Aloe: Repotting/ }).click();
  const viewer = page.locator("smart-plants-panel sp-photo-viewer");
  await expect(viewer.getByRole("heading", { level: 2 })).toHaveText(/^Office Aloe · Repotting · /);
  await expect(viewer.getByText(/^Photo 1 of \d+$/)).toBeVisible();
  await audit(page, info, "timeline-viewer");
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await expect(viewer.getByRole("heading", { level: 2 })).toHaveText(/^Garden Fern · Pruning · /);
  // The last loaded photo: Next asks for the next page and goes on.
  await page.keyboard.press("End");
  const position = await viewer.locator(".position").textContent();
  const loaded = Number(/of (\d+)/.exec(position ?? "")![1]);
  await page.keyboard.press("ArrowRight");
  await expect(viewer.locator(".position")).toHaveText(new RegExp(`^Photo ${loaded + 1} of \\d+$`));
  await expect(viewer.locator("ha-dropdown-item")).toHaveText([/Download/]);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(timelinePage(page).locator(".tl-photos button:focus")).toHaveCount(1);
});

test("a link to /timeline opens the page, and Back in the browser leaves it", async ({ page }) => {
  await page.goto(seeded);
  await expect(headerButton(page)).toBeVisible();
  await page.evaluate(() => { history.pushState(null, "", "/smart-plants/timeline"); window.dispatchEvent(new CustomEvent("location-changed")); });
  await expect(timelinePage(page)).toBeVisible();
  await page.goBack();
  await expect(timelinePage(page)).toHaveCount(0);
});

test("reduced motion: no zoom on photos", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(seeded);
  await headerButton(page).click();
  const photo = timelinePage(page).locator(".tl-photos sp-care-photo").first();
  await expect(photo).toBeVisible();
  expect(await photo.evaluate(e => getComputedStyle(e).transitionDuration)).toBe("0s");
});
