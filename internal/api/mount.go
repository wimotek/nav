package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"nav/internal/model"
	"nav/internal/util"
)

// groupOwner returns the owner id for a group create/mount target: admins may
// target the site scope (0), everyone else is pinned to their own id.
func groupOwner(u model.User, bodyOwner int64) int64 {
	if u.IsAdmin() && bodyOwner == 0 {
		return 0
	}
	return u.ID
}

// canMountSource enforces the mount privacy rule: you may only mount a public
// group (owner 0) or one of your own groups (admins may mount any).
func canMountSource(u model.User, src model.Group) error {
	if src.UserID == 0 {
		return nil
	}
	if u.IsAdmin() {
		return nil
	}
	if src.UserID == u.ID {
		return nil
	}
	return fmt.Errorf("can only mount public or own groups")
}

// wouldCreateGroupCycle detects whether attaching a group under parentID and
// pointing it at sourceID would create a cycle through either the parent chain
// or a chain of mount targets.
func (a *API) wouldCreateGroupCycle(groups map[int64]model.Group, groupId, parentID, sourceID int64) bool {
	ancestors := map[int64]bool{}
	if groupId > 0 {
		ancestors[groupId] = true
	}
	seen := map[int64]bool{}
	cur := parentID
	for cur > 0 {
		if cur == groupId || seen[cur] {
			return true
		}
		seen[cur] = true
		ancestors[cur] = true
		next, ok := groups[cur]
		if !ok {
			return false
		}
		cur = next.ParentID
	}
	if sourceID <= 0 {
		return false
	}
	if ancestors[sourceID] {
		return true
	}
	// BFS over the descendants and mount-targets of sourceID: if any of them
	// is the target group or one of its ancestors, the mount would close a ring.
	children := map[int64][]int64{}
	for _, g := range groups {
		children[g.ParentID] = append(children[g.ParentID], g.ID)
	}
	queue := []int64{sourceID}
	visited := map[int64]bool{}
	for len(queue) > 0 {
		gid := queue[0]
		queue = queue[1:]
		if visited[gid] {
			continue
		}
		visited[gid] = true
		if ancestors[gid] {
			return true
		}
		if g, ok := groups[gid]; ok {
			if g.SourceGroupID > 0 {
				queue = append(queue, g.SourceGroupID)
			}
			queue = append(queue, children[gid]...)
		}
	}
	return false
}

// mountGroup mounts an existing source group into either the caller's personal
// collection or (admins only) the site scope. Idempotent: mounting the same
// source under the same parent at the same scope returns the existing group.
func (a *API) mountGroup(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	srcID, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	groups, _, users, err := a.db.LoadScopeOwners()
	if err != nil {
		fail(w, 500, err)
		return
	}
	src, ok := groups[srcID]
	if !ok {
		fail(w, 404, fmt.Errorf("source group not found"))
		return
	}
	var body struct {
		TargetScope string `json:"target_scope"`
		ParentID    int64  `json:"parent_id"`
		Name        string `json:"name"`
		Icon        string `json:"icon"`
		Sort        int    `json:"sort"`
	}
	_ = decode(r, &body)
	targetScope := "mine"
	if body.TargetScope == "site" {
		targetScope = "site"
	}
	targetOwner := int64(u.ID)
	if targetScope == "site" {
		if !u.IsAdmin() {
			fail(w, 403, fmt.Errorf("administrator only"))
			return
		}
		targetOwner = 0
	} else {
		if err := canMountSource(u, src); err != nil {
			fail(w, 403, err)
			return
		}
	}
	parentID := body.ParentID
	if parentID > 0 {
		p, ok := groups[parentID]
		if !ok || p.UserID != targetOwner {
			fail(w, 400, fmt.Errorf("invalid target parent group"))
			return
		}
	}
	// Idempotency: same owner + parent + source already mounted.
	for _, g := range groups {
		if g.UserID == targetOwner && g.ParentID == parentID && g.SourceGroupID == srcID {
			var rg model.ResolvedGroup
			rg.Group = g
			rg.Resolve(groups, func(id int64) string { return ownerLabelAPI(id, users) })
			writeJSON(w, 200, map[string]any{"group": rg, "existed": true})
			return
		}
	}
	if a.wouldCreateGroupCycle(groups, 0, parentID, srcID) {
		fail(w, 400, fmt.Errorf("mount cycle detected"))
		return
	}
	if !a.quotaCheck(w, u, targetOwner, "groups") {
		return
	}
	sort := body.Sort
	if sort == 0 {
		if my, err := a.db.ListGroups(targetOwner); err == nil {
			sort = len(my) + 1
		}
	}
	g := model.Group{
		UserID:        targetOwner,
		Name:          strings.TrimSpace(body.Name),
		ParentID:      parentID,
		Sort:          sort,
		Icon:          strings.TrimSpace(body.Icon),
		SourceGroupID: srcID,
	}
	if err := a.db.CreateGroup(&g); err != nil {
		fail(w, 500, err)
		return
	}
	action := "group.mount.mine"
	if targetScope == "site" {
		action = "group.mount.public"
	}
	var rg model.ResolvedGroup
	rg.Group = g
	rg.Resolve(groups, func(id int64) string { return ownerLabelAPI(id, users) })
	_ = a.db.Audit(u.Username, action, rg.Name, util.JSON(rg), util.ClientIP(r))
	writeJSON(w, 201, map[string]any{"group": rg, "existed": false})
}

// detachGroup removes the mount relationship (source_group_id) from a group
// while keeping the group itself and any overlay bookmarks.
func (a *API) detachGroup(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	id := idParam(r)
	g, err := a.db.QueryGroupByID(id)
	if err != nil {
		fail(w, 404, fmt.Errorf("group not found"))
		return
	}
	if !a.mayWrite(u, g.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	groups, _, users, err := a.db.LoadScopeOwners()
	if err != nil {
		fail(w, 500, err)
		return
	}
	// If the name/icon were inherited, resolve them before dropping the mount.
	var rg model.ResolvedGroup
	rg.Group = g
	rg.Resolve(groups, func(id int64) string { return ownerLabelAPI(id, users) })
	g.Name = rg.Name
	g.Icon = rg.Icon
	g.SourceGroupID = 0
	if err := a.db.UpdateGroup(&g); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "group.detach", g.Name, util.JSON(g), util.ClientIP(r))
	writeJSON(w, 200, rg)
}

// ownerLabelAPI renders the owner of a group/bookmark the way the UI expects.
func ownerLabelAPI(userID int64, users map[int64]model.User) string {
	if userID == model.ScopeSite {
		return "public"
	}
	if u, ok := users[userID]; ok {
		return "@" + u.Username
	}
	return "#" + strconv.FormatInt(userID, 10)
}
