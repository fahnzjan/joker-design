package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

type user struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Admin    bool   `json:"admin"`
	Disabled bool   `json:"disabled"`
}
type account struct {
	user
	Salt string
	Hash string
}
type model struct {
	ID     string   `json:"id"`
	Routes []string `json:"supported_endpoint_types,omitempty"`
}

func (m model) canEdit() bool {
	return len(m.Routes) == 0 || slices.Contains(m.Routes, "image-edit") || slices.Contains(m.Routes, "openai-image")
}

type tokenInfo struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Disabled bool    `json:"disabled"`
	Models   []model `json:"models"`
}
type credential struct {
	tokenInfo
	Key string `json:"key,omitempty"`
}
type state struct {
	Users  []account    `json:"users"`
	Tokens []credential `json:"tokens"`
}
type session struct {
	staff   bool
	uid     string
	expires time.Time
}
type store struct {
	mu sync.Mutex
	state
	dir, setup, primary     string
	sessions                map[string]session
	attempts, registrations []time.Time
}

func randomID() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func openStore(dir, primary string) (*store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db := &store{dir: dir, primary: primary, sessions: map[string]session{}}
	data, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err == nil {
		if err = json.Unmarshal(data, &db.state); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	// The original secret stays in its existing environment variable/config file.
	if primary != "" && !slices.ContainsFunc(db.Tokens, func(t credential) bool { return t.ID == "default" }) {
		info := tokenInfo{ID: "default", Name: "默认令牌"}
		for _, id := range []string{"gpt-image-2", "gpt-image-2.5", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst"} {
			info.Models = append(info.Models, model{ID: id})
		}
		db.Tokens = append(db.Tokens, credential{tokenInfo: info})
		if err = db.save(db.state); err != nil {
			return nil, err
		}
	}
	if len(db.Users) == 0 {
		name := filepath.Join(dir, "setup-code.txt")
		b, err := os.ReadFile(name)
		if os.IsNotExist(err) {
			db.setup = randomID()
			if err = os.WriteFile(name, []byte(db.setup), 0600); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		} else {
			db.setup = string(b)
		}
		if len(db.setup) != 48 {
			return nil, errors.New("invalid setup code file")
		}
	}
	return db, nil
}

// Caller holds mu. Replace the snapshot only after the new file is durable.
func (db *store) save(next state) error {
	f, err := os.CreateTemp(db.dir, ".state-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = json.NewEncoder(f).Encode(next); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(f.Name(), filepath.Join(db.dir, "state.json")); err != nil {
		return err
	}
	db.state = next
	return nil
}

func (db *store) key(t credential) string {
	if t.ID == "default" {
		return db.primary
	}
	return t.Key
}
func (db *store) enabled() []credential {
	db.mu.Lock()
	defer db.mu.Unlock()
	var tokens []credential
	for _, t := range db.Tokens {
		t.Key = db.key(t)
		if !t.Disabled && t.Key != "" {
			tokens = append(tokens, t)
		}
	}
	return tokens
}
func catalog(tokens []credential) []model {
	result := []model{}
	index := map[string]int{}
	for _, t := range tokens {
		for _, m := range t.Models {
			if i, ok := index[m.ID]; ok {
				if m.canEdit() && !result[i].canEdit() {
					result[i] = m
				}
				continue
			}
			index[m.ID] = len(result)
			result = append(result, m)
		}
	}
	return result
}
func selectKey(tokens []credential, id string, edit bool) string {
	for _, t := range tokens {
		for _, m := range t.Models {
			if m.ID == id && (!edit || m.canEdit()) {
				return t.Key
			}
		}
	}
	return ""
}
