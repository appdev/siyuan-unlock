// SPDX-License-Identifier: AGPL-3.0-or-later
package telemetry

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// AppID is populated by apply-telemetry.sh. Unconfigured builds never send events.
var AppID = ""

type signal struct {
	AppID      string            `json:"appID"`
	ClientUser string            `json:"clientUser"`
	Type       string            `json:"type"`
	Payload    map[string]string `json:"payload"`
	IsTestMode bool              `json:"isTestMode"`
}

type Client struct {
	appID, idPath          string
	enabled                func() bool
	version, os, container string
	endpoint               string
	http                   *http.Client
	mu                     sync.Mutex
	user                   string
	sent                   map[string]string
}

func New(appID, idPath string, enabled func() bool, version, operatingSystem, container string) *Client {
	return &Client{
		appID: appID, idPath: idPath, enabled: enabled,
		version: version, os: operatingSystem, container: container,
		endpoint: "https://nom.telemetrydeck.com/v2/",
		http: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		sent: make(map[string]string),
	}
}

// Track records only launches and successful cloud syncs, at most once per UTC day/provider.
// shortcut: deduplication is in memory, restarts may resend; count distinct users in the dashboard.
func (c *Client) Track(event, provider string) {
	if c == nil || c.appID == "" || !c.enabled() {
		return
	}
	if event != "app.launched" && event != "feature.sync.completed" {
		return
	}
	if event == "feature.sync.completed" {
		switch provider {
		case "siyuan", "qingyu", "s3", "webdav":
		default:
			return
		}
	} else if provider != "" {
		return
	}
	c.mu.Lock()
	key, day := event+":"+provider, time.Now().UTC().Format("2006-01-02")
	if c.sent[key] == day {
		c.mu.Unlock()
		return
	}
	c.sent[key] = day
	c.mu.Unlock()
	go func() {
		if !c.send(event, provider) {
			c.mu.Lock()
			delete(c.sent, key)
			c.mu.Unlock()
		}
	}()
}

func (c *Client) send(event, provider string) bool {
	if !c.enabled() {
		return false
	}
	c.mu.Lock()
	if c.user == "" {
		raw, err := os.ReadFile(c.idPath)
		if os.IsNotExist(err) {
			raw = make([]byte, 32)
			if _, err = rand.Read(raw); err == nil {
				if err = os.MkdirAll(filepath.Dir(c.idPath), 0700); err == nil {
					var file *os.File
					file, err = os.OpenFile(c.idPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
					if err == nil {
						_, err = file.Write(raw)
						closeErr := file.Close()
						if err == nil {
							err = closeErr
						}
					} else if os.IsExist(err) {
						raw, err = os.ReadFile(c.idPath)
					}
				}
			}
		}
		if err == nil && len(raw) == 32 {
			hash := sha256.Sum256(append([]byte(c.appID+":"), raw...))
			c.user = hex.EncodeToString(hash[:])
		}
	}
	user := c.user
	c.mu.Unlock()
	if user == "" || !c.enabled() {
		return false
	}
	payload := map[string]string{
		"TelemetryDeck.AppInfo.version":        c.version,
		"TelemetryDeck.Device.operatingSystem": c.os,
		"siyuan.runtime":                       c.container,
	}
	if provider != "" {
		payload["siyuan.sync.provider"] = provider
	}
	body, err := json.Marshal([]signal{{c.appID, user, event, payload, false}})
	if err != nil {
		return false
	}
	request, err := http.NewRequest(http.MethodPost, c.endpoint, bytes.NewReader(body))
	if err != nil {
		return false
	}
	request.Header.Set("Content-Type", "application/json; charset=utf-8")
	response, err := c.http.Do(request)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	return response.StatusCode >= 200 && response.StatusCode < 300
}
