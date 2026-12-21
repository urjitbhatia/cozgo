// Clipping checks: no text or control may be cut off by a box that hides
// overflow, and the page must never scroll sideways. Text that is meant to
// shorten with an ellipsis carries data-truncates and a title with the full
// text, so nothing is lost.
const { test, expect } = require('@playwright/test');

const COMPARE = 'http://127.0.0.1:7181/';
const SINGLE = 'http://127.0.0.1:7182/';
const VIEWPORTS = [
  { width: 2560, height: 1300 },
  { width: 1600, height: 900 },
  { width: 1280, height: 800 },
  { width: 900, height: 900 },
];

// Runs in the page: lists every element whose content is cut off.
function findClipped() {
  const out = [];
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.classList.length) s += '.' + [...el.classList].join('.');
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return t ? `${s} "${t}"` : s;
  };
  for (const el of document.querySelectorAll('body *')) {
    if (!(el instanceof HTMLElement) || !el.getClientRects().length) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden') continue;
    const hides = (v) => v === 'hidden' || v === 'clip';
    const x = hides(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
    const y = hides(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
    if (!x && !y) continue;
    const trunc = el.closest('[data-truncates]');
    if (trunc) {
      if (!trunc.title && !trunc.getAttribute('aria-label')) out.push(`${name(el)}: truncated with no title`);
      continue;
    }
    out.push(`${name(el)}: ${x ? `${el.scrollWidth}px wide in ${el.clientWidth}px` : `${el.scrollHeight}px tall in ${el.clientHeight}px`}`);
  }
  const doc = document.documentElement;
  if (doc.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${doc.scrollWidth}px in ${window.innerWidth}px`);
  return out;
}

async function expectNoClipping(page, where) {
  await page.evaluate(() => document.fonts.ready);
  const clipped = await page.evaluate(findClipped);
  expect(clipped, `clipped elements (${where})`).toEqual([]);
}

async function open(page, url, { welcomed = true, compact = false, learn = false } = {}) {
  await page.addInitScript(({ welcomed, compact, learn }) => {
    if (welcomed) localStorage.setItem('cozgo-welcomed', '1');
    if (compact) localStorage.setItem('cozgo-compact', '1');
    if (learn) localStorage.setItem('cozgo-learn', '1');
  }, { welcomed, compact, learn });
  await page.goto(url);
  await page.locator('.row[role="option"]').first().waitFor();
}

// Visits every line in the list, on both detail tabs when there are tabs.
async function everyLine(page, label) {
  const n = await page.locator('.row[role="option"]').count();
  for (let i = 0; i < n; i++) {
    await page.locator('.row[role="option"]').nth(i).click();
    const tabs = page.locator('[role="tab"]');
    if (await tabs.count()) {
      for (const id of ['changed', 'next']) {
        await page.locator(`#tab-${id}`).click();
        await expectNoClipping(page, `${label}, line ${i + 1}, ${id} tab`);
      }
    } else {
      await expectNoClipping(page, `${label}, line ${i + 1}`);
    }
  }
}

for (const vp of VIEWPORTS) {
  const size = `${vp.width}x${vp.height}`;
  test.describe(size, () => {
    test.use({ viewport: vp });

    test('compare view, first visit', async ({ page }) => {
      await open(page, COMPARE, { welcomed: false });
      await expectNoClipping(page, `${size}, welcome banner`);
    });

    test('compare view, every line', async ({ page }) => {
      await open(page, COMPARE);
      await page.locator('.noisy-head .group-btn').click();
      await everyLine(page, size);
    });

    test('compare view, compact list', async ({ page }) => {
      await open(page, COMPARE, { compact: true });
      await everyLine(page, `${size} compact`);
    });

    test('compare view, focus mode', async ({ page }) => {
      await open(page, COMPARE);
      await page.locator('#focusBtn').click();
      await expect(page.locator('.list')).toBeHidden();
      for (const id of ['changed', 'next']) {
        await page.locator(`#tab-${id}`).click();
        await expectNoClipping(page, `${size} focus, ${id} tab`);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator('.list')).toBeVisible();
    });

    test('compare view, learning mode and Before curve', async ({ page }) => {
      await open(page, COMPARE);
      await page.locator('#learn').click();
      await page.locator('#tab-next').click();
      await page.locator('.chart-head .check input').check();
      await expectNoClipping(page, `${size} learning mode`);
    });

    test('How it works page', async ({ page }) => {
      await open(page, COMPARE);
      await page.locator('#guideBtn').click();
      await expect(page.locator('#guide h1')).toBeVisible();
      await expect(page.locator('#guide .chart svg').first()).toBeVisible();
      await expectNoClipping(page, `${size} how it works`);
      await page.keyboard.press('Escape');
      await expect(page.locator('#guide')).toBeHidden();
      await expect(page.locator('.list')).toBeVisible();
    });

    test('single profile, every line', async ({ page }) => {
      await open(page, SINGLE);
      await everyLine(page, `${size} single`);
    });
  });
}

test('summary bar labels are whole or absent', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page, COMPARE);
  const labels = await page.locator('.seg-part span').allTextContents();
  expect(labels.length).toBeGreaterThanOrEqual(2);
  for (const t of labels) expect(t).toMatch(/\d+(\.\d+)? (ns|µs|ms|s)$/);
});

test('every piece of the summary bars is named in the legend', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page, COMPARE);
  // Pieces wide enough to see; hairlines under 2px are too thin to point at.
  const parts = new Set(await page.locator('.seg-part').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 2).map((e) => e.dataset.part)));
  const named = new Set(await page.locator('.seg-item b').allTextContents());
  for (const p of parts) expect(named, `legend entry for ${p}`).toContain(p);
});
