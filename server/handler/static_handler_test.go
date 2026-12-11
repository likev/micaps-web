package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"micaps-web/config"
)

func TestPMTilesHandler_AllProfiles(t *testing.T) {
	// Create a dummy temp directory with PMTiles dummy files
	tempDir := t.TempDir()
	files := []string{"map-china.pmtiles", "map-global.pmtiles", "map-china-district.pmtiles"}
	dummyContent := []byte("PMTILES_TEST_HEADER_CONTENT_BYTES_1234567890")
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(tempDir, f), dummyContent, 0644); err != nil {
			t.Fatalf("Failed to create dummy test file %s: %v", f, err)
		}
	}

	cfg := &config.Config{
		PMTilesPath: filepath.Join(tempDir, "map-china.pmtiles"),
		StaticDir:   tempDir,
	}
	h := &StaticHandler{Cfg: cfg}

	for _, f := range files {
		req := httptest.NewRequest("GET", "/"+f, nil)
		rec := httptest.NewRecorder()

		h.PMTilesHandler(rec, req)

		if rec.Code != http.StatusOK {
			t.Errorf("Expected 200 OK for %s, got %d", f, rec.Code)
		}

		if rec.Header().Get("Accept-Ranges") != "bytes" {
			t.Errorf("Expected Accept-Ranges: bytes for %s, got %s", f, rec.Header().Get("Accept-Ranges"))
		}

		if rec.Body.String() != string(dummyContent) {
			t.Errorf("Expected body %q, got %q", string(dummyContent), rec.Body.String())
		}
	}

	// Test Range Request (HTTP 206)
	req := httptest.NewRequest("GET", "/map-global.pmtiles", nil)
	req.Header.Set("Range", "bytes=0-6")
	rec := httptest.NewRecorder()
	h.PMTilesHandler(rec, req)

	if rec.Code != http.StatusPartialContent {
		t.Errorf("Expected 206 Partial Content for range request, got %d", rec.Code)
	}
	if rec.Body.String() != "PMTILES" {
		t.Errorf("Expected 'PMTILES', got %q", rec.Body.String())
	}
}

func TestSPAHandler_PMTilesDelegation(t *testing.T) {
	tempDir := t.TempDir()
	f := "map-china.pmtiles"
	dummyContent := []byte("PMTILES_TEST_DATA")
	if err := os.WriteFile(filepath.Join(tempDir, f), dummyContent, 0644); err != nil {
		t.Fatalf("Failed to create dummy file: %v", err)
	}

	cfg := &config.Config{
		PMTilesPath: filepath.Join(tempDir, f),
		StaticDir:   tempDir,
	}
	h := &StaticHandler{Cfg: cfg}

	req := httptest.NewRequest("GET", "/map-china.pmtiles", nil)
	rec := httptest.NewRecorder()
	h.SPAHandler(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("Expected 200 OK via SPAHandler fallback, got %d", rec.Code)
	}
	if rec.Header().Get("Accept-Ranges") != "bytes" {
		t.Errorf("Expected Accept-Ranges: bytes, got %s", rec.Header().Get("Accept-Ranges"))
	}
}

func TestPMTilesHandler_ConfigInServer(t *testing.T) {
	tempDir := t.TempDir()
	customPMTiles := filepath.Join(tempDir, "custom-district.pmtiles")
	customContent := []byte("PMTILES_CUSTOM_DISTRICT_DATA")
	if err := os.WriteFile(customPMTiles, customContent, 0644); err != nil {
		t.Fatalf("Failed to create custom file: %v", err)
	}

	// Server configured with custom PMTiles
	cfg := &config.Config{
		PMTilesPath: customPMTiles,
		StaticDir:   tempDir,
	}
	h := &StaticHandler{Cfg: cfg}

	// Client requests default /map-china.pmtiles endpoint
	req := httptest.NewRequest("GET", "/map-china.pmtiles", nil)
	rec := httptest.NewRecorder()
	h.PMTilesHandler(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("Expected 200 OK, got %d", rec.Code)
	}
	if rec.Body.String() != string(customContent) {
		t.Errorf("Expected body to be custom configured file %q, got %q", string(customContent), rec.Body.String())
	}
}

func TestStatusHandler_IncludesPrefetchAndThCache(t *testing.T) {
	cfg := &config.Config{
		CassandraHost: "127.0.0.1",
		CassandraPort: 9042,
	}
	h := &StaticHandler{Cfg: cfg}

	req := httptest.NewRequest("GET", "/api/status", nil)
	rec := httptest.NewRecorder()
	h.StatusHandler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", rec.Code)
	}

	var resp map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}

	if _, ok := resp["thCache"]; !ok {
		t.Errorf("expected thCache in status response")
	}
	prefetchStats, ok := resp["prefetch"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected prefetch in status response")
	}
	for _, field := range []string{"queued", "running", "warmed", "failed", "dropped", "negativeHits"} {
		if _, exists := prefetchStats[field]; !exists {
			t.Errorf("missing field %s in prefetch status", field)
		}
	}
}

func TestSPAHandler_IndexHTMLNoCache(t *testing.T) {
	tempDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(tempDir, "index.html"), []byte("<!doctype html><html></html>"), 0644); err != nil {
		t.Fatalf("failed to write index.html: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(tempDir, "assets"), 0755); err != nil {
		t.Fatalf("failed to mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tempDir, "assets", "app-abc123.js"), []byte("console.log(1);"), 0644); err != nil {
		t.Fatalf("failed to write asset: %v", err)
	}

	h := &StaticHandler{Cfg: &config.Config{StaticDir: tempDir}}

	for _, urlPath := range []string{"/", "/some/spa/route"} {
		req := httptest.NewRequest("GET", urlPath, nil)
		rec := httptest.NewRecorder()
		h.SPAHandler(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: expected 200 OK, got %d", urlPath, rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
			t.Errorf("%s: expected Cache-Control=no-cache, got %q", urlPath, got)
		}
	}

	reqIdx := httptest.NewRequest("GET", "/index.html", nil)
	recIdx := httptest.NewRecorder()
	h.SPAHandler(recIdx, reqIdx)
	if recIdx.Code != http.StatusMovedPermanently && recIdx.Code != http.StatusOK {
		t.Fatalf("/index.html: expected 301 or 200, got %d", recIdx.Code)
	}
	if got := recIdx.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("/index.html: expected Cache-Control=no-cache, got %q", got)
	}

	reqAsset := httptest.NewRequest("GET", "/assets/app-abc123.js", nil)
	recAsset := httptest.NewRecorder()
	h.SPAHandler(recAsset, reqAsset)
	if recAsset.Code != http.StatusOK {
		t.Fatalf("asset: expected 200 OK, got %d", recAsset.Code)
	}
	if got := recAsset.Header().Get("Cache-Control"); got == "no-cache" {
		t.Errorf("hashed asset should not force no-cache, got %q", got)
	}
}
