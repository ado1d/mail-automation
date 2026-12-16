import type { Page } from '@playwright/test';

/**
 * Waits until React has hydrated the element matching `selector`.
 *
 * Server-rendered HTML paints before the client bundle runs, so a locator can
 * see and touch a control before React has attached its event handlers. A file
 * set on an input during that window is silently lost: the change event fires
 * into nothing. React tags every node it manages with a `__reactProps$…` key,
 * so its presence is a direct signal that the handlers are live.
 */
export async function waitForHydration(
  page: Page,
  selector: string,
): Promise<void> {
  await page.waitForFunction(
    (target) => {
      const element = document.querySelector(target);
      return Boolean(
        element &&
          Object.keys(element).some((key) => key.startsWith('__reactProps$')),
      );
    },
    selector,
    { timeout: 30_000 },
  );
}
