package handler

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestGzipMiddleware_DisabledByDefault(t *testing.T) {
	payload := strings.Repeat(`{"station":"54511","temp":12.3},`, 200)
	h := GzipMiddleware(false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(payload))
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/data/station", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if ce := rec.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("expected no Content-Encoding when disabled, got %q", ce)
	}
	if rec.Body.String() != payload {
		t.Fatalf("body mismatch when gzip disabled")
	}
}

func TestGzipMiddleware_CompressesJSONAndBinaryGrid(t *testing.T) {
	payload := strings.Repeat(`{"station":"54511","temp":12.3,"slp":1013.2},`, 300)
	h := GzipMiddleware(true, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/data/grid/binary" {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			_, _ = w.Write([]byte(payload))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(payload))
	}))

	for _, p := range []string{"/api/data/station", "/api/data/grid/binary"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.Header.Set("Accept-Encoding", "gzip, br")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if ce := rec.Header().Get("Content-Encoding"); ce != "gzip" {
			t.Fatalf("%s: expected Content-Encoding=gzip, got %q", p, ce)
		}
		if vary := rec.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
			t.Fatalf("%s: expected Vary to contain Accept-Encoding, got %q", p, vary)
		}
		if rec.Body.Len() >= len(payload) {
			t.Fatalf("%s: expected compressed body (%d) < raw (%d)", p, rec.Body.Len(), len(payload))
		}
		gr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
		if err != nil {
			t.Fatalf("%s: gzip.NewReader failed: %v", p, err)
		}
		got, err := io.ReadAll(gr)
		_ = gr.Close()
		if err != nil {
			t.Fatalf("%s: gunzip read failed: %v", p, err)
		}
		if string(got) != payload {
			t.Fatalf("%s: decompressed body mismatch", p)
		}
	}
}

func TestGzipMiddleware_SkipsRangeStreamingAndAlreadyCompressed(t *testing.T) {
	raw := bytes.Repeat([]byte("ABCDEF0123456789"), 200)
	h := GzipMiddleware(true, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/data/timeheight/profile":
			w.Header().Set("Content-Type", "application/x-ndjson")
		case "/api/data/image":
			w.Header().Set("Content-Type", "image/png")
		case "/api/already-gz":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "gzip")
		case "/api/no-content":
			w.WriteHeader(http.StatusNoContent)
			return
		default:
			w.Header().Set("Content-Type", "application/octet-stream")
		}
		_, _ = w.Write(raw)
	}))

	cases := []struct {
		name   string
		path   string
		header map[string]string
		wantCE string
	}{
		{"pmtiles", "/map-china.pmtiles", map[string]string{"Accept-Encoding": "gzip"}, ""},
		{"range header", "/api/data/grid/binary", map[string]string{"Accept-Encoding": "gzip", "Range": "bytes=0-100"}, ""},
		{"ndjson profile stream", "/api/data/timeheight/profile", map[string]string{"Accept-Encoding": "gzip"}, ""},
		{"image png", "/api/data/image", map[string]string{"Accept-Encoding": "gzip"}, ""},
		{"q=0 rejected", "/api/data/grid/binary", map[string]string{"Accept-Encoding": "gzip;q=0"}, ""},
		{"no accept-encoding", "/api/data/grid/binary", nil, ""},
		{"204 no content", "/api/no-content", map[string]string{"Accept-Encoding": "gzip"}, ""},
		{"already encoded", "/api/already-gz", map[string]string{"Accept-Encoding": "gzip"}, "gzip"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			for k, v := range tc.header {
				req.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if ce := rec.Header().Get("Content-Encoding"); ce != tc.wantCE {
				t.Fatalf("expected Content-Encoding=%q, got %q", tc.wantCE, ce)
			}
			if tc.path != "/api/no-content" && !bytes.Equal(rec.Body.Bytes(), raw) {
				t.Fatalf("expected unmodified raw bytes")
			}
		})
	}
}
