// Check the actual bundled form against the combined nonce/ciphertext/tag format used by CryptoKit.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const lang of ['en', 'fr', 'it', 'pl']) {
    const file = path.resolve(process.argv[2] || path.join(__dirname, '../../ios/AuraTV/WebAssets/helper'), 'phone-' + lang + '.html');
    const html = fs.readFileSync(file, 'utf8');
    assert(html.includes('x.send(window.sealSubmission(b))'));
    assert(!html.includes('x.send(JSON.stringify(b))'));
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => new vm.Script(m[1]));
    const key = crypto.randomBytes(32);
    const context = {
        window: {}, crypto: crypto.webcrypto, TextEncoder, Uint8Array, atob, btoa,
        location: {hash: '#' + key.toString('base64'), pathname: '/', search: '?k=example'},
        history: {replaceState(a, b, url) { assert.equal(url, '/?k=example'); }},
        document: {createElement: () => ({}), getElementById: () => ({before() {}})}
    };
    scripts[0].runInNewContext(context);
    const payload = {k:'example', pass:'test + / = é', type:'xtream'};
    const sealed = JSON.parse(context.window.sealSubmission(payload));
    assert.deepEqual(Object.keys(sealed), ['sealed']);
    const data = Buffer.from(sealed.sealed, 'base64');
    const reader = crypto.createDecipheriv('chacha20-poly1305', key, data.subarray(0,12), {authTagLength:16});
    reader.setAuthTag(data.subarray(-16));
    const decoded = Buffer.concat([reader.update(data.subarray(12,-16)), reader.final()]);
    assert.deepEqual(JSON.parse(decoded.toString()), payload);
}
console.log('All four iOS QR setup forms passed');
