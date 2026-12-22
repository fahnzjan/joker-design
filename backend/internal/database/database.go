// Package database owns connection setup and the schema, not application data.
package database

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var files embed.FS

func Open(ctx context.Context, url string) (*pgxpool.Pool, error) {
	if url == "" {
		return nil, errors.New("请设置 MIRA_DATABASE_URL，使用独立的 PostgreSQL 数据库")
	}
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("MIRA_DATABASE_URL 格式无效")
	}
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, errors.New("无法初始化 PostgreSQL 连接池")
	}
	ping, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if pool.Ping(ping) != nil {
		pool.Close()
		return nil, errors.New("无法连接 PostgreSQL，请检查 MIRA_DATABASE_URL 和数据库服务")
	}
	return pool, nil
}

// ReadDir returns lexical order. The transaction-scoped lock also covers first startup.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	entries, err := files.ReadDir("migrations")
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(71293814500);
 CREATE TABLE IF NOT EXISTS mira_schema_migrations(version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
			return err
		}
		for _, entry := range entries {
			var applied bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT FROM mira_schema_migrations WHERE version=$1)", entry.Name()).Scan(&applied); err != nil {
				return err
			}
			if applied {
				continue
			}
			sql, err := files.ReadFile("migrations/" + entry.Name())
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, string(sql)); err != nil {
				return fmt.Errorf("migration %s: %w", entry.Name(), err)
			}
			if _, err = tx.Exec(ctx, "INSERT INTO mira_schema_migrations(version) VALUES($1)", entry.Name()); err != nil {
				return err
			}
		}
		return nil
	})
}
