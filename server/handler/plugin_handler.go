package handler

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"micaps-web/config"
)

const (
	pluginProxyMaxBytes = 25 * 1024 * 1024 // 25 MB cap
	pluginProxyTimeout  = 30 * time.Second
)

var pluginIDRegex = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,47}$`)

// PluginPanelConfig describes an optional HTML/CSS UI panel shipped with a plugin.
type PluginPanelConfig struct {
	HTML        string `json:"html,omitempty"`
	CSS         string `json:"css,omitempty"`
	Title       string `json:"title,omitempty"`
	TitleZh     string `json:"title_zh,omitempty"`
	Dock        string `json:"dock,omitempty"`
	DefaultOpen bool   `json:"defaultOpen,omitempty"`
	Width       int    `json:"width,omitempty"`
	Height      int    `json:"height,omitempty"`
}

// PluginPermissions declares network and local file access requested by a plugin.
type PluginPermissions struct {
	Network    []string `json:"network,omitempty"`
	LocalFiles bool     `json:"localFiles,omitempty"`
	MicapsAPI  bool     `json:"micapsApi,omitempty"`
}

// PluginPresetContribution describes static preset metadata contributed by a plugin.
type PluginPresetContribution struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	NameZh        string `json:"name_zh,omitempty"`
	Category      string `json:"category,omitempty"`
	CategoryZh    string `json:"category_zh,omitempty"`
	HasLevel      *bool  `json:"hasLevel,omitempty"`
	IsObservation bool   `json:"isObservation,omitempty"`
}

// PluginMenuContribution describes a menu entry exposed by a plugin.
type PluginMenuContribution struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	LabelZh string `json:"label_zh,omitempty"`
	Icon    string `json:"icon,omitempty"`
}

// PluginContributes groups declarative UI contributions in plugin.json.
type PluginContributes struct {
	Presets   []PluginPresetContribution `json:"presets,omitempty"`
	MenuItems []PluginMenuContribution   `json:"menuItems,omitempty"`
}

// PluginSettingField describes a user-editable plugin setting.
type PluginSettingField struct {
	Type    string      `json:"type"`
	Label   string      `json:"label"`
	LabelZh string      `json:"label_zh,omitempty"`
	Default interface{} `json:"default,omitempty"`
}

// PluginManifest maps server/plugins/<id>/plugin.json.
type PluginManifest struct {
	ManifestVersion  int                           `json:"manifestVersion"`
	ID               string                        `json:"id"`
	Name             string                        `json:"name"`
	NameZh           string                        `json:"name_zh,omitempty"`
	Version          string                        `json:"version"`
	Description      string                        `json:"description,omitempty"`
	DescriptionZh    string                        `json:"description_zh,omitempty"`
	Author           string                        `json:"author,omitempty"`
	Icon             string                        `json:"icon,omitempty"`
	Runtime          string                        `json:"runtime,omitempty"`
	Entry            string                        `json:"entry,omitempty"`
	Panel            *PluginPanelConfig            `json:"panel,omitempty"`
	EnabledByDefault *bool                         `json:"enabledByDefault,omitempty"`
	Permissions      PluginPermissions             `json:"permissions,omitempty"`
	Contributes      PluginContributes             `json:"contributes,omitempty"`
	Settings         map[string]PluginSettingField `json:"settings,omitempty"`
}

// PluginRecord is the API representation returned to the client.
type PluginRecord struct {
	ID          string          `json:"id"`
	Manifest    *PluginManifest `json:"manifest,omitempty"`
	Enabled     bool            `json:"enabled"`
	EntryURL    string          `json:"entryUrl,omitempty"`
	BaseURL     string          `json:"baseUrl"`
	DataURL     string          `json:"dataUrl"`
	VersionHash string          `json:"versionHash,omitempty"`
	Error       string          `json:"error,omitempty"`
	dir         string
}

type pluginStateFile struct {
	Enabled map[string]bool `json:"enabled"`
}

// PluginHandler manages plugin discovery, static serving, local file listing, and allowlisted HTTP proxying.
type PluginHandler struct {
	Cfg            *config.Config
	mu             sync.RWMutex
	pluginsDir     string
	records        map[string]*PluginRecord
	order          []string
	stateOverrides map[string]bool
	dialer         *net.Dialer
}

// ResolvePluginsDir finds the plugins directory using explicit config or standard workspace/executable candidates.
func ResolvePluginsDir(cfg *config.Config) string {
	if cfg != nil && strings.TrimSpace(cfg.PluginsDir) != "" {
		abs, err := filepath.Abs(strings.TrimSpace(cfg.PluginsDir))
		if err == nil {
			return abs
		}
		return strings.TrimSpace(cfg.PluginsDir)
	}

	candidates := []string{
		"plugins",
		filepath.Join("server", "plugins"),
	}
	if exePath, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exePath)
		candidates = append(candidates,
			filepath.Join(exeDir, "plugins"),
			filepath.Join(exeDir, "server", "plugins"),
		)
	}

	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && info.IsDir() {
			if abs, err := filepath.Abs(c); err == nil {
				return abs
			}
			return c
		}
	}

	abs, err := filepath.Abs("plugins")
	if err == nil {
		return abs
	}
	return "plugins"
}

// NewPluginHandler constructs and initializes a PluginHandler by scanning PluginsDir.
func NewPluginHandler(cfg *config.Config) *PluginHandler {
	if cfg == nil {
		cfg = &config.Config{
			PluginProxyMode:  "allowlist",
			PluginAllowLocal: true,
		}
	}
	h := &PluginHandler{
		Cfg:            cfg,
		pluginsDir:     ResolvePluginsDir(cfg),
		records:        make(map[string]*PluginRecord),
		stateOverrides: make(map[string]bool),
		dialer: &net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		},
	}
	h.loadStateLocked()
	h.Scan()
	return h
}

// PluginsDir returns the resolved plugins root directory.
func (h *PluginHandler) PluginsDir() string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.pluginsDir
}

func (h *PluginHandler) stateFilePath() string {
	return filepath.Join(h.pluginsDir, ".state.json")
}

func (h *PluginHandler) loadStateLocked() {
	h.stateOverrides = make(map[string]bool)
	data, err := os.ReadFile(h.stateFilePath())
	if err != nil {
		return
	}
	var st pluginStateFile
	if err := json.Unmarshal(data, &st); err == nil && st.Enabled != nil {
		h.stateOverrides = st.Enabled
	}
}

func (h *PluginHandler) saveStateLocked() error {
	if err := os.MkdirAll(h.pluginsDir, 0o755); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(pluginStateFile{Enabled: h.stateOverrides}, "", "  ")
	if err != nil {
		return err
	}
	tmp := h.stateFilePath() + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, h.stateFilePath())
}

// Scan discovers and validates all plugins under server/plugins/.
func (h *PluginHandler) Scan() {
	h.mu.Lock()
	defer h.mu.Unlock()

	h.loadStateLocked()
	nextRecords := make(map[string]*PluginRecord)
	var nextOrder []string

	entries, err := os.ReadDir(h.pluginsDir)
	if err != nil {
		h.records = nextRecords
		h.order = nextOrder
		return
	}

	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Name() < entries[j].Name()
	})

	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() || strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") {
			continue
		}
		pluginDir := filepath.Join(h.pluginsDir, name)
		manifestPath := filepath.Join(pluginDir, "plugin.json")
		raw, rErr := os.ReadFile(manifestPath)
		if rErr != nil {
			continue
		}

		rec := &PluginRecord{
			ID:      name,
			BaseURL: fmt.Sprintf("/plugins/%s", name),
			DataURL: fmt.Sprintf("/plugins/%s/data", name),
			dir:     pluginDir,
		}

		if !pluginIDRegex.MatchString(name) {
			rec.Error = fmt.Sprintf("invalid plugin folder name %q (must match %s)", name, pluginIDRegex.String())
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}

		var manifest PluginManifest
		if err := json.Unmarshal(raw, &manifest); err != nil {
			rec.Error = fmt.Sprintf("invalid plugin.json: %v", err)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}

		if manifest.ID == "" {
			manifest.ID = name
		}
		if manifest.ID != name {
			rec.Error = fmt.Sprintf("manifest id %q does not match folder name %q", manifest.ID, name)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}
		if manifest.Runtime == "" {
			manifest.Runtime = "module"
		}
		if manifest.Runtime != "module" {
			rec.Error = fmt.Sprintf("unsupported runtime %q (only \"module\" is supported in v1)", manifest.Runtime)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}
		if manifest.Entry == "" {
			manifest.Entry = "index.js"
		}
		cleanEntry := path.Clean("/" + strings.TrimPrefix(manifest.Entry, "/"))
		if strings.Contains(manifest.Entry, "..") || cleanEntry == "/" {
			rec.Error = fmt.Sprintf("invalid entry path %q", manifest.Entry)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}
		manifest.Entry = strings.TrimPrefix(cleanEntry, "/")

		entryDiskPath, pathErr := safeJoinPluginFile(pluginDir, manifest.Entry)
		if pathErr != nil {
			rec.Error = fmt.Sprintf("invalid entry file %q: %v", manifest.Entry, pathErr)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}
		if info, statErr := os.Stat(entryDiskPath); statErr != nil || info.IsDir() {
			rec.Error = fmt.Sprintf("entry file %q not found", manifest.Entry)
			nextRecords[name] = rec
			nextOrder = append(nextOrder, name)
			continue
		}

		if manifest.Name == "" {
			manifest.Name = manifest.ID
		}
		if manifest.Version == "" {
			manifest.Version = "0.1.0"
		}

		enabled := true
		if manifest.EnabledByDefault != nil {
			enabled = *manifest.EnabledByDefault
		}
		if override, ok := h.stateOverrides[name]; ok {
			enabled = override
		}

		hash := computePluginVersionHash(pluginDir, manifest)
		rec.Manifest = &manifest
		rec.Enabled = enabled
		rec.VersionHash = hash
		rec.EntryURL = fmt.Sprintf("/plugins/%s/%s?v=%s", name, manifest.Entry, hash)

		nextRecords[name] = rec
		nextOrder = append(nextOrder, name)
	}

	h.records = nextRecords
	h.order = nextOrder
	log.Printf("[Plugins] Scanned %s: discovered %d plugin(s)", h.pluginsDir, len(nextOrder))
}

func computePluginVersionHash(pluginDir string, manifest PluginManifest) string {
	hasher := sha1.New()
	files := []string{"plugin.json", manifest.Entry}
	if manifest.Panel != nil {
		if manifest.Panel.HTML != "" {
			files = append(files, manifest.Panel.HTML)
		}
		if manifest.Panel.CSS != "" {
			files = append(files, manifest.Panel.CSS)
		}
	}
	for _, rel := range files {
		if p, err := safeJoinPluginFile(pluginDir, rel); err == nil {
			if info, statErr := os.Stat(p); statErr == nil {
				fmt.Fprintf(hasher, "%s:%d:%d;", rel, info.Size(), info.ModTime().UnixNano())
			}
		}
	}
	return hex.EncodeToString(hasher.Sum(nil))[:12]
}

func (h *PluginHandler) snapshotList() []*PluginRecord {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]*PluginRecord, 0, len(h.order))
	for _, id := range h.order {
		if rec, ok := h.records[id]; ok {
			copyRec := *rec
			out = append(out, &copyRec)
		}
	}
	return out
}

func (h *PluginHandler) getRecord(id string) (*PluginRecord, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	rec, ok := h.records[id]
	if !ok {
		return nil, false
	}
	copyRec := *rec
	return &copyRec, true
}

// ListHandler handles GET /api/plugins.
func (h *PluginHandler) ListHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"plugins":    h.snapshotList(),
		"proxyMode":  h.proxyMode(),
		"allowLocal": h.allowLocal(),
	})
}

// ReloadHandler handles POST /api/plugins/reload.
func (h *PluginHandler) ReloadHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	h.Scan()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status":  "reloaded",
		"plugins": h.snapshotList(),
	})
}

// PluginAPIHandler dispatches /api/plugins/{id}/{action} routes (toggle, files, proxy).
func (h *PluginHandler) PluginAPIHandler(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/plugins/")
	if rest == "" || rest == "/" {
		h.ListHandler(w, r)
		return
	}
	if rest == "reload" {
		h.ReloadHandler(w, r)
		return
	}

	parts := strings.SplitN(rest, "/", 2)
	pluginID := parts[0]
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}

	if !pluginIDRegex.MatchString(pluginID) {
		http.Error(w, "Invalid plugin id", http.StatusBadRequest)
		return
	}

	switch action {
	case "toggle":
		h.handleToggle(w, r, pluginID)
	case "files":
		h.handleFiles(w, r, pluginID)
	case "proxy":
		h.handleProxy(w, r, pluginID)
	default:
		http.NotFound(w, r)
	}
}

func (h *PluginHandler) handleToggle(w http.ResponseWriter, r *http.Request, pluginID string) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Enabled bool `json:"enabled"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		http.Error(w, "Invalid JSON payload", http.StatusBadRequest)
		return
	}

	h.mu.Lock()
	rec, ok := h.records[pluginID]
	if !ok {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	h.stateOverrides[pluginID] = body.Enabled
	rec.Enabled = body.Enabled
	err := h.saveStateLocked()
	recCopy := *rec
	h.mu.Unlock()

	if err != nil {
		log.Printf("[Plugins] Warning: failed to persist .state.json: %v", err)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status": "ok",
		"plugin": &recCopy,
	})
}

func (h *PluginHandler) handleFiles(w http.ResponseWriter, r *http.Request, pluginID string) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	rec, ok := h.getRecord(pluginID)
	if !ok || rec.Manifest == nil {
		http.NotFound(w, r)
		return
	}
	if !rec.Enabled {
		http.Error(w, "Plugin is disabled", http.StatusForbidden)
		return
	}
	if !rec.Manifest.Permissions.LocalFiles {
		http.Error(w, "Plugin does not declare permissions.localFiles", http.StatusForbidden)
		return
	}

	dataDir := filepath.Join(rec.dir, "data")
	entries, err := os.ReadDir(dataDir)
	type fileItem struct {
		Name  string `json:"name"`
		Size  int64  `json:"size"`
		Mtime string `json:"mtime"`
		URL   string `json:"url"`
	}
	items := make([]fileItem, 0)
	if err == nil {
		for _, e := range entries {
			if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			info, sErr := e.Info()
			if sErr != nil {
				continue
			}
			items = append(items, fileItem{
				Name:  e.Name(),
				Size:  info.Size(),
				Mtime: info.ModTime().UTC().Format(time.RFC3339),
				URL:   fmt.Sprintf("/plugins/%s/data/%s", pluginID, url.PathEscape(e.Name())),
			})
		}
		sort.Slice(items, func(i, j int) bool {
			return items[i].Name < items[j].Name
		})
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"files": items,
	})
}

// StaticHandler serves GET /plugins/{id}/{file...} with strict path-jail protection.
func (h *PluginHandler) StaticHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/plugins/")
	parts := strings.SplitN(rest, "/", 2)
	if len(parts) < 2 || parts[0] == "" || parts[1] == "" {
		http.NotFound(w, r)
		return
	}
	pluginID := parts[0]
	relPath := parts[1]

	if !pluginIDRegex.MatchString(pluginID) {
		http.Error(w, "Invalid plugin id", http.StatusBadRequest)
		return
	}

	rec, ok := h.getRecord(pluginID)
	if !ok {
		http.NotFound(w, r)
		return
	}

	fullPath, err := safeJoinPluginFile(rec.dir, relPath)
	if err != nil {
		http.Error(w, "Forbidden path", http.StatusForbidden)
		return
	}

	info, err := os.Stat(fullPath)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}

	ext := strings.ToLower(filepath.Ext(fullPath))
	switch ext {
	case ".js", ".mjs":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case ".css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case ".html", ".htm":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case ".json", ".geojson":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	case ".svg":
		w.Header().Set("Content-Type", "image/svg+xml")
	default:
		if mt := mime.TypeByExtension(ext); mt != "" {
			w.Header().Set("Content-Type", mt)
		}
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeFile(w, r, fullPath)
}

func safeJoinPluginFile(pluginDir, relPath string) (string, error) {
	if strings.ContainsRune(relPath, '\x00') || strings.Contains(relPath, "\\") {
		return "", errors.New("invalid path characters")
	}
	segments := strings.Split(relPath, "/")
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." || strings.HasPrefix(seg, ".") {
			return "", fmt.Errorf("disallowed path segment %q", seg)
		}
	}

	absRoot, err := filepath.Abs(pluginDir)
	if err != nil {
		return "", err
	}
	evalRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		evalRoot = absRoot
	}

	joined := filepath.Join(absRoot, filepath.FromSlash(relPath))
	absTarget, err := filepath.Abs(joined)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(absTarget, absRoot+string(filepath.Separator)) {
		return "", errors.New("path escapes plugin root")
	}

	if evalTarget, err := filepath.EvalSymlinks(absTarget); err == nil {
		if !strings.HasPrefix(evalTarget, evalRoot+string(filepath.Separator)) {
			return "", errors.New("symlink escapes plugin root")
		}
		return evalTarget, nil
	}
	return absTarget, nil
}

func (h *PluginHandler) proxyMode() string {
	if h.Cfg == nil || strings.TrimSpace(h.Cfg.PluginProxyMode) == "" {
		return "allowlist"
	}
	return strings.ToLower(strings.TrimSpace(h.Cfg.PluginProxyMode))
}

func (h *PluginHandler) allowLocal() bool {
	if h.Cfg == nil {
		return true
	}
	return h.Cfg.PluginAllowLocal
}

// MatchNetworkPattern checks whether rawURL satisfies an allowlist pattern declared in plugin.json.
// Pattern examples:
//   - "https://api.open-meteo.com/*"
//   - "http://127.0.0.1:5000/*"
//   - "http://localhost:8000/api/*"
//   - "http://192.168.1.*:*/data/*"
//   - "https://*.example.com/*"
func MatchNetworkPattern(pattern, rawURL string) bool {
	pattern = strings.TrimSpace(pattern)
	if pattern == "" {
		return false
	}

	target, err := url.Parse(rawURL)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Hostname() == "" {
		return false
	}

	schemeSplit := strings.SplitN(pattern, "://", 2)
	if len(schemeSplit) != 2 {
		return false
	}
	patScheme := strings.ToLower(schemeSplit[0])
	if patScheme != target.Scheme {
		return false
	}

	rest := schemeSplit[1]
	patHostPort := rest
	patPath := "/*"
	if slashIdx := strings.Index(rest, "/"); slashIdx >= 0 {
		patHostPort = rest[:slashIdx]
		patPath = rest[slashIdx:]
	}
	if patHostPort == "" {
		return false
	}

	patHost := patHostPort
	patPort := ""
	if colonIdx := strings.LastIndex(patHostPort, ":"); colonIdx >= 0 && !strings.Contains(patHostPort[colonIdx:], "]") {
		patHost = patHostPort[:colonIdx]
		patPort = patHostPort[colonIdx+1:]
	}

	targetHost := strings.ToLower(target.Hostname())
	targetPort := target.Port()
	if targetPort == "" {
		if target.Scheme == "https" {
			targetPort = "443"
		} else {
			targetPort = "80"
		}
	}

	if !matchWildcardSegment(strings.ToLower(patHost), targetHost) {
		return false
	}

	if patPort != "" && patPort != "*" {
		if patPort != targetPort {
			return false
		}
	} else if patPort == "" {
		defaultPort := "80"
		if patScheme == "https" {
			defaultPort = "443"
		}
		if targetPort != defaultPort {
			return false
		}
	}

	targetPath := target.Path
	if targetPath == "" {
		targetPath = "/"
	}
	return matchWildcardSegment(patPath, targetPath)
}

func matchWildcardSegment(pattern, value string) bool {
	if pattern == "*" {
		return true
	}
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == value
	}
	if !strings.HasPrefix(value, parts[0]) {
		return false
	}
	rem := value[len(parts[0]):]
	for i := 1; i < len(parts)-1; i++ {
		idx := strings.Index(rem, parts[i])
		if idx < 0 {
			return false
		}
		rem = rem[idx+len(parts[i]):]
	}
	last := parts[len(parts)-1]
	return strings.HasSuffix(rem, last)
}

func isBlockedProxyIP(ip net.IP, allowLocal bool) bool {
	if ip == nil {
		return true
	}
	if ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return true
	}
	// Cloud metadata IPv4 (169.254.169.254) is already covered by IsLinkLocalUnicast,
	// double-check explicitly for clarity.
	if ip4 := ip.To4(); ip4 != nil && ip4[0] == 169 && ip4[1] == 254 {
		return true
	}
	if !allowLocal && (ip.IsLoopback() || ip.IsPrivate()) {
		return true
	}
	return false
}

func (h *PluginHandler) validateProxyTarget(rec *PluginRecord, rawURL string) (*url.URL, error) {
	mode := h.proxyMode()
	if mode == "disabled" {
		return nil, errors.New("plugin proxy is disabled by server configuration")
	}

	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("unsupported URL scheme %q (only http/https allowed)", parsed.Scheme)
	}
	if parsed.Hostname() == "" {
		return nil, errors.New("missing target hostname")
	}

	if mode != "open" {
		allowed := false
		for _, pat := range rec.Manifest.Permissions.Network {
			if MatchNetworkPattern(pat, parsed.String()) {
				allowed = true
				break
			}
		}
		if !allowed {
			return nil, fmt.Errorf("target URL %q is not permitted by plugin %q permissions.network", parsed.Host+parsed.Path, rec.ID)
		}
	}

	// Quick pre-check when hostname is a literal IP
	if ip := net.ParseIP(parsed.Hostname()); ip != nil {
		if isBlockedProxyIP(ip, h.allowLocal()) {
			return nil, fmt.Errorf("target IP %s is blocked by proxy policy", ip.String())
		}
	}

	return parsed, nil
}

func (h *PluginHandler) handleProxy(w http.ResponseWriter, r *http.Request, pluginID string) {
	rec, ok := h.getRecord(pluginID)
	if !ok || rec.Manifest == nil {
		http.NotFound(w, r)
		return
	}
	if !rec.Enabled {
		http.Error(w, "Plugin is disabled", http.StatusForbidden)
		return
	}

	targetURLStr := strings.TrimSpace(r.URL.Query().Get("url"))
	method := r.Method
	reqHeaders := make(map[string]string)
	var bodyReader io.Reader

	if targetURLStr == "" && r.Method == http.MethodPost {
		var env struct {
			URL     string            `json:"url"`
			Method  string            `json:"method"`
			Headers map[string]string `json:"headers"`
			Body    string            `json:"body"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&env); err != nil {
			http.Error(w, "Missing url query parameter or valid JSON envelope", http.StatusBadRequest)
			return
		}
		targetURLStr = strings.TrimSpace(env.URL)
		if env.Method != "" {
			method = strings.ToUpper(strings.TrimSpace(env.Method))
		} else {
			method = http.MethodGet
		}
		reqHeaders = env.Headers
		if env.Body != "" {
			bodyReader = bytes.NewBufferString(env.Body)
		}
	} else if r.Body != nil && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
		bodyReader = io.LimitReader(r.Body, 4*1024*1024)
	}

	if targetURLStr == "" {
		http.Error(w, "Missing target url", http.StatusBadRequest)
		return
	}

	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodHead, http.MethodPatch:
	default:
		http.Error(w, "Unsupported HTTP method", http.StatusMethodNotAllowed)
		return
	}

	targetURL, err := h.validateProxyTarget(rec, targetURLStr)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}

	allowLocal := h.allowLocal()
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, splitErr := net.SplitHostPort(addr)
			if splitErr != nil {
				return nil, splitErr
			}
			ips, lookupErr := net.DefaultResolver.LookupIP(ctx, "ip", host)
			if lookupErr != nil {
				return nil, lookupErr
			}
			var allowedIP net.IP
			for _, ip := range ips {
				if !isBlockedProxyIP(ip, allowLocal) {
					allowedIP = ip
					break
				}
			}
			if allowedIP == nil {
				return nil, fmt.Errorf("resolved IP for %s is blocked by proxy policy", host)
			}
			return h.dialer.DialContext(ctx, network, net.JoinHostPort(allowedIP.String(), port))
		},
	}
	defer transport.CloseIdleConnections()

	client := &http.Client{
		Transport: transport,
		Timeout:   pluginProxyTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			_, vErr := h.validateProxyTarget(rec, req.URL.String())
			return vErr
		},
	}

	upReq, err := http.NewRequestWithContext(r.Context(), method, targetURL.String(), bodyReader)
	if err != nil {
		http.Error(w, fmt.Sprintf("Failed to create upstream request: %v", err), http.StatusBadRequest)
		return
	}

	if accept := r.Header.Get("Accept"); accept != "" {
		upReq.Header.Set("Accept", accept)
	}
	if ct := r.Header.Get("Content-Type"); ct != "" && r.URL.Query().Get("url") != "" {
		upReq.Header.Set("Content-Type", ct)
	}
	for k, v := range reqHeaders {
		lower := strings.ToLower(k)
		if lower == "host" || lower == "connection" || lower == "proxy-authorization" {
			continue
		}
		upReq.Header.Set(k, v)
	}
	upReq.Header.Set("User-Agent", "MICAPS-Web-Plugin-Proxy/1.0")

	resp, err := client.Do(upReq)
	if err != nil {
		http.Error(w, fmt.Sprintf("Upstream request failed: %v", err), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Micaps-Plugin-Proxy", pluginID)
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, pluginProxyMaxBytes))
}
