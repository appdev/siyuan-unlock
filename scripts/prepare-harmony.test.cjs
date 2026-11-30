const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');

const installedTools = process.env.HARMONY_TOOLS_HOME;
assert.ok(installedTools, 'Set HARMONY_TOOLS_HOME to the SDK tools directory containing hvigor/');

test('prepares JSON5 without retaining upstream signing paths; refuses mismatched inputs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-harmony-'));
  try {
    const harmony = path.join(root, 'harmony');
    const goRoot = path.join(root, 'go');
    const tools = path.join(root, 'command-line-tools');
    fs.mkdirSync(path.join(tools, 'sdk/default'), {recursive: true});
    fs.symlinkSync(path.resolve(installedTools, 'hvigor'), path.join(tools, 'hvigor'), 'dir');
    const sdkFile = path.join(tools, 'sdk/default/sdk-pkg.json');
    fs.writeFileSync(sdkFile, JSON.stringify({data: {platformVersion: '26.0.0'}}));
    fs.mkdirSync(path.join(harmony, 'AppScope'), {recursive: true});
    fs.mkdirSync(path.join(goRoot, 'src/net'), {recursive: true});
    fs.writeFileSync(path.join(harmony, 'AppScope/app.json5'), '{app: {versionName: "3.8.12",},}');
    const profileFile = path.join(harmony, 'build-profile.json5');
    const profile = `{
      // SDK and native settings must survive preparation.
      app: {
        signingConfigs: [{name: 'default', material: {storeFile: 'D:/private.p12'}}],
        products: [{name: 'default', signingConfig: 'default', targetSdkVersion: '26.0.0'},
                   {name: 'debug', signingConfig: 'debug'}],
      },
      modules: [{name: 'entry'}],
    }`;
    fs.writeFileSync(profileFile, profile);
    const resolverFile = path.join(goRoot, 'src/net/cgo_resold.go');
    fs.writeFileSync(resolverFile, 'C.getnameinfo(sa, salen, host, C.size_t(len(b)), nil, 0, flags)');
    const run = version => spawnSync(process.execPath,
      [path.join(__dirname, 'prepare-harmony.cjs'), harmony, tools, goRoot, version], {encoding: 'utf8'});

    const mismatch = run('v3.8.11');
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /shell version must match/);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), profile);
    assert.match(fs.readFileSync(resolverFile, 'utf8'), /C\.size_t/);

    const success = run('v3.8.12');
    assert.equal(success.status, 0, success.stderr);
    const prepared = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
    assert.deepEqual(prepared.app.signingConfigs, []);
    assert.ok(prepared.app.products.every(product => !('signingConfig' in product)));
    assert.equal(prepared.app.products[0].targetSdkVersion, '26.0.0');
    assert.deepEqual(prepared.modules, [{name: 'entry'}]);
    assert.match(fs.readFileSync(resolverFile, 'utf8'), /C\.socklen_t\(len\(b\)\)/);
    assert.equal(fs.readFileSync(path.join(harmony, 'local.properties'), 'utf8'),
      `hwsdk.dir=${path.resolve(tools, 'sdk')}\n`);
    assert.equal(run('v3.8.12').status, 0, 'Preparation must be repeatable');

    fs.writeFileSync(sdkFile, JSON.stringify({data: {platformVersion: '5.1.0'}}));
    fs.writeFileSync(profileFile, profile);
    const wrongSdk = run('v3.8.12');
    assert.notEqual(wrongSdk.status, 0);
    assert.match(wrongSdk.stderr, /SDK must match/);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), profile);
    fs.writeFileSync(sdkFile, JSON.stringify({data: {platformVersion: '26.0.0'}}));

    fs.writeFileSync(resolverFile, 'changed upstream resolver');
    fs.writeFileSync(profileFile, profile);
    const unsupported = run('v3.8.12');
    assert.notEqual(unsupported.status, 0);
    assert.match(unsupported.stderr, /Unsupported Go resolver/);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), profile);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
