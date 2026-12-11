// Command navimport loads a curated navigation seed file (see seed/*.json) into
// the site-wide public navigation (user_id = 0). It is idempotent: groups are
// matched by (parent, name) and bookmarks by normalised URL, so running it twice
// only adds what is missing.
//
//	go run ./cmd/navimport -file seed/nav3-public.json -data .simdata
package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"strings"

	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/util"
)

type site struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	Desc string `json:"desc"`
	Icon string `json:"icon"`
}

type groupSeed struct {
	Name  string `json:"name"`
	Sites []site `json:"sites"`
}

type categorySeed struct {
	Name   string      `json:"name"`
	Icon   string      `json:"icon"`
	Groups []groupSeed `json:"groups"`
}

type seedFile struct {
	Categories []categorySeed `json:"categories"`
}

func main() {
	file := flag.String("file", "seed/nav3-public.json", "seed json file")
	dataDir := flag.String("data", "", "override NAV_DATA_DIR")
	dry := flag.Bool("dry-run", false, "parse and report without writing")
	reset := flag.Bool("reset", false, "delete existing site-wide groups and bookmarks before importing")
	flag.Parse()

	if *dataDir != "" {
		_ = os.Setenv("NAV_DATA_DIR", *dataDir)
	}
	cfg := config.Load()
	db, err := data.Open(cfg)
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer db.Close()

	raw, err := os.ReadFile(*file)
	if err != nil {
		log.Fatalf("read seed: %v", err)
	}
	var sf seedFile
	if err := json.Unmarshal(raw, &sf); err != nil {
		log.Fatalf("parse seed: %v", err)
	}

	if *reset && !*dry {
		if _, err := db.Exec("DELETE FROM bookmark_groups WHERE bookmark_id IN (SELECT id FROM bookmarks WHERE user_id=0)"); err != nil {
			log.Fatalf("reset links: %v", err)
		}
		if _, err := db.Exec("DELETE FROM bookmarks WHERE user_id=0"); err != nil {
			log.Fatalf("reset bookmarks: %v", err)
		}
		if _, err := db.Exec("DELETE FROM groups WHERE user_id=0"); err != nil {
			log.Fatalf("reset groups: %v", err)
		}
	}

	// Existing groups of the public scope, keyed by parent + name.
	type gkey struct {
		parent int64
		name   string
	}
	groups := map[gkey]int64{}
	rows, err := db.Query("SELECT id,parent_id,name FROM groups WHERE user_id=0")
	if err != nil {
		log.Fatalf("list groups: %v", err)
	}
	for rows.Next() {
		var id, parent int64
		var name string
		if err := rows.Scan(&id, &parent, &name); err != nil {
			log.Fatalf("scan group: %v", err)
		}
		groups[gkey{parent, name}] = id
	}
	rows.Close()

	// Existing public bookmarks by normalised URL so re-runs do not duplicate.
	existing := map[string]int64{}
	brows, err := db.Query("SELECT id,url FROM bookmarks WHERE user_id=0")
	if err != nil {
		log.Fatalf("list bookmarks: %v", err)
	}
	for brows.Next() {
		var id int64
		var u string
		if err := brows.Scan(&id, &u); err != nil {
			log.Fatalf("scan bookmark: %v", err)
		}
		existing[normURL(u)] = id
	}
	brows.Close()

	insertGroup := "INSERT INTO groups(user_id,name,parent_id,sort,icon,created_at) VALUES(0,?,?,?,?,?)"
	insertBookmark := `INSERT INTO bookmarks(user_id,url,title,description,icon_url,icon_mime,icon,is_public,metadata,created_at,updated_at)
		VALUES(0,?,?,?,?,'',NULL,1,'{}',?,?)`
	linkVerb := "INSERT OR IGNORE"
	if db.Mode == "mysql" {
		linkVerb = "INSERT IGNORE"
	}

	var createdGroups, createdLinks, skipped int
	tx, err := db.Begin()
	if err != nil {
		log.Fatalf("begin: %v", err)
	}
	now := util.Now()

	ensureGroup := func(parent int64, name, icon string, sort int) (int64, bool, error) {
		k := gkey{parent, name}
		if id, ok := groups[k]; ok {
			return id, false, nil
		}
		res, err := tx.Exec(insertGroup, name, parent, sort, icon, now)
		if err != nil {
			return 0, false, err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return 0, false, err
		}
		groups[k] = id
		return id, true, nil
	}

	for ci, cat := range sf.Categories {
		catID, _, err := ensureGroup(0, strings.TrimSpace(cat.Name), strings.TrimSpace(cat.Icon), ci+1)
		if err != nil {
			log.Fatalf("create category %q: %v", cat.Name, err)
		}
		for gi, g := range cat.Groups {
			gid, created, err := ensureGroup(catID, strings.TrimSpace(g.Name), "", gi+1)
			if err != nil {
				log.Fatalf("create group %q: %v", g.Name, err)
			}
			if created {
				createdGroups++
			}
			for _, s := range g.Sites {
				u := strings.TrimSpace(s.URL)
				if _, err := util.SafeURL(u); err != nil {
					skipped++
					continue
				}
				key := normURL(u)
				bid, ok := existing[key]
				if !ok {
					var res sql.Result
					var ierr error
					if *dry {
						existing[key] = -1
						createdLinks++
						continue
					}
					res, ierr = tx.Exec(insertBookmark, u, strings.TrimSpace(s.Name), strings.TrimSpace(s.Desc), strings.TrimSpace(s.Icon), now, now)
					if ierr != nil {
						log.Fatalf("insert bookmark %q: %v", u, ierr)
					}
					bid, ierr = res.LastInsertId()
					if ierr != nil {
						log.Fatalf("last id: %v", ierr)
					}
					existing[key] = bid
					createdLinks++
				}
				if !*dry && bid > 0 {
					if _, err := tx.Exec(linkVerb+" INTO bookmark_groups(bookmark_id,group_id) VALUES(?,?)", bid, gid); err != nil {
						log.Fatalf("link bookmark %d: %v", bid, err)
					}
				}
			}
		}
	}

	if *dry {
		_ = tx.Rollback()
	} else if err := tx.Commit(); err != nil {
		log.Fatalf("commit: %v", err)
	}

	fmt.Printf("categories=%d groups_created=%d bookmarks_created=%d skipped=%d dry_run=%v\n",
		len(sf.Categories), createdGroups, createdLinks, skipped, *dry)
}

func normURL(u string) string {
	return strings.ToLower(strings.TrimRight(strings.TrimSpace(u), "/"))
}
