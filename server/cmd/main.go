package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"micaps-web/config"
	"micaps-web/db"
	"micaps-web/filecache"
	"micaps-web/handler"
)

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Range, Authorization, Accept, Origin, X-Micaps-User")
		w.Header().Set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges, X-Micaps-Config-Source, X-Micaps-User")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusOK)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	cfg := config.LoadConfig()

	log.Printf("[MICAPS-Web] Starting server on port :%s", cfg.HTTPPort)
	log.Printf("[MICAPS-Web] Target Cassandra: %s:%d (Tunnel=%t, Mock=%t, Gzip=%t)",
		cfg.CassandraHost, cfg.CassandraPort, cfg.EnableTunnel, cfg.MockMode, cfg.EnableGzip)

	var cqlClient *db.CQLClient
	var err error

	if !cfg.MockMode {
		if cfg.CassandraHost == "" {
			config.ExitWithError("No Cassandra host configured. Specify -host <ip>, place MICAPS.exe.config in the executable directory, or run with -mock for offline mock data.")
		} else {
			addr := fmt.Sprintf("%s:%d", cfg.CassandraHost, cfg.CassandraPort)
			log.Printf("[MICAPS-Web] Connecting to Cassandra CQL v4 at %s (Tunnel=%t)...", addr, cfg.EnableTunnel)
			cqlClient, err = db.NewCQLClient(addr, 90*time.Second)
			if err != nil {
				config.ExitWithError("Could not connect to Cassandra cluster at %s: %v", addr, err)
			} else {
				log.Printf("[MICAPS-Web] SUCCESS: Connected to Cassandra cluster at %s", addr)
				defer cqlClient.Close()
			}
		}
	}

	var fc *filecache.Cache
	if !cfg.MockMode {
		ttl, err := time.ParseDuration(cfg.THCacheTTL)
		if err != nil {
			ttl = 6 * time.Hour
		}
		var fcErr error
		fc, fcErr = filecache.New(filecache.Config{
			Dir:      cfg.THCacheDir,
			CapBytes: cfg.THCacheMB * 1024 * 1024,
			TTL:      ttl,
			Disabled: false,
		})
		if fcErr != nil {
			log.Printf("[Main] Warning: filecache.New failed: %v", fcErr)
		} else {
			defer fc.Close()
		}
	}

	blobSource := handler.NewBlobSource(&handler.DBBlobFetcher{Client: cqlClient}, fc)
	catH := &handler.CatalogHandler{Client: cqlClient, MockMode: cfg.MockMode}
	derivedH := &handler.DerivedHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode}
	gridH := &handler.GridHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode, Derived: derivedH, Source: blobSource}
	profileH := &handler.ProfileHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode}
	lineH := &handler.LineHeightHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode}
	hovH := &handler.HovmollerHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode}
	statH := &handler.StationHandler{Client: cqlClient, MockMode: cfg.MockMode, Derived: derivedH}
	tlogpH := &handler.TLogPHandler{Client: cqlClient, MockMode: cfg.MockMode}
	profilerH := &handler.ProfilerHandler{Client: cqlClient, MockMode: cfg.MockMode}
	imageH := &handler.ImageHandler{Client: cqlClient, Cache: fc, MockMode: cfg.MockMode, Source: blobSource}
	prefetchH := handler.NewPrefetchHandler(blobSource, fc, cfg.MockMode, cfg.PrefetchWorkers, cfg.PrefetchQueue)
	defer prefetchH.Close()
	pluginH := handler.NewPluginHandler(cfg)
	staticH := &handler.StaticHandler{Cfg: cfg, FileCache: fc, PrefetchHandler: prefetchH}

	mux := http.NewServeMux()

	// REST API routes
	mux.HandleFunc("/api/status", staticH.StatusHandler)
	mux.HandleFunc("/api/config", staticH.ConfigHandler)
	mux.HandleFunc("/api/config/reset", staticH.ConfigResetHandler)
	mux.HandleFunc("/api/colormaps", staticH.ColormapsHandler)
	mux.HandleFunc("/api/users", staticH.UsersHandler)
	mux.HandleFunc("/api/catalog/models", catH.ModelsHandler)
	mux.HandleFunc("/api/catalog/tree", catH.TreeHandler)
	mux.HandleFunc("/api/catalog/levels", catH.LevelsHandler)
	mux.HandleFunc("/api/catalog/latest", catH.LatestHandler)
	mux.HandleFunc("/api/data/grid", gridH.JSONHandler)
	mux.HandleFunc("/api/data/grid/binary", gridH.BinaryHandler)
	// Derived layer virtual direct endpoints
	mux.HandleFunc("/api/derived/", derivedH.DirectHandler)
	// Time-Height profile streaming endpoint (WriteTimeout: 60s exempted inside handler via http.ResponseController)
	mux.HandleFunc("/api/data/timeheight/profile", profileH.Handler)
	mux.HandleFunc("/api/data/lineheight/profile", lineH.Handler)
	mux.HandleFunc("/api/data/hovmoller/profile", hovH.Handler)
	mux.HandleFunc("/api/data/station", statH.StationGeoJSONHandler)
	mux.HandleFunc("/api/data/tlogp", tlogpH.Handler)
	mux.HandleFunc("/api/data/windprofiler", profilerH.Handler)
	mux.HandleFunc("/api/data/image", imageH.Handler)
	mux.HandleFunc("/api/prefetch", prefetchH.Handler)
	// User plugin subsystem routes (server/plugins/)
	mux.HandleFunc("/api/plugins", pluginH.ListHandler)
	mux.HandleFunc("/api/plugins/reload", pluginH.ReloadHandler)
	mux.HandleFunc("/api/plugins/", pluginH.PluginAPIHandler)
	mux.HandleFunc("/plugins/", pluginH.StaticHandler)

	// Map and PMTiles route (serves configured PMTiles file, defaulting to map-china.pmtiles)
	mux.HandleFunc("/map-china.pmtiles", staticH.PMTilesHandler)

	// SPA fallback
	mux.HandleFunc("/", staticH.SPAHandler)

	srv := &http.Server{
		Addr:         ":" + cfg.HTTPPort,
		Handler:      corsMiddleware(handler.GzipMiddleware(cfg.EnableGzip, mux)),
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 60 * time.Second,
		IdleTimeout:  120 * time.Second,
	}

	stopChan := make(chan os.Signal, 1)
	signal.Notify(stopChan, os.Interrupt, syscall.SIGTERM)

	listenErrChan := make(chan error, 1)
	go func() {
		config.PrintServerBanner(cfg.HTTPPort, config.GetLocalIPs())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			listenErrChan <- err
		}
	}()

	select {
	case sig := <-stopChan:
		log.Printf("[MICAPS-Web] Received signal %v. Shutting down server gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("[MICAPS-Web] Server forced shutdown: %v", err)
		}
		log.Println("[MICAPS-Web] Server exiting")
	case err := <-listenErrChan:
		config.ExitWithError("Port :%s is not available or listen failed: %v", cfg.HTTPPort, err)
	}
}
