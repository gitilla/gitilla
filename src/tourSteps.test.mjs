import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldOfferTourInvite, tourPosition, tourStepMeta, tourSteps } from "./tourSteps.ts";

test("tour invite is offered on first launch for new users and suppressed otherwise", () => {
  assert.equal(shouldOfferTourInvite({ recentCount: 0, sessionCount: 0, completed: false }), true);
  assert.equal(shouldOfferTourInvite({ recentCount: 0, sessionCount: 0, completed: true }), false);
  assert.equal(shouldOfferTourInvite({ recentCount: 1, sessionCount: 0, completed: false }), false);
  assert.equal(shouldOfferTourInvite({ recentCount: 0, sessionCount: 1, completed: false }), false);
  assert.equal(
    shouldOfferTourInvite({ recentCount: 0, sessionCount: 0, sandbox: true, completed: false }),
    false,
  );
});

test("tour card stays anchored cleanly at bottom-right across steps and viewport sizes", () => {
  const size = { width: 364, height: 320 };
  assert.deepEqual(tourPosition(1024, 640, size), { left: 644, top: 304 });
  assert.deepEqual(tourPosition(1440, 900, size), { left: 1060, top: 564 });
  assert.deepEqual(tourPosition(380, 340, size), { left: 16, top: 16 });
});

test("each tour step has metadata and localized title, hint, explanation and action", () => {
  assert.equal(tourSteps.length, 8);
  for (const step of tourSteps) {
    assert.ok(tourStepMeta[step]?.icon, `missing icon for ${step}`);
  }
  for (const language of ["en", "it"]) {
    const catalog = JSON.parse(
      readFileSync(new URL(`./locales/${language}.json`, import.meta.url), "utf8"),
    );
    for (const step of tourSteps) {
      for (const field of ["title", "hint", "body", "try"]) {
        const key = `tour.${step}.${field}`;
        assert.ok(catalog[key], `${language}: ${key}`);
      }
    }
  }
});
