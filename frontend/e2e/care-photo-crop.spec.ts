import { expect, test, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

// Cropping care photos in the packaged artifact, with synthetic photos drawn
// in the page. The mobile project is a touch screen: picked photos open in a
// review first. The desktop project has a mouse: photos go straight into the
// form, with a crop button that shows on hover and focus.
interface CarePhotoHarness { requests: Array<{ method: string; path: string; contentType?: string | null }>; unexpected: string[] }
type HarnessWindow = { __smartPlantsHarness: CarePhotoHarness };

const url = "/frontend/e2e/harness.html";
const harness = (page: Page) => page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness);
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });

async function audit(page: Page, info: TestInfo, name: string) {
  const result = await new AxeBuilder({ page }).analyze();
  const path = info.outputPath(`axe-${name}.json`);
  await writeFile(path, JSON.stringify(result, null, 2));
  await info.attach(`axe-${name}`, { path, contentType: "application/json" });
  process.stdout.write(`AXE ${info.project.name}/${name}: ${result.passes.length} rule passes; ${result.violations.length} violations; ${result.incomplete.length} incomplete (${result.incomplete.map(r => r.id).join(", ") || "none"})\n`);
  expect(result.violations, `${name}: ${JSON.stringify(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })))}`).toEqual([]);
  // Only contrast may stay open: axe can't see the colour behind text in a top-layer dialog, or
  // behind the review while the editor covers it.
  for (const rule of result.incomplete) expect(rule.id).toBe("color-contrast");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name}: no horizontal scroll`).toBe(true);
}

// A JPEG photo of a pot on a shelf, drawn in the page.
async function photo(page: Page, width: number, height: number, name: string) {
  const data = await page.evaluate(([w, h]) => {
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
    const g = canvas.getContext("2d")!;
    const wall = g.createLinearGradient(0, 0, 0, h); wall.addColorStop(0, "#dfe7dd"); wall.addColorStop(1, "#c9d3c6");
    g.fillStyle = wall; g.fillRect(0, 0, w, h);
    g.fillStyle = "#8d6440"; g.fillRect(0, h * 0.75, w, h * 0.25);
    g.fillStyle = "#a4643a"; g.fillRect(w * 0.2, h * 0.5, w * 0.2, h * 0.25);
    g.fillStyle = "#4f8a2e"; g.beginPath(); g.ellipse(w * 0.3, h * 0.4, w * 0.12, h * 0.12, 0, 0, Math.PI * 2); g.fill();
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1]!;
  }, [width, height] as const);
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}

async function careForm(page: Page) {
  await page.goto(`${url}?seed&carephotos`);
  await button(page, "Office Aloe").click();
  await page.getByRole("tab", { name: "Care", exact: true }).click();
  await button(page, "Log care").first().click();
  return page.locator("smart-plants-panel #care-form");
}

test.beforeEach(async ({ page }) => { page.on("pageerror", error => { throw error; }); });
// A test skipped for its project never loads the harness.
test.afterEach(async ({ page }) => { const state = await harness(page); if (state) expect(state.unexpected).toEqual([]); });

test("on a touch screen picked photos open in a review where each can be cropped before Add", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "touch screens only");
  const form = await careForm(page);
  const files = [await photo(page, 1600, 1200, "fern.jpg"), await photo(page, 1200, 1600, "succulent.jpg")];
  await form.locator(".photo-add input[type=file]").setInputFiles(files);
  const review = page.getByRole("dialog", { name: "Review photos" });
  await expect(review).toBeVisible();
  await expect(review.getByText("1 / 2", { exact: true })).toBeVisible();
  await expect(review.getByRole("img", { name: "Photo 1 of 2" })).toBeVisible();
  await expect(review.getByRole("button", { name: "Crop photo 1" })).toBeFocused();
  // Nothing joins the form until Add.
  await expect(form.getByRole("list", { name: "Photos for this entry" })).toHaveCount(0);
  await audit(page, info, "photo-review");

  await review.getByRole("button", { name: "Crop photo 1" }).click();
  const editor = page.getByRole("dialog", { name: "Crop" });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("button", { name: /^Crop area, 1600 × 1200 pixels$/ })).toBeFocused();
  await expect(editor.getByText("pinch to zoom", { exact: false })).toBeVisible();
  const dialogStyle = await editor.evaluate(element => { const style = getComputedStyle(element); return [style.touchAction, style.overscrollBehaviorY]; });
  expect(dialogStyle).toEqual(["none", "contain"]);
  await audit(page, info, "photo-crop-editor");
  // Escape cancels and returns to the review.
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(review.getByRole("button", { name: "Crop photo 1" })).toBeFocused();

  await review.getByRole("button", { name: "Crop photo 1" }).click();
  await editor.getByRole("button", { name: "Square, 1:1" }).click();
  await expect(editor.getByText("1200 × 1200 px", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Rotate 90°" }).click();
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(review.getByRole("img", { name: "Photo 1 of 2, cropped" })).toBeVisible();
  await expect(review.getByRole("button", { name: "Change crop of photo 1" })).toBeFocused();
  // The arrow keys move to the next photo.
  await page.keyboard.press("ArrowRight");
  await expect(review.getByText("2 / 2", { exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: "Crop photo 2" })).toBeVisible();
  await review.getByRole("button", { name: "Add", exact: true }).click();
  await expect(review).toHaveCount(0);

  const list = form.getByRole("list", { name: "Photos for this entry" });
  await expect(list.getByRole("img", { name: "Photo 1, cropped, not uploaded yet" })).toBeVisible();
  await expect(list.getByRole("img", { name: "Photo 2, not uploaded yet" })).toBeVisible();
  // No crop button on a touch screen: a tap opens the photo again, with Done.
  await expect(list.getByRole("button", { name: /^Crop photo/ })).toHaveCount(0);
  await list.getByRole("button", { name: "Open photo 2 to crop it" }).click();
  await expect(review.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Close", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(list.getByRole("img")).toHaveCount(2);

  await button(page, "Record care").click();
  await expect(form.getByRole("status").filter({ hasText: "Watering saved with 2 photos." })).toBeVisible();
  const posts = (await harness(page)).requests.filter(r => r.method === "POST");
  // The cropped photo was encoded again; the other went up as it was picked.
  expect(posts.map(r => r.contentType)).toEqual(["image/webp", "image/jpeg"]);
});

test("closing the review discards the photos just picked", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "touch screens only");
  const form = await careForm(page);
  await form.locator(".photo-add input[type=file]").setInputFiles(await photo(page, 800, 600, "leaf.jpg"));
  const review = page.getByRole("dialog", { name: "Review photos" });
  await review.getByRole("button", { name: "Discard photo", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(form.getByRole("list", { name: "Photos for this entry" })).toHaveCount(0);
  await expect(form.locator(".photo-status")).toHaveText("");
});

test("the crop editor puts its tools beside the photo on a phone held sideways", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "touch screens only");
  const form = await careForm(page);
  await page.setViewportSize({ width: 812, height: 375 });
  await form.locator(".photo-add input[type=file]").setInputFiles(await photo(page, 1600, 1200, "fern.jpg"));
  await page.getByRole("dialog", { name: "Review photos" }).getByRole("button", { name: "Crop photo 1" }).click();
  const editor = page.getByRole("dialog", { name: "Crop" });
  const stage = await editor.locator(".stage").boundingBox();
  const apply = await editor.getByRole("button", { name: "Apply", exact: true }).boundingBox();
  expect(stage && apply && apply.x >= stage.x + stage.width - 1).toBe(true);
  expect(apply!.height).toBeGreaterThanOrEqual(44);
  await audit(page, info, "photo-crop-editor-landscape");
});

test("with a mouse a crop button shows on hover, and a crop is uploaded instead of the original", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "mouse only");
  const form = await careForm(page);
  await form.locator(".photo-add input[type=file]").setInputFiles(await photo(page, 1600, 1200, "fern.jpg"));
  await expect(page.getByRole("dialog", { name: "Review photos" })).toHaveCount(0);
  const list = form.getByRole("list", { name: "Photos for this entry" });
  await expect(list.getByRole("img", { name: "Photo 1, not uploaded yet" })).toBeVisible();
  const crop = list.getByRole("button", { name: "Crop photo 1" });
  const remove = list.getByRole("button", { name: "Remove photo 1" });
  await expect(crop).toHaveCSS("opacity", "0");
  await list.locator("li").first().hover();
  await expect(crop).toHaveCSS("opacity", "1");
  // Remove top right, crop bottom left: the two targets don't overlap.
  const a = (await crop.boundingBox())!; const b = (await remove.boundingBox())!;
  expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  expect(Math.min(a.width, a.height, b.width, b.height)).toBeGreaterThanOrEqual(44);
  await page.mouse.move(0, 0);
  await expect(crop).toHaveCSS("opacity", "0");
  // Keyboard focus shows it too.
  await crop.focus();
  await expect(crop).toHaveCSS("opacity", "1");
  await audit(page, info, "care-form-crop-button");

  await page.keyboard.press("Enter");
  const editor = page.getByRole("dialog", { name: "Crop" });
  await expect(editor).toBeVisible();
  await expect(editor.getByText("mouse wheel", { exact: false })).toBeVisible();
  await audit(page, info, "photo-crop-editor-desktop");
  // Plus zooms the photo in the frame, the arrows move it, the wheel zooms back out a little.
  const frame = editor.getByRole("button", { name: /^Crop area, / });
  await expect(frame).toBeFocused();
  await page.keyboard.press("+"); await page.keyboard.press("+");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(frame).toHaveAttribute("aria-label", /^Crop area, 1276 × 957 pixels$/);
  const stage = (await editor.locator(".stage").boundingBox())!;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.wheel(0, 100);
  await expect(frame).not.toHaveAttribute("aria-label", /^Crop area, 1276 × 957 pixels$/);
  await expect(editor.getByText("Cropped", { exact: true })).toBeVisible();
  // Tab stays inside the editor.
  await editor.getByRole("button", { name: "Apply", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(editor.getByRole("button", { name: "Reset", exact: true })).toBeFocused();
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(list.getByRole("img", { name: "Photo 1, cropped, not uploaded yet" })).toBeVisible();
  await expect(list.getByRole("button", { name: "Change crop of photo 1" })).toBeFocused();
  await button(page, "Record care").click();
  await expect(form.getByRole("status").filter({ hasText: "Watering saved with 1 photo." })).toBeVisible();
  const posts = (await harness(page)).requests.filter(r => r.method === "POST");
  expect(posts.map(r => r.contentType)).toEqual(["image/webp"]);
  // After the upload, nothing can be cropped.
  await expect(form.getByRole("button", { name: /crop/i })).toHaveCount(0);
});
