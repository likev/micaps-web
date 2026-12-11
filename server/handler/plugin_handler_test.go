package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"micaps-web/config"
)

func setupTestPluginsDir(t *testing.T, extraNetwork []string) (string, *PluginHandler) {
	t.Helper()
	tmpDir := t.TempDir()

	// Valid plugin with localFiles + network permissions
	pDir := filepath.Join(tmpDir, "demo-plugin")
	dataDir := filepath.Join(pDir, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := map[string]interface{}{
		"manifestVersion": 1,
		"id":              "demo-plugin",
		"name":            "Demo Plugin",
		"version":         "1.0.0",
		"entry":           "index.js",
		"permissions": map[string]interface{}{
			"network":    extraNetwork,
			"localFiles": true,
		},
	}
	mBytes, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(pDir, "plugin.json"), mBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pDir, "index.js"), []byte("export default { activate() {} };"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pDir, "style.css"), []byte(".box { color: red; }"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "points.json"), []byte(`[{"lon":116.4,"lat":39.9,"val":23.5}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pDir, ".secret"), []byte("top-secret"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Ignored underscore folder
	ignDir := filepath.Join(tmpDir, "_ignored")
	_ = os.MkdirAll(ignDir, 0o755)
	_ = os.WriteFile(filepath.Join(ignDir, "plugin.json"), []byte(`{"id":"_ignored","name":"Ignored"}`), 0o644)

	cfg := &config.Config{
		PluginsDir:       tmpDir,
		PluginProxyMode:  "allowlist",
		PluginAllowLocal: true,
	}
	return tmpDir, NewPluginHandler(cfg)
}

func TestPluginDiscoveryReloadAndToggle(t *testing.T) {
	tmpDir, h := setupTestPluginsDir(t, []string{"https://api.open-meteo.com/*"})

	// List
	req := httptest.NewRequest(http.MethodGet, "/api/plugins", nil)
	rec := httptest.NewRecorder()
	h.ListHandler(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	var listResp struct {
		Plugins []PluginRecord `json:"plugins"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Plugins) != 1 || listResp.Plugins[0].ID != "demo-plugin" || !listResp.Plugins[0].Enabled {
		t.Fatalf("unexpected plugin list: %+v", listResp.Plugins)
	}

	// Toggle off
	toggleReq := httptest.NewRequest(http.MethodPost, "/api/plugins/demo-plugin/toggle", bytes.NewBufferString(`{"enabled":false}`))
	toggleRec := httptest.NewRecorder()
	h.PluginAPIHandler(toggleRec, toggleReq)
	if toggleRec.Code != http.StatusOK {
		t.Fatalf("toggle failed: %d %s", toggleRec.Code, toggleRec.Body.String())
	}

	// Disabled plugin cannot list files
	filesReq := httptest.NewRequest(http.MethodGet, "/api/plugins/demo-plugin/files", nil)
	filesRec := httptest.NewRecorder()
	h.PluginAPIHandler(filesRec, filesReq)
	if filesRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for disabled plugin files, got %d", filesRec.Code)
	}

	// Add a second plugin on disk and hot-reload
	p2Dir := filepath.Join(tmpDir, "second-plugin")
	_ = os.MkdirAll(p2Dir, 0o755)
	_ = os.WriteFile(filepath.Join(p2Dir, "plugin.json"), []byte(`{"manifestVersion":1,"id":"second-plugin","name":"Second"}`), 0o644)
	_ = os.WriteFile(filepath.Join(p2Dir, "index.js"), []byte(`export default {};`), 0o644)

	reloadReq := httptest.NewRequest(http.MethodPost, "/api/plugins/reload", nil)
	reloadRec := httptest.NewRecorder()
	h.ReloadHandler(reloadRec, reloadReq)
	if reloadRec.Code != http.StatusOK {
		t.Fatalf("reload failed: %d", reloadRec.Code)
	}
	var reloadResp struct {
		Plugins []PluginRecord `json:"plugins"`
	}
	_ = json.Unmarshal(reloadRec.Body.Bytes(), &reloadResp)
	if len(reloadResp.Plugins) != 2 {
		t.Fatalf("expected 2 plugins after reload, got %d", len(reloadResp.Plugins))
	}
	// State override persisted across reload
	for _, p := range reloadResp.Plugins {
		if p.ID == "demo-plugin" && p.Enabled {
			t.Fatalf("expected demo-plugin to remain disabled after reload")
		}
		if p.ID == "second-plugin" && !p.Enabled {
			t.Fatalf("expected second-plugin to be enabled")
		}
	}
}

func TestPluginStaticServingAndPathJail(t *testing.T) {
	tmpDir, h := setupTestPluginsDir(t, nil)

	// Serve index.js
	req := httptest.NewRequest(http.MethodGet, "/plugins/demo-plugin/index.js", nil)
	rec := httptest.NewRecorder()
	h.StaticHandler(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for index.js, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("expected javascript content-type, got %q", rec.Header().Get("Content-Type"))
	}

	// Serve data/points.json
	req2 := httptest.NewRequest(http.MethodGet, "/plugins/demo-plugin/data/points.json", nil)
	rec2 := httptest.NewRecorder()
	h.StaticHandler(rec2, req2)
	if rec2.Code != http.StatusOK || !strings.Contains(rec2.Body.String(), "116.4") {
		t.Fatalf("expected points.json content, got %d %s", rec2.Code, rec2.Body.String())
	}

	// List files API
	reqFiles := httptest.NewRequest(http.MethodGet, "/api/plugins/demo-plugin/files", nil)
	recFiles := httptest.NewRecorder()
	h.PluginAPIHandler(recFiles, reqFiles)
	if recFiles.Code != http.StatusOK || !strings.Contains(recFiles.Body.String(), "points.json") {
		t.Fatalf("expected files list with points.json, got %d %s", recFiles.Code, recFiles.Body.String())
	}

	// Reject hidden dotfile
	reqDot := httptest.NewRequest(http.MethodGet, "/plugins/demo-plugin/.secret", nil)
	recDot := httptest.NewRecorder()
	h.StaticHandler(recDot, reqDot)
	if recDot.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for dotfile, got %d", recDot.Code)
	}

	// Reject traversal
	reqTrav := httptest.NewRequest(http.MethodGet, "/plugins/demo-plugin/../.state.json", nil)
	recTrav := httptest.NewRecorder()
	h.StaticHandler(recTrav, reqTrav)
	if recTrav.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for traversal, got %d", recTrav.Code)
	}

	// Reject symlink escaping plugin directory
	outsideFile := filepath.Join(tmpDir, "outside.txt")
	_ = os.WriteFile(outsideFile, []byte("escaped"), 0o644)
	symPath := filepath.Join(tmpDir, "demo-plugin", "escape.txt")
	if err := os.Symlink(outsideFile, symPath); err == nil {
		reqSym := httptest.NewRequest(http.MethodGet, "/plugins/demo-plugin/escape.txt", nil)
		recSym := httptest.NewRecorder()
		h.StaticHandler(recSym, reqSym)
		if recSym.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for escaping symlink, got %d", recSym.Code)
		}
	}
}

func TestMatchNetworkPattern(t *testing.T) {
	cases := []struct {
		pattern string
		target  string
		want    bool
	}{
		{"https://api.open-meteo.com/*", "https://api.open-meteo.com/v1/forecast?lat=39", true},
		{"https://api.open-meteo.com/*", "https://api.open-meteo.com.evil.com/v1/forecast", false},
		{"https://api.open-meteo.com/*", "http://api.open-meteo.com/v1/forecast", false},
		{"http://127.0.0.1:5000/*", "http://127.0.0.1:5000/api/grid?lead=24", true},
		{"http://127.0.0.1:5000/*", "http://127.0.0.1:5001/api/grid", false},
		{"http://192.168.1.*:*/api/*", "http://192.168.1.42:8080/api/points", true},
		{"https://*.example.com/*", "https://sub.example.com/data.json", true},
		{"file:///etc/passwd", "file:///etc/passwd", false},
	}
	for _, tc := range cases {
		if got := MatchNetworkPattern(tc.pattern, tc.target); got != tc.want {
			t.Errorf("MatchNetworkPattern(%q, %q) = %v, want %v", tc.pattern, tc.target, got, tc.want)
		}
	}
}

func TestPluginProxyLocalAllowlistAndSecurity(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect-evil" {
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"source":"local-server"}`))
	}))
	defer upstream.Close()

	_, h := setupTestPluginsDir(t, []string{upstream.URL + "/*", "http://169.254.169.254/*"})

	// 1. Allowed local server URL succeeds
	proxyURL := "/api/plugins/demo-plugin/proxy?url=" + url.QueryEscape(upstream.URL+"/api/points")
	req := httptest.NewRequest(http.MethodGet, proxyURL, nil)
	rec := httptest.NewRecorder()
	h.PluginAPIHandler(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"local-server"`) {
		t.Fatalf("expected 200 from local proxy, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Undeclared host is rejected (403)
	badReq := httptest.NewRequest(http.MethodGet, "/api/plugins/demo-plugin/proxy?url="+url.QueryEscape("https://example.org/secret"), nil)
	badRec := httptest.NewRecorder()
	h.PluginAPIHandler(badRec, badReq)
	if badRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for undeclared host, got %d", badRec.Code)
	}

	// 3. Cloud metadata IP is ALWAYS blocked even if listed in plugin.json
	metaReq := httptest.NewRequest(http.MethodGet, "/api/plugins/demo-plugin/proxy?url="+url.QueryEscape("http://169.254.169.254/latest/meta-data/"), nil)
	metaRec := httptest.NewRecorder()
	h.PluginAPIHandler(metaRec, metaReq)
	if metaRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for metadata IP, got %d", metaRec.Code)
	}

	// 4. Redirect to metadata IP is blocked
	redirReq := httptest.NewRequest(http.MethodGet, "/api/plugins/demo-plugin/proxy?url="+url.QueryEscape(upstream.URL+"/redirect-evil"), nil)
	redirRec := httptest.NewRecorder()
	h.PluginAPIHandler(redirRec, redirReq)
	if redirRec.Code == http.StatusOK {
		t.Fatalf("expected redirect to metadata IP to fail, got 200")
	}

	// 5. When PluginAllowLocal is false, loopback is blocked
	h.Cfg.PluginAllowLocal = false
	localBlockedReq := httptest.NewRequest(http.MethodGet, proxyURL, nil)
	localBlockedRec := httptest.NewRecorder()
	h.PluginAPIHandler(localBlockedRec, localBlockedReq)
	if localBlockedRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when PluginAllowLocal=false, got %d", localBlockedRec.Code)
	}
}
