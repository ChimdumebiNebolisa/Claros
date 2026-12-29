import { expect, test } from "@playwright/test";

const viewports = [
  [320, 568],
  [375, 667],
  [390, 844],
  [430, 932],
  [768, 1024],
  [844, 390],
  [1024, 1366],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1920, 1080],
  [2560, 1440],
];

test("landing content reflows and keeps the paper artwork in proportion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator("h1").waitFor();
  for (const [width, height] of viewports) {
    await test.step(width + " × " + height, async () => {
      await page.setViewportSize({ width, height });
      // WebKit can update media queries before painting the new viewport.
      await page.waitForFunction(
        ([w, h]) => innerWidth === w && innerHeight === h,
        [width, height],
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(page.locator("header nav")).toBeVisible({
        visible: width >= 768,
      });
      const metrics = await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          Array.from(document.images, (image) => {
            image.loading = "eager";
            return image.decode();
          }),
        );
        const rect = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        const lines = (selector: string) =>
          Math.round(
            rect(selector).height /
              parseFloat(
                getComputedStyle(document.querySelector(selector)!).lineHeight,
              ),
          );
        const sections = Array.from(
          document.querySelectorAll("header, main > section, footer"),
          (el) => el.getBoundingClientRect(),
        );
        const art = rect(".claros-paper-hero");
        const action = rect("main a");
        const content = Array.from(
          document.querySelectorAll<HTMLElement>("h1,h2,h3,p,dt,dd,a,button"),
        ).filter((el) => el.offsetWidth);
        return {
          overflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
          clipped: content
            .filter((el) => {
              const box = el.getBoundingClientRect();
              return (
                box.left < -1 ||
                box.right > innerWidth + 1 ||
                el.scrollWidth > el.clientWidth + 1
              );
            })
            .map((el) => el.textContent),
          ordered:
            sections.length === 6 &&
            sections.every(
              (box, i) => !i || sections[i - 1].bottom <= box.top + 1,
            ),
          targets: content
            .filter((el) => el.matches("button,a"))
            .every((el) => el.offsetHeight >= 24 && el.offsetWidth >= 24),
          heroLines: lines("h1"),
          closingLines: lines(".claros-paper-cta h2"),
          ribbonRatio:
            rect(".claros-accessibility-fold").width /
            rect(".claros-accessibility-fold").height,
          artHeight: art.height,
          artRatio: art.width / art.height,
          visible: (innerHeight - art.top) / art.height,
          header: sections[0].height,
          cta: action.height,
          noOverlap:
            rect("h1").bottom <= rect("h1 + p").top &&
            rect("h1 + p").bottom <= action.top &&
            action.bottom <= art.top,
          images: Array.from(document.images).every(
            (image) => image.complete && image.naturalWidth > 0,
          ),
        };
      });
      expect(metrics).toMatchObject({
        overflow: 0,
        clipped: [],
        ordered: true,
        targets: true,
        heroLines: 2,
        noOverlap: true,
        images: true,
      });
      expect(metrics.closingLines).toBeLessThanOrEqual(3);
      expect(metrics.cta).toBeGreaterThanOrEqual(48);
      expect(metrics.cta).toBeLessThanOrEqual(56);
      expect(metrics.header).toBeLessThanOrEqual(81);
      expect(metrics.ribbonRatio).toBeCloseTo(3, 2);
      expect(metrics.artHeight).toBeLessThanOrEqual(367);
      if (width >= 768) expect(metrics.artRatio).toBeCloseTo(1440 / 412, 2);
      if (width >= 1280) expect(metrics.visible).toBeGreaterThan(0.85);
      await expect(
        page.getByRole("link", { name: "Try Claros" }).first(),
      ).toBeInViewport({ ratio: 1 });
    });
  }
});

for (const width of [320, 1366]) {
  test(
    "landing keyboard actions and section navigation at " + width,
    async ({ page, browserName }) => {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/");
      const home = page.getByRole("link", { name: "Claros home" }).first();
      await home.waitFor();
      await page.keyboard.press("Tab");
      // Windows WebKit skips links in its default Tab order.
      if (browserName !== "webkit") await expect(home).toBeFocused();
      const menu = page.getByRole("button", { name: "Open navigation" });
      for (const [name, id] of [
        ["How it works", "how-it-works"],
        ["Accessibility", "accessibility"],
      ]) {
        if (width < 768) await menu.press("Enter");
        await page.getByRole("link", { name, exact: true }).press("Enter");
        await expect(page.locator("#" + id)).toBeFocused();
        await expect(page.locator("#" + id)).toBeInViewport();
      }
      for (const index of [0, 1]) {
        const link = page.getByRole("link", { name: "Try Claros" }).nth(index);
        await link.focus();
        if (browserName !== "webkit") {
          await page.keyboard.press("Shift+Tab");
          await page.keyboard.press("Tab");
        }
        await expect(link).toBeFocused();
        await expect(link).not.toHaveCSS("box-shadow", "none");
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL("/app");
        await expect(
          page.getByRole("button", { name: "Try the biology sample" }),
        ).toBeVisible();
        await page.goBack();
        await expect(page.locator("h1")).toContainText("Finish worksheets");
      }
    },
  );
}
