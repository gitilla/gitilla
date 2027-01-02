import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());

test('signatures forgotten while the first ones are being read are asked again', async () => {
  const calls = [];
  // The little that React needs to run a component that draws nothing.
  const document = { nodeType: 9, addEventListener() {} };
  const container = { nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: document, addEventListener() {}, textContent: '' };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { document, HTMLIFrameElement: class {}, __TAURI_INTERNALS__: { invoke: (_, { ids }) => new Promise((answer) => calls.push((status) => answer(ids.map((id) => ({ id, status, signer: '', key: '' }))))) } };
  const { forgetSignatures, useSignatures } = await server.ssrLoadModule('/src/commitSignatures.ts');
  let shown;
  const ids = ['a'];
  const Graph = () => { shown = useSignatures('/repository', ids); return null; };
  const root = createRoot(container);
  await act(async () => root.render(createElement(Graph)));
  assert.equal(calls.length, 1);
  await act(async () => forgetSignatures());
  assert.equal(calls.length, 2);
  // The answer from before is dropped.
  await act(async () => calls[0]('unknown'));
  assert.equal(shown.get('a'), undefined);
  await act(async () => calls[1]('verified'));
  assert.equal(shown.get('a').status, 'verified');
  await act(async () => root.unmount());
});
