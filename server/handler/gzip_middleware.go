package handler

import (
	"compress/gzip"
	"io"
	"net/http"
	"path"
	"strings"
	"sync"
)

var gzipWriterPool = sync.Pool{
	New: func() interface{} {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

// GzipMiddleware optionally compresses HTTP responses with gzip when enabled
// and the client advertises Accept-Encoding: gzip.
// It skips Range requests, streaming NDJSON/SSE endpoints, PMTiles, and
// already-compressed media/archive payloads.
func GzipMiddleware(enabled bool, next http.Handler) http.Handler {
	if !enabled {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}
		if r.Header.Get("Range") != "" || r.Header.Get("Upgrade") != "" {
			next.ServeHTTP(w, r)
			return
		}
		if shouldSkipGzipPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}

		addVaryAcceptEncoding(w.Header())
		if !acceptsGzip(r.Header.Get("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		gzw := &gzipResponseWriter{ResponseWriter: w}
		defer gzw.Close()
		next.ServeHTTP(gzw, r)
	})
}

func acceptsGzip(header string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		segments := strings.Split(part, ";")
		enc := strings.ToLower(strings.TrimSpace(segments[0]))
		if enc != "gzip" {
			continue
		}
		// Reject explicit q=0 (e.g. "gzip;q=0" or "gzip; q=0.0")
		disabled := false
		for _, param := range segments[1:] {
			param = strings.ToLower(strings.TrimSpace(param))
			if strings.HasPrefix(param, "q=") {
				qVal := strings.TrimSpace(strings.TrimPrefix(param, "q="))
				if qVal == "0" || qVal == "0.0" || qVal == "0.00" || qVal == "0.000" {
					disabled = true
					break
				}
			}
		}
		if !disabled {
			return true
		}
	}
	return false
}

func addVaryAcceptEncoding(h http.Header) {
	for _, v := range h.Values("Vary") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "Accept-Encoding") {
				return
			}
		}
	}
	h.Add("Vary", "Accept-Encoding")
}

func shouldSkipGzipPath(reqPath string) bool {
	lower := strings.ToLower(reqPath)
	switch lower {
	case "/api/data/image",
		"/api/data/timeheight/profile",
		"/api/data/lineheight/profile",
		"/api/data/hovmoller/profile":
		return true
	}
	switch strings.ToLower(path.Ext(lower)) {
	case ".pmtiles", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".woff2", ".gz", ".br", ".zip":
		return true
	}
	return false
}

func isCompressibleContentType(ct string) bool {
	if ct == "" {
		return true
	}
	mediaType := strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
	switch {
	case strings.HasPrefix(mediaType, "image/") && mediaType != "image/svg+xml":
		return false
	case strings.HasPrefix(mediaType, "video/"),
		strings.HasPrefix(mediaType, "audio/"):
		return false
	case mediaType == "application/x-ndjson",
		mediaType == "text/event-stream",
		mediaType == "application/gzip",
		mediaType == "application/x-gzip",
		mediaType == "application/zip",
		mediaType == "font/woff2":
		return false
	default:
		return true
	}
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	decided     bool
	useGzip     bool
	wroteHeader bool
	statusCode  int
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func (g *gzipResponseWriter) decide(status int, firstChunk []byte) {
	if g.decided {
		return
	}
	g.decided = true
	g.statusCode = status

	// Responses without a body must never have Content-Encoding: gzip set.
	if status == http.StatusNoContent || status == http.StatusNotModified || (status >= 100 && status < 200) {
		g.useGzip = false
		return
	}

	h := g.ResponseWriter.Header()
	if h.Get("Content-Encoding") != "" {
		g.useGzip = false
		return
	}

	ct := h.Get("Content-Type")
	if ct == "" && len(firstChunk) > 0 {
		ct = http.DetectContentType(firstChunk)
		h.Set("Content-Type", ct)
	}
	if !isCompressibleContentType(ct) {
		g.useGzip = false
		return
	}

	h.Del("Content-Length")
	h.Set("Content-Encoding", "gzip")
	addVaryAcceptEncoding(h)
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(g.ResponseWriter)
	g.gz = gz
	g.useGzip = true
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.statusCode = code
	// Defer final decision until Write when Content-Type is not yet set and body may exist,
	// except for bodyless statuses which can be written immediately.
	if code == http.StatusNoContent || code == http.StatusNotModified || (code >= 100 && code < 200) {
		g.decide(code, nil)
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(code)
		return
	}
	if g.ResponseWriter.Header().Get("Content-Type") != "" || g.ResponseWriter.Header().Get("Content-Encoding") != "" {
		g.decide(code, nil)
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(code)
	}
}

func (g *gzipResponseWriter) Write(b []byte) (int, error) {
	if !g.decided {
		status := g.statusCode
		if status == 0 {
			status = http.StatusOK
		}
		g.decide(status, b)
	}
	if !g.wroteHeader {
		status := g.statusCode
		if status == 0 {
			status = http.StatusOK
		}
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(status)
	}
	if g.useGzip && g.gz != nil {
		return g.gz.Write(b)
	}
	return g.ResponseWriter.Write(b)
}

func (g *gzipResponseWriter) Flush() {
	if g.useGzip && g.gz != nil {
		_ = g.gz.Flush()
	}
	if f, ok := g.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (g *gzipResponseWriter) Close() {
	// If handler called WriteHeader with a deferred status and wrote no body at all, flush the status cleanly without gzip.
	if !g.wroteHeader && g.statusCode != 0 {
		g.wroteHeader = true
		g.ResponseWriter.WriteHeader(g.statusCode)
	}
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}
