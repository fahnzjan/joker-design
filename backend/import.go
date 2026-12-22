package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const startupLock = "SELECT pg_advisory_xact_lock(71293814501)"

func hasLegacyFiles(dir string) (bool, error) {
	for _, file := range []string{"state.json", "presets.json", "generations.json"} {
		if _, err := os.Stat(filepath.Join(dir, file)); !os.IsNotExist(err) {
			return err == nil, err
		}
	}
	dirs, err := workspaceFiles(dir)
	return len(dirs) > 0, err
}

func workspaceFiles(dir string) ([]string, error) {
	root := filepath.Join(dir, "workspaces")
	entries, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var files []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		path := filepath.Join(root, entry.Name(), "workspace.json")
		if _, err := os.Stat(path); os.IsNotExist(err) {
			continue
		} else if err != nil {
			return nil, err
		}
		files = append(files, path)
	}
	return files, nil
}

func readLegacy(path string, dest any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if json.Unmarshal(data, dest) != nil {
		return fmt.Errorf("无法解析旧版 %s", filepath.Base(path))
	}
	return nil
}

func importJSON(ctx context.Context, pool *pgxpool.Pool, dir string) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, startupLock); err != nil {
			return err
		}
		var imported, occupied bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM mira_imports WHERE source='legacy-json'),
   EXISTS(SELECT FROM mira_users) OR EXISTS(SELECT FROM mira_tokens) OR
   EXISTS(SELECT FROM mira_presets) OR EXISTS(SELECT FROM mira_generations)`).Scan(&imported, &occupied); err != nil {
			return err
		}
		if imported {
			return errors.New("已导入旧版数据，不能重复导入")
		}
		if occupied {
			return errors.New("目标数据库已有数据，请使用空库导入")
		}
		var old state
		if err := readLegacy(filepath.Join(dir, "state.json"), &old); err != nil {
			return err
		}
		if old.Users == nil && old.Tokens == nil {
			return errors.New("state.json 缺少用户和令牌数据")
		}
		for i, a := range old.Users {
			if !filepath.IsLocal(a.ID) || filepath.Base(a.ID) != a.ID || a.ID == "." || a.Salt == "" || a.Hash == "" || !validName(a.Name) {
				return fmt.Errorf("第 %d 个账号无效", i+1)
			}
			if err := insertAccount(ctx, tx, a); err != nil {
				return fmt.Errorf("第 %d 个账号导入失败: %w", i+1, err)
			}
		}
		for digest, s := range old.Sessions {
			if s.Expires.After(time.Now()) {
				if !assetName.MatchString(digest) {
					return errors.New("会话摘要无效")
				}
				if err := insertSession(ctx, tx, digest, s); err != nil {
					return fmt.Errorf("会话导入失败: %w", err)
				}
			}
		}
		for i, t := range old.Tokens {
			if t.ID == "" || !validName(t.Name) {
				return fmt.Errorf("第 %d 个令牌无效", i+1)
			}
			if err := insertToken(ctx, tx, t, i+1); err != nil {
				return fmt.Errorf("第 %d 个令牌导入失败: %w", i+1, err)
			}
		}
		var presets []promptPreset
		if err := readLegacy(filepath.Join(dir, "presets.json"), &presets); err != nil && !os.IsNotExist(err) {
			return err
		}
		for i, p := range presets {
			if p.ID == "" || p.Name == "" {
				return fmt.Errorf("第 %d 个预设无效", i+1)
			}
			if err := insertPreset(ctx, tx, p); err != nil {
				return fmt.Errorf("第 %d 个预设导入失败: %w", i+1, err)
			}
		}
		var records []generationRecord
		if err := readLegacy(filepath.Join(dir, "generations.json"), &records); err != nil && !os.IsNotExist(err) {
			return err
		}
		// Legacy JSON is newest first. Identity positions grow in insertion order.
		for i := len(records) - 1; i >= 0; i-- {
			if records[i].ID == "" {
				return fmt.Errorf("第 %d 条生成记录无效", i+1)
			}
			if err := insertGeneration(ctx, tx, records[i]); err != nil {
				return fmt.Errorf("第 %d 条生成记录导入失败: %w", i+1, err)
			}
		}
		paths, err := workspaceFiles(dir)
		if err != nil {
			return err
		}
		for _, path := range paths {
			var snap workspaceSnapshot
			if err := readLegacy(path, &snap); err != nil {
				return err
			}
			folder := filepath.Dir(path)
			if snap.Revision == 0 || !validWorkspace(folder, snap.Workspace) {
				return errors.New("工作区数据无效或缺少图片，请检查备份")
			}
			if _, err := tx.Exec(ctx, "INSERT INTO mira_workspaces(user_id,revision,document) VALUES($1,$2,$3)", filepath.Base(folder), snap.Revision, snap.Workspace); err != nil {
				return fmt.Errorf("工作区导入失败: %w", err)
			}
		}
		_, err = tx.Exec(ctx, "INSERT INTO mira_imports(source) VALUES('legacy-json')")
		return err
	})
}
