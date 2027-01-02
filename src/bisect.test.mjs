import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  configFile: false,
  esbuild: { jsx: "automatic" },
});
after(() => server.close());

test("a terminal session uses the interactive controls and respects the busy state", async () => {
  const { CommitOperationProgress } = await server.ssrLoadModule(
    "/src/CommitOperationControls.tsx",
  );
  const { I18nProvider } = await server.ssrLoadModule("/src/i18n.tsx");
  const session = { good: "old", bad: "new", current: "1234567890", result: [] };
  for (const busy of [false, true]) {
    const progress = createElement(CommitOperationProgress, {
      busy,
      changesShown: true,
      bisectControls: {},
      state: { kind: "bisect", active: true, bisect: session },
    });
    const markup = renderToStaticMarkup(
      createElement(I18nProvider, { initialLanguage: "en" }, progress),
    );
    const button = markup.match(/<button[^>]*>End bisect<\/button>/)?.[0];
    assert.ok(button, markup);
    assert.equal(button.includes("disabled"), busy);
    assert.match(markup, />old<.*>new</);
  }
});

test("recovery messages have no auto-dismiss timer", async () => {
  const api = await server.ssrLoadModule("/src/Toasts.tsx");
  const previous = globalThis.window;
  const delays = [];
  globalThis.window = { setTimeout: (_, delay) => delays.push(delay) };
  try {
    for (const duration of [null, 500, undefined]) {
      api.dismissToast(api.showToast({ text: "example", duration }));
    }
    assert.deepEqual(delays, [500, 3000]);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("interactive bisect distinguishes testing, a single result and skipped candidates", async () => {
  const { BisectBar } = await server.ssrLoadModule("/src/BisectControls.tsx");
  const { I18nProvider } = await server.ssrLoadModule("/src/i18n.tsx");
  const render = (updates) =>
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLanguage: "it" },
        createElement(BisectBar, {
          busy: false,
          changesShown: true,
          controls: {},
          session: {
            good: "good",
            bad: "bad",
            current: "0123456789abcdef",
            result: [],
            hasGood: true,
            hasBad: true,
            ...updates,
          },
        }),
      ),
    );
  const running = render({});
  for (const label of ["Good", "Bad", "Salta", "Dettagli", "Termina bisect"])
    assert.ok(running.includes(">" + label + "<"));
  assert.match(render({ hasBad: false }), /Indica|Scegli una revisione bad/);
  assert.match(render({ noCheckout: true }), /BISECT_HEAD/);
  const done = render({ result: ["abcdef012345"] });
  assert.match(done, /Primo commit bad/);
  assert.match(done, /abcdef0123/);
  assert.doesNotMatch(done, />Good<|>Bad<|>Salta</);
  assert.match(render({ result: ["abc", "def"] }), /2 possibili/);
});
