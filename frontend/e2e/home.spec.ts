import { expect, test } from "./fixtures.ts";
import type { Page } from "./fixtures.ts";
import { login, TAB_ID, waitForDemoTab } from "./helpers.ts";

const DEMO_TAB_TITLE = "Hare no Hi ni (Bass Only)";
const BACKING_TRACK_TITLE = "Backing Track Test";

interface MockTab {
    id: string;
    title: string;
    artist: string;
    tuning?: string;
    fav?: boolean;
    lastAccessAt?: string | null;
}

/**
 * Intercept /api/tabs and respond with a controlled tab list, so grouping and
 * the quick-access (recent / favorites) panel can be asserted deterministically
 * regardless of what other e2e tests did to the shared server state.
 */
async function mockTabs(page: Page, tabs: MockTab[]): Promise<void> {
    await page.route("**/api/tabs", (route) => {
        route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({ ok: true, tabs }),
        });
    });
}

/** Expand the collapsed "Quick access" panel so its contents are visible. */
async function openQuickAccess(page: Page): Promise<void> {
    await page.locator("details.quick-access > summary").click();
}

test.describe("home page", () => {
    test("handles a tabs API error without crashing", async ({ page, request }) => {
        test.info().annotations.push({ type: "expect-errors" });
        await waitForDemoTab(request);
        await login(page);

        // Simulate the server returning an error body without a `tabs` array
        // (e.g. an expired session). The page must not throw on the
        // computed properties that call tabList.filter().
        await page.route("**/api/tabs", (route) => {
            route.fulfill({
                contentType: "application/json",
                body: JSON.stringify({ ok: false, msg: "Not logged in" }),
            });
        });

        await page.goto("/");
        await expect(page.locator(".home-col-tablist")).toBeVisible();
        await expect(page.locator(".tab-item")).toHaveCount(0);
    });

    test("library groups tabs by tuning first, then artist", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard" },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C" },
        ]);
        await page.goto("/");

        const groups = page.locator(".home-col-tablist .tuning-section");
        await expect(groups).toHaveCount(2);

        // Standard ranks before Drop C, and each group nests its artists.
        await expect(groups.nth(0).locator(".tuning-name")).toHaveText("Standard");
        await expect(groups.nth(0).locator(".artist-name")).toHaveText("Reira Ushio");
        await expect(groups.nth(0).locator(".tab-item")).toHaveCount(1);

        await expect(groups.nth(1).locator(".tuning-name")).toHaveText("Drop C");
        await expect(groups.nth(1).locator(".artist-name")).toHaveText("e2e");
        await expect(groups.nth(1).locator(".tab-item")).toHaveCount(1);
    });

    test("search switches to a flat, filtered result list", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard" },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C" },
        ]);
        await page.goto("/");

        await page.getByLabel("Search tabs").fill("Hare");

        // Grouping is replaced by a flat list of matches.
        await expect(page.locator(".home-col-tablist .tuning-section")).toHaveCount(0);
        await expect(page.locator(".flat-list .tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
        await expect(page.locator(".flat-list .tab-item", { hasText: BACKING_TRACK_TITLE })).toHaveCount(0);
    });

    test("no recent or favorited tabs -> no quick-access panel", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard", fav: false, lastAccessAt: null },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C", fav: false, lastAccessAt: null },
        ]);
        await page.goto("/");

        await expect(page.locator(".home-col-tablist")).toBeVisible();
        await expect(page.locator("details.quick-access")).toHaveCount(0);
    });

    test("recent tabs only -> favorites panel is absent", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard", fav: false, lastAccessAt: "2026-08-01T00:00:00Z" },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C", fav: false, lastAccessAt: null },
        ]);
        await page.goto("/");

        await expect(page.locator(".home-col-tablist")).toBeVisible();
        await openQuickAccess(page);

        const recent = page.locator(".box.box-left");
        await expect(recent.locator(".tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
        await expect(page.locator(".box.box-right")).toHaveCount(0);
    });

    test("fav tabs only -> recent panel is absent", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard", fav: true, lastAccessAt: null },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C", fav: false, lastAccessAt: null },
        ]);
        await page.goto("/");

        await expect(page.locator(".home-col-tablist")).toBeVisible();
        await openQuickAccess(page);

        const fav = page.locator(".box.box-right");
        await expect(fav.locator(".tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
        await expect(page.locator(".box.box-left")).toHaveCount(0);
    });

    test("recent and fav both populated -> both panels shown", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard", fav: true, lastAccessAt: "2026-08-01T00:00:00Z" },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C", fav: false, lastAccessAt: "2026-08-02T00:00:00Z" },
        ]);
        await page.goto("/");

        await expect(page.locator(".home-col-tablist")).toBeVisible();
        await openQuickAccess(page);

        await expect(page.locator(".box.box-left .tab-item", { hasText: BACKING_TRACK_TITLE })).toBeVisible();
        await expect(page.locator(".box.box-right .tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
    });

    test("recent tabs are ordered most-recently-opened first", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: "Older", artist: "A", tuning: "Standard", fav: false, lastAccessAt: "2026-08-01T00:00:00Z" },
            { id: "2", title: "Newer", artist: "A", tuning: "Standard", fav: false, lastAccessAt: "2026-08-05T00:00:00Z" },
        ]);
        await page.goto("/");

        await openQuickAccess(page);
        const titles = page.locator(".box.box-left .tab-item .title");
        await expect(titles).toHaveText(["Newer", "Older"]);
    });

    test("hero shows the total tab count (favorites included)", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await mockTabs(page, [
            { id: "1", title: DEMO_TAB_TITLE, artist: "Reira Ushio", tuning: "Standard", fav: true, lastAccessAt: null },
            { id: "2", title: BACKING_TRACK_TITLE, artist: "e2e", tuning: "Drop C", fav: false, lastAccessAt: null },
        ]);
        await page.goto("/");

        // The count reflects every tab (fav + non-fav).
        await expect(page.getByTestId("tab-count")).toHaveText("2 tabs");
    });

    test("opening a tab adds it to the recent panel", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);
        await page.goto("/");

        // Open the demo tab (records last access), then go back home
        await page.goto(`/tab/${TAB_ID}`);
        await page.goto("/");

        await openQuickAccess(page);
        await expect(page.locator(".box.box-left .tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
    });

    test("favoriting a tab adds it to the favorites panel", async ({ page, request }) => {
        await waitForDemoTab(request);
        await login(page);

        // Reset state first: make sure the demo tab is not favorited
        await page.request.post(`/api/tab/${TAB_ID}/fav`, { data: { fav: false } });
        await page.goto("/");

        // Click the star on the demo tab in the library
        const demoItem = page.locator(".home-col-tablist .tab-item", { hasText: DEMO_TAB_TITLE });
        await demoItem.locator(".fav-btn").click();

        // The tab now appears in the favorites panel too (it stays in the library)
        await openQuickAccess(page);
        await expect(page.locator(".box.box-right .tab-item", { hasText: DEMO_TAB_TITLE })).toBeVisible();
        await expect(demoItem).toBeVisible();
    });
});
