package telemetry

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sync/atomic"
	"testing"
	"time"
)

func TestAnonymousIdentityAndPayload(t *testing.T) {
	var events []signal
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json; charset=utf-8" {
			t.Error("unexpected request")
		}
		var batch []signal
		if err := json.NewDecoder(r.Body).Decode(&batch); err != nil {
			t.Error(err)
		}
		events = append(events, batch...)
	}))
	defer server.Close()
	idPath := filepath.Join(t.TempDir(), "private", "telemetry.id")
	newClient := func(appID string) *Client {
		c := New(appID, idPath, func() bool { return true }, "3.8.12", "darwin", "std")
		c.endpoint = server.URL
		return c
	}
	first, second := newClient("test-app"), newClient("test-app")
	if !first.send("app.launched", "") || !second.send("feature.sync.completed", "qingyu") {
		t.Fatal("event was not accepted")
	}
	if len(events) != 2 || events[0].ClientUser != events[1].ClientUser ||
		!regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(events[0].ClientUser) {
		t.Fatal("identity must be hashed and stable across sessions")
	}
	otherApp := newClient("other-app")
	if !otherApp.send("app.launched", "") || events[2].ClientUser == events[0].ClientUser {
		t.Fatal("app identities must be independent")
	}
	if len(events[0].Payload) != 3 || len(events[1].Payload) != 4 ||
		events[1].Payload["siyuan.sync.provider"] != "qingyu" {
		t.Fatal("payload must contain only version, platform, runtime and provider")
	}
	if events[0].IsTestMode || events[1].IsTestMode {
		t.Fatal("events must appear in production queries")
	}
	info, err := os.Stat(idPath)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("identity file must be private", err)
	}
}

func TestDisabledAndUnconfiguredDoNothing(t *testing.T) {
	for _, appID := range []string{"", "test-app"} {
		path := filepath.Join(t.TempDir(), "telemetry.id")
		c := New(appID, path, func() bool { return appID == "" }, "", "", "")
		c.Track("app.launched", "")
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("must not create identity")
		}
		c.mu.Lock()
		if len(c.sent) != 0 {
			t.Error("must not queue events")
		}
		c.mu.Unlock()
	}
}

func TestTrackDeduplicatesAndRejectsNonCloudEvents(t *testing.T) {
	var count atomic.Int32
	arrived := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		arrived <- struct{}{}
	}))
	defer server.Close()
	c := New("test-app", filepath.Join(t.TempDir(), "telemetry.id"), func() bool { return true }, "", "", "")
	c.endpoint = server.URL
	for range 20 {
		c.Track("feature.sync.completed", "qingyu")
	}
	select {
	case <-arrived:
	case <-time.After(time.Second):
		t.Fatal("missing sync event")
	}
	c.Track("feature.sync.completed", "local")
	c.Track("feature.sync.completed", "https://private.example")
	c.Track("note.created", "")
	c.Track("app.launched", "account@example.com")
	c.Track("feature.sync.completed", "s3")
	select {
	case <-arrived:
	case <-time.After(time.Second):
		t.Fatal("providers must be counted separately")
	}
	c.mu.Lock()
	if len(c.sent) != 2 {
		t.Error("unexpected event queued")
	}
	c.mu.Unlock()
	if count.Load() != 2 {
		t.Fatal("duplicate or private event sent")
	}
}

func TestFailureAndOptOutBeforeSend(t *testing.T) {
	var count atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer server.Close()
	var enabled atomic.Bool
	enabled.Store(true)
	c := New("test-app", filepath.Join(t.TempDir(), "telemetry.id"), enabled.Load, "", "", "")
	c.endpoint = server.URL
	if c.send("app.launched", "") {
		t.Fatal("server failure reported as success")
	}
	enabled.Store(false)
	if c.send("app.launched", "") || count.Load() != 1 {
		t.Fatal("opted-out event sent")
	}
	enabled.Store(true)
	c.endpoint = ":bad-url"
	if c.send("app.launched", "") {
		t.Fatal("invalid endpoint reported as success")
	}
	c.endpoint = server.URL
	server.Close()
	if c.send("app.launched", "") {
		t.Fatal("network failure reported as success")
	}
}

func TestDoesNotForwardIdentityToRedirect(t *testing.T) {
	var count atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { count.Add(1) }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	c := New("test-app", filepath.Join(t.TempDir(), "telemetry.id"), func() bool { return true }, "", "", "")
	c.endpoint = redirect.URL
	if c.send("app.launched", "") || count.Load() != 0 {
		t.Fatal("redirect forwarded the identity")
	}
}
