import { expect, test, type Page } from "@playwright/test";

// Back in the browser, as Android's back gesture, with a layer open in the
// packaged artifact: the care form, the photo review, the crop view and the
// photo viewer close one by one, and nothing is left behind in the browser's
// history. Also the short messages inside the photo viewer.
type HarnessWindow = { __smartPlantsHarness: { unexpected: string[]; holdNext: Record<string, boolean>; release(key: string): void } };

const url = "/frontend/e2e/harness.html";
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const sheet = (page: Page) => page.locator("smart-plants-panel #care-form");
const viewer = (page: Page) => page.locator("smart-plants-panel sp-photo-viewer");
const timeline = (page: Page) => page.locator("smart-plants-panel .care-history .tl");
const note = (page: Page) => sheet(page).getByRole("textbox", { name: /note/i });
const layer = (page: Page) => page.evaluate(() => (history.state as { smartPlantsLayer?: number } | null)?.smartPlantsLayer ?? 0);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAA3cwMB2mTr3QAAAABJRU5ErkJggg==", "base64");

// The browser's own Back and Forward, without waiting for a page load.
const back = (page: Page) => page.evaluate(() => history.back());
const forward = (page: Page) => page.evaluate(() => history.forward());

async function openCare(page: Page) {
  await page.goto(`${url}?seed&carephotos&timeline`);
  await button(page, "Office Aloe").click();
  await page.getByRole("tab", { name: "Care", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Care history" })).toBeVisible();
}
async function openForm(page: Page) {
  await button(page, "Log care").last().click();
  await expect(sheet(page)).toBeVisible();
  await expect.poll(() => layer(page)).toBe(1);
}
async function onCare(page: Page, address: string) {
  await expect.poll(() => layer(page)).toBe(0);
  await expect(page.getByRole("heading", { name: "Care history" })).toBeVisible();
  expect(page.url()).toBe(address);
}

test.beforeEach(async ({ page }) => { page.on("pageerror", error => { throw error; }); });
test.afterEach(async ({ page }) => { expect(await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness?.unexpected ?? [])).toEqual([]); });

test("Back closes an untouched care form and stays on the plant", async ({ page }) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  expect(page.url()).toBe(address);
  await back(page);
  await expect(sheet(page)).toHaveCount(0);
  await onCare(page, address);
  // Forward has nothing to show again and changes nothing.
  await forward(page);
  await page.waitForTimeout(100);
  await expect(sheet(page)).toHaveCount(0);
  await onCare(page, address);
});

test("Back asks before typed text is lost, and no keeps the form", async ({ page }) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  await note(page).fill("Fresh water");
  await back(page);
  await expect(sheet(page).locator(".care-ask")).toBeVisible();
  await expect.poll(() => layer(page)).toBe(1);
  // Back answers the open question with no.
  await back(page);
  await expect(sheet(page).locator(".care-ask")).toHaveCount(0);
  await expect(note(page)).toHaveValue("Fresh water");
  await expect.poll(() => layer(page)).toBe(1);
  expect(page.url()).toBe(address);
  await back(page);
  await sheet(page).locator(".care-ask").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await onCare(page, address);
});

test("Escape repeated without other input asks once and keeps the question", async ({ page }) => {
  await openCare(page);
  await openForm(page);
  await note(page).fill("Fresh water");
  // Odd presses ask, even ones answer the question with no.
  for (const asked of [1, 0, 1]) {
    await page.keyboard.press("Escape");
    await expect(sheet(page).locator(".care-ask")).toHaveCount(asked);
    await expect(sheet(page)).toBeVisible();
  }
  await expect(note(page)).toHaveValue("Fresh water");
  await expect.poll(() => layer(page)).toBe(1);
});

for (const how of ["button", "Escape", "swipe"] as const) {
  test(`closing the form by ${how} leaves no history entry behind`, async ({ page }, info) => {
    test.skip(how === "swipe" && info.project.name !== "mobile", "the sheet of phones only");
    await openCare(page); const address = page.url();
    // The page Back led to before.
    await page.evaluate(() => { history.replaceState({ before: true }, ""); history.pushState(null, ""); });
    await openForm(page);
    if (how === "button") await sheet(page).locator(".close").click();
    else if (how === "Escape") await page.keyboard.press("Escape");
    else {
      const head = (await sheet(page).locator(".top").boundingBox())!;
      await page.mouse.move(head.x + 60, head.y + 10); await page.mouse.down(); await page.mouse.move(head.x + 60, head.y + 220, { steps: 6 }); await page.mouse.up();
    }
    await expect(sheet(page)).toHaveCount(0);
    await onCare(page, address);
    await back(page);
    await expect.poll(() => page.evaluate(() => (history.state as { before?: boolean } | null)?.before)).toBe(true);
  });
}

test("Back closes the crop view, the review and the form one by one", async ({ page }, info) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  const phone = info.project.name === "mobile";
  await sheet(page).locator(".photo-add input[type=file]").setInputFiles({ name: "leaf.png", mimeType: "image/png", buffer: PNG });
  const review = page.getByRole("dialog", { name: "Review photos" }); const editor = page.getByRole("dialog", { name: "Crop" });
  if (phone) {
    // New photos in the review are not dropped without a question.
    await expect(review).toBeVisible();
    await expect.poll(() => layer(page)).toBe(2);
    const questions: string[] = [];
    page.once("dialog", d => { questions.push(d.message()); void d.dismiss(); });
    await back(page);
    await expect.poll(() => questions).toEqual(["Discard photos?"]);
    await expect(review).toBeVisible();
    await expect.poll(() => layer(page)).toBe(2);
    // Chrome on Android gives the back gesture to the dialog like Escape,
    // and closes it by itself when it is repeated.
    page.on("dialog", d => { questions.push(d.message()); void d.dismiss(); });
    // Each press waits for its question: a key pressed while one is open is lost.
    for (let i = 2; i <= 4; i++) {
      await page.keyboard.press("Escape");
      await expect.poll(() => questions.length).toBe(i);
    }
    await expect(review).toBeVisible();
    await expect.poll(() => layer(page)).toBe(2);
    // One question per press, none late.
    expect(questions).toHaveLength(4);
    await review.getByRole("button", { name: "Crop photo 1" }).click();
  } else await sheet(page).getByRole("button", { name: "Crop photo 1" }).click();
  await expect(editor).toBeVisible();
  await expect.poll(() => layer(page)).toBe(phone ? 3 : 2);
  await back(page);
  await expect(editor).toHaveCount(0);
  if (phone) {
    await expect(review).toBeVisible();
    await review.getByRole("button", { name: "Add", exact: true }).click();
    await expect(review).toHaveCount(0);
  }
  await expect(sheet(page).getByRole("img", { name: "Photo 1, not uploaded yet" })).toBeVisible();
  await expect.poll(() => layer(page)).toBe(1);
  await back(page);
  await sheet(page).locator(".care-ask").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await onCare(page, address);
});

test("Back does not stop a running upload", async ({ page }, info) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  await sheet(page).locator(".photo-add input[type=file]").setInputFiles({ name: "leaf.png", mimeType: "image/png", buffer: PNG });
  if (info.project.name === "mobile") await page.getByRole("dialog", { name: "Review photos" }).getByRole("button", { name: "Add", exact: true }).click();
  await expect(sheet(page).getByRole("img", { name: "Photo 1, not uploaded yet" })).toBeVisible();
  await page.evaluate(() => { (window as unknown as HarnessWindow).__smartPlantsHarness.holdNext.care_photo_upload = true; });
  await sheet(page).locator(".care-actions").getByRole("button", { name: "Log care", exact: true }).click();
  await expect(sheet(page)).toHaveAttribute("locked", "");
  for (let i = 0; i < 2; i++) {
    await back(page);
    await page.waitForTimeout(100);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => layer(page)).toBe(1);
  }
  await page.evaluate(() => (window as unknown as HarnessWindow).__smartPlantsHarness.release("care_photo_upload"));
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator("smart-plants-panel .care-history li.flash, smart-plants-panel .care-history .flash").first()).toBeVisible();
  await onCare(page, address);
});

test("going back from another page passes over the entry of a form left open", async ({ page }) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  // Home Assistant leaves for another page while the form is open.
  await page.evaluate(() => { history.pushState(null, "", "/lovelace"); document.querySelector("smart-plants-panel")!.remove(); });
  await page.waitForTimeout(50);
  expect(new URL(page.url()).pathname).toBe("/lovelace");
  await back(page);
  await expect.poll(() => layer(page)).toBe(0);
  expect(page.url()).toBe(address);
});

test("Back closes the photo viewer, also after paging", async ({ page }) => {
  await openCare(page); const address = page.url();
  await button(page, "With photos").click();
  await timeline(page).getByRole("button", { name: /^Open photo / }).first().click();
  await expect(viewer(page).getByText("Photo 1 of 3", { exact: true })).toBeVisible();
  await expect.poll(() => layer(page)).toBe(1);
  await viewer(page).getByRole("button", { name: "Next photo" }).click();
  await expect(viewer(page).getByText("Photo 2 of 3", { exact: true })).toBeVisible();
  await back(page);
  await expect(viewer(page)).toHaveCount(0);
  await onCare(page, address);
});

test("a reload with the form open starts without a stray entry", async ({ page }) => {
  await openCare(page); const address = page.url();
  await openForm(page);
  await page.reload();
  await expect.poll(() => layer(page)).toBe(0);
  expect(page.url()).toBe(address);
  await button(page, "Office Aloe").click();
  await page.getByRole("tab", { name: "Care", exact: true }).click();
  await openForm(page);
  await back(page);
  await expect(sheet(page)).toHaveCount(0);
  await onCare(page, address);
});

test("a removed photo is confirmed inside the viewer, a failed removal too", async ({ page }) => {
  page.on("dialog", d => void d.accept());
  await page.addInitScript(() => { (window as unknown as { toasts: string[] }).toasts = []; window.addEventListener("hass-notification", e => (window as unknown as { toasts: string[] }).toasts.push((e as CustomEvent<{ message: string }>).detail.message)); });
  const toasts = () => page.evaluate(() => (window as unknown as { toasts: string[] }).toasts);
  const remove = async () => {
    await viewer(page).getByRole("button", { name: "Photo options" }).click();
    await page.getByRole("menuitem", { name: "Remove photo" }).dispatchEvent("click");
  };
  await openCare(page);
  await button(page, "With photos").click();
  await timeline(page).getByRole("button", { name: /^Open photo / }).first().click();
  // The first removal fails.
  await page.evaluate(() => { const real = window.fetch; window.fetch = async (input, init) => {
    if (init?.method !== "DELETE") return real(input, init);
    window.fetch = real; return Response.json({ error: { code: "storage_failed" } }, { status: 500 });
  }; });
  await remove();
  await expect(viewer(page).getByRole("alert")).toBeVisible();
  await remove();
  const message = viewer(page).getByRole("status").getByText("Photo removed", { exact: true });
  await expect(message).toBeVisible();
  await expect(viewer(page).getByRole("alert")).toHaveCount(0);
  // Inside the photo's area, clear of the buttons and the caption.
  const box = (await message.boundingBox())!; const stage = (await viewer(page).locator(".stage").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height);
  expect(box.x).toBeGreaterThanOrEqual(16);
  expect(await toasts()).toEqual([]);
  await remove(); await expect(viewer(page).getByText("Photo 1 of 1", { exact: true })).toBeVisible();
  await remove(); await expect(viewer(page)).toHaveCount(0);
  await expect.poll(toasts).toEqual(["Photo removed"]);
  await expect.poll(() => layer(page)).toBe(0);
});
