#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');

const [harmony, tools, goRoot, version] = process.argv.slice(2);
assert.ok(harmony && tools && goRoot && version,
  'Usage: node scripts/prepare-harmony.cjs <harmony> <command-line-tools> <isolated Go root> <version>');

// Reuse Hvigor's JSON5 parser rather than evaluating upstream configuration as JavaScript.
const sdkRequire = createRequire(path.resolve(tools, 'hvigor/hvigor/package.json'));
const {parseJsonText} = sdkRequire('@ohos/hvigor-common');
const readConfig = file => parseJsonText(fs.readFileSync(path.join(harmony, file), 'utf8'));
const app = readConfig('AppScope/app.json5');
assert.equal(app.app.versionName, version.replace(/^v/, ''),
  'Harmony shell version must match the SiYuan release');
const profile = readConfig('build-profile.json5');
const product = profile.app.products.find(product => product.name === 'default');
assert.ok(product, 'Harmony shell must have a default product');
const sdk = JSON.parse(fs.readFileSync(path.join(tools, 'sdk/default/sdk-pkg.json'), 'utf8'));
assert.equal(sdk.data.platformVersion, product.targetSdkVersion.split('(')[0],
  'Command-line tools SDK must match the Harmony shell targetSdkVersion');

// musl getnameinfo uses socklen_t; upstream Go's Android path assumes Bionic's size_t.
const resolverFile = path.join(goRoot, 'src/net/cgo_resold.go');
const resolver = fs.readFileSync(resolverFile, 'utf8');
const before = 'C.size_t(len(b))';
const after = 'C.socklen_t(len(b))';
assert.ok(resolver.includes(before) || resolver.includes(after),
  'Unsupported Go resolver: review the Harmony getnameinfo adaptation');

// A fresh checkout contains upstream signing paths. Set local signing after preparation.
profile.app.signingConfigs = [];
for (const product of profile.app.products) {
  delete product.signingConfig;
}
fs.writeFileSync(path.join(harmony, 'build-profile.json5'), JSON.stringify(profile, null, 2) + '\n');
fs.writeFileSync(path.join(harmony, 'local.properties'),
  `hwsdk.dir=${path.resolve(tools, 'sdk')}\n`);
fs.writeFileSync(resolverFile, resolver.replace(before, after));
console.log(`Prepared Harmony ${app.app.versionName} with the local SDK and isolated Go toolchain`);
