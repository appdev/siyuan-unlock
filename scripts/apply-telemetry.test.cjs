const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');

const upstream = process.env.SIYUAN_TELEMETRY_TEST_UPSTREAM;
assert.ok(upstream, 'Set SIYUAN_TELEMETRY_TEST_UPSTREAM to a clean v3.8.12 source checkout');
const repo = path.resolve(__dirname, '..');
const patch = fs.readFileSync(path.join(repo, 'patches/siyuan/anonymous-telemetry.patch'), 'utf8');
const files = [...patch.matchAll(/^--- a\/(.+)$/gm)].map(match => match[1]);

test('injects only Release IDs, keeps other builds offline and refuses repeated application', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siyuan-telemetry-test-'));
  try {
    for (const build of [
      {name: 'development', release: false, appID: '00000000-0000-4000-8000-000000000001'},
      {name: 'release-unset', release: true},
      {name: 'release-empty', release: true, appID: ''},
      {name: 'release-configured', release: true, appID: '00000000-0000-4000-8000-000000000001'},
    ]) {
      const target = path.join(root, build.name);
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(target, file)), {recursive: true});
        fs.copyFileSync(path.join(upstream, file), path.join(target, file));
      }
      assert.equal(spawnSync('git', ['init', '-q', target]).status, 0);
      const run = (id, release = build.release) => {
        const env = {...process.env};
        delete env.VITE_TELEMETRYDECK_APP_ID;
        if (id !== undefined) env.VITE_TELEMETRYDECK_APP_ID = id;
        return spawnSync('bash', [path.join(__dirname, 'apply-telemetry.sh'), target, ...(release ? ['--release'] : [])], {
          env, encoding: 'utf8',
        });
      };
      const config = path.join(target, 'kernel/telemetry/app_id.go');
      const original = fs.readFileSync(path.join(target, files[0]), 'utf8');
      for (const bad of ['invalid', '$(touch injected)', '"; panic("injected")']) {
        assert.notEqual(run(bad, true).status, 0);
        assert.equal(fs.existsSync(config), false);
        assert.equal(fs.readFileSync(path.join(target, files[0]), 'utf8'), original);
      }
      const applied = run(build.appID);
      assert.equal(applied.status, 0, applied.stderr);
      const expectedID = build.release ? build.appID || '' : '';
      if (expectedID) {
        assert.equal(fs.readFileSync(config, 'utf8'), `package telemetry\n\nfunc init() { AppID = "${expectedID}" }\n`);
        assert.equal(spawnSync('git', ['-C', target, 'check-ignore', '--quiet', 'kernel/telemetry/app_id.go']).status, 0);
      } else {
        assert.equal(fs.existsSync(config), false);
      }
      fs.writeFileSync(path.join(target, 'kernel/telemetry/release_config_test.go'), `package telemetry
import ("encoding/json"; "net/http"; "net/http/httptest"; "os"; "path/filepath"; "testing"; "time")
func TestReleaseBuildConfiguration(t *testing.T) {
  if AppID != ${JSON.stringify(expectedID)} { t.Fatalf("unexpected configured AppID: %q", AppID) }
  received := make(chan signal, 1)
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    var batch []signal
    if err := json.NewDecoder(r.Body).Decode(&batch); err != nil || len(batch) != 1 { t.Error("invalid signal"); return }
    received <- batch[0]
  }))
  defer server.Close()
  idPath := filepath.Join(t.TempDir(), "telemetry.id")
  client := New(AppID, idPath, func() bool { return true }, "3.8.12", "darwin", "std")
  client.endpoint = server.URL
  client.Track("app.launched", "")
  if AppID == "" {
    if _, err := os.Stat(idPath); !os.IsNotExist(err) { t.Fatal("unconfigured build created an identity") }
    return
  }
  select {
  case event := <-received:
    if event.AppID != AppID || event.IsTestMode { t.Fatal("Release event must use configured app and production mode") }
  case <-time.After(time.Second): t.Fatal("Release event missing")
  }
}
`);
      const checked = spawnSync('go', ['test', '-run', '^TestReleaseBuildConfiguration$', './kernel/telemetry'], {
        cwd: target, env: {...process.env, GO111MODULE: 'off', GOWORK: 'off'}, encoding: 'utf8',
      });
      assert.equal(checked.status, 0, checked.stdout + checked.stderr);
      assert.match(fs.readFileSync(path.join(target, 'kernel/model/sync.go'), 'utf8'), /trackCloudSyncUsage\(snapshot.Provider\)/);
      const after = fs.readFileSync(path.join(target, files[0]), 'utf8');
      assert.notEqual(run(build.appID).status, 0);
      assert.equal(fs.readFileSync(path.join(target, files[0]), 'utf8'), after);
    }
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
