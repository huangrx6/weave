const assert = require('node:assert/strict');
const test = require('node:test');
const { devServer } = require('../../electron/main/core/dev-server.cjs');
const { isTrustedRendererUrl, rendererContentSecurityPolicy } = require('../../electron/main/core/web-security.cjs');

test.beforeEach(t => {
  const original = process.env.WEAVE_DEV_PORT;
  t.after(() => {
    if (original === undefined) delete process.env.WEAVE_DEV_PORT;
    else process.env.WEAVE_DEV_PORT = original;
  });
});

test('desktop development accepts a port only, with explicit values taking priority', () => {
  delete process.env.WEAVE_DEV_PORT;
  assert.equal(devServer().port, 5180);
  process.env.WEAVE_DEV_PORT = '5181';
  assert.equal(devServer().origin, 'http://127.0.0.1:5181');
  assert.equal(devServer('65535').wsOrigin, 'ws://127.0.0.1:65535');
  for (const value of ['', '0', '-1', '65536', '5e3', '1.2', '5181/path', 'localhost:5181']) {
    assert.throws(() => devServer(value), /开发端口/);
  }
});

test('renderer navigation and HMR use the selected loopback port only', () => {
  process.env.WEAVE_DEV_PORT = '5181';
  const options = { dev: true, devUrl: devServer().origin + '/' };
  assert.ok(isTrustedRendererUrl('http://127.0.0.1:5181/tools.html', options));
  assert.ok(!isTrustedRendererUrl('http://127.0.0.1:5180/', options));
  assert.match(rendererContentSecurityPolicy(options), /connect-src 'self' http:\/\/127\.0\.0\.1:5181 ws:\/\/127\.0\.0\.1:5181;/);
  assert.match(rendererContentSecurityPolicy(), /connect-src 'self';/);
});
