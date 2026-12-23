package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Keep image bytes out of the document rewritten on each edit.
type workspaceSnapshot struct {
	Revision  uint64          `json:"revision"`
	Workspace json.RawMessage `json:"workspace"`
}

var assetName = regexp.MustCompile(`^[a-f0-9]{64}$`)
var builtInImage = regexp.MustCompile(`^/art/[A-Za-z0-9_-]+\.webp$`)

const assetPrefix = "/api/mira/workspace/assets/"

func (db *store) workspaceDir(u user) string {
	return filepath.Join(db.dir, "workspaces", u.ID)
}

// The session is the authority. Reject an old tab if another tab changed the account.
func sameWorkspace(w http.ResponseWriter, r *http.Request, u user) bool {
	if r.Header.Get("X-Mira-User") != u.ID {
		fail(w, 403, "登录账号已切换，请刷新页面。")
		return false
	}
	return true
}

func (db *store) getWorkspace(w http.ResponseWriter, r *http.Request, u user) {
	if !sameWorkspace(w, r, u) {
		return
	}
	var snap workspaceSnapshot
	err := db.pool.QueryRow(r.Context(), `SELECT revision,CASE WHEN revision::text=$2 THEN NULL ELSE document END FROM mira_workspaces WHERE user_id=$1`, u.ID, r.Header.Get("X-Mira-Revision")).Scan(&snap.Revision, &snap.Workspace)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		fail(w, 500, "读取画布失败。")
		return
	}
	if r.Header.Get("X-Mira-Revision") == strconv.FormatUint(snap.Revision, 10) {
		respond(w, map[string]uint64{"revision": snap.Revision})
		return
	}
	respond(w, snap)
}

func validWorkspace(dir string, raw json.RawMessage) bool {
	return validateWorkspace(raw, func(name string) bool {
		_, err := os.Stat(filepath.Join(dir, name))
		return err == nil
	})
}

func validateWorkspace(raw json.RawMessage, available func(string) bool) bool {
	var data struct {
		CurrentID string
		Items     []struct {
			ID, Title string
			UpdatedAt int64
			Board     struct {
				Active, Next int
				Nodes        []struct {
					ID, Output, Source int
					X, Y               float64
					Results            []string
					Draft              struct {
						Reference, Prompt, Ratio, Model, Resolution string
						Count                                       int
					}
				}
			}
		}
		History []struct {
			ID, Src, Title, Prompt, Ratio string
			Tags                          []string
		}
		Favorites []string
	}
	if json.Unmarshal(raw, &data) != nil || data.Items == nil || data.History == nil || data.Favorites == nil {
		return false
	}
	validImage := func(src string) bool {
		if strings.HasPrefix(src, "https://") || builtInImage.MatchString(src) {
			return true
		}
		name, ok := strings.CutPrefix(src, assetPrefix)
		if !ok || !assetName.MatchString(name) {
			return false
		}
		return available(name)
	}
	ids := map[string]bool{}
	for _, item := range data.Items {
		if item.ID == "" || ids[item.ID] {
			return false
		}
		ids[item.ID] = true
		if len(item.Board.Nodes) == 0 {
			if item.Board.Nodes == nil || item.Board.Active != 0 || item.Board.Next <= 0 {
				return false
			}
			continue
		}
		nodes := map[int]bool{}
		for _, n := range item.Board.Nodes {
			if n.ID <= 0 || nodes[n.ID] || n.ID >= item.Board.Next || n.Results == nil || n.Output < 0 || n.Output >= max(1, len(n.Results)) {
				return false
			}
			nodes[n.ID] = true
			if n.Draft.Reference != "" && !validImage(n.Draft.Reference) {
				return false
			}
		}
		if !nodes[item.Board.Active] {
			return false
		}
	}
	if len(data.Items) > 0 && !ids[data.CurrentID] {
		return false
	}
	for _, art := range data.History {
		if art.ID == "" || !validImage(art.Src) {
			return false
		}
	}
	return true
}

func (db *store) saveWorkspace(w http.ResponseWriter, r *http.Request, u user) {
	if !sameWorkspace(w, r, u) {
		return
	}
	dir := db.workspaceDir(u)
	var next workspaceSnapshot
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
	d.DisallowUnknownFields()
	available := func(name string) bool {
		return db.ensureMedia(r.Context(), filepath.Join(dir, name)) == nil
	}
	if d.Decode(&next) != nil || d.Decode(&struct{}{}) != io.EOF || !validateWorkspace(next.Workspace, available) {
		fail(w, 400, "画布数据无效或过大。")
		return
	}

	var revision uint64
	var err error
	if next.Revision == 0 {
		err = db.pool.QueryRow(r.Context(), `INSERT INTO mira_workspaces(user_id,revision,document) VALUES($1,1,$2)
 ON CONFLICT(user_id) DO NOTHING RETURNING revision`, u.ID, next.Workspace).Scan(&revision)
	} else {
		err = db.pool.QueryRow(r.Context(), `UPDATE mira_workspaces SET revision=revision+1,document=$3,updated_at=now()
 WHERE user_id=$1 AND revision=$2 RETURNING revision`, u.ID, next.Revision, next.Workspace).Scan(&revision)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 409, "画布已在其他页面更新。")
		return
	}
	if !dbFailed(w, err) {
		respond(w, map[string]uint64{"revision": revision})
	}
}

func (db *store) uploadWorkspaceAsset(w http.ResponseWriter, r *http.Request, u user) {
	if !sameWorkspace(w, r, u) {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<20))
	if err != nil {
		fail(w, 413, "图片过大或不完整。")
		return
	}
	if mimeExt(http.DetectContentType(data)) == "" {
		fail(w, 400, "图片格式无效。")
		return
	}
	src, err := db.storeWorkspaceImage(u, data)
	if err != nil {
		fail(w, 500, "保存图片失败。")
		return
	}
	respond(w, map[string]string{"src": src})
}
func (db *store) storeWorkspaceImage(u user, data []byte) (string, error) {
	sum := sha256.Sum256(data)
	name := hex.EncodeToString(sum[:])
	dir := db.workspaceDir(u)
	path := filepath.Join(dir, name)
	if _, err := os.Stat(path); os.IsNotExist(err) {
		if os.MkdirAll(dir, 0700) != nil || writeFile(path, func(w io.Writer) error { _, err := w.Write(data); return err }) != nil {
			return "", errors.New("保存图片失败")
		}
	}
	return assetPrefix + name, nil
}

func (db *store) workspaceAsset(w http.ResponseWriter, r *http.Request, u user) {
	name := r.PathValue("name")
	if !assetName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	path := filepath.Join(db.workspaceDir(u), name)
	if err := db.ensureMedia(r.Context(), path); err != nil {
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, path)
}
