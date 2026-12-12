package data

import (
	"sort"
	"strings"

	"nav/internal/model"
)

// urlKey mirrors the API-layer normalisation used for duplicate detection:
// scheme/host are lower-cased and trailing slashes stripped, so a projected
// item and an explicitly saved overlay item of the same site compare equal.
func urlKey(raw string) string {
	return strings.TrimRight(strings.ToLower(strings.TrimSpace(raw)), "/")
}

func ownerLabel(userID int64, users map[int64]model.User) string {
	if userID == model.ScopeSite {
		return "public"
	}
	if u, ok := users[userID]; ok {
		return "@" + u.Username
	}
	return "#" + itoa(userID)
}

func itoa(v int64) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var b [20]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

// Projection is the computed view of one or both scopes: the owner's real
// groups plus any mounted (projected) sub-groups, and the owner's bookmarks
// plus the live-synced public items projected in through every mount.
// Projected groups/bookmarks are synthetic — they carry negative IDs and are
// never written back to the database. When built for a signed-in caller,
// Groups/SiteGroups split the user's and the site's group trees and Bookmarks
// concatenates both scopes (site first, then the user's), mirroring the API.
type Projection struct {
	Groups     []model.ResolvedGroup
	SiteGroups []model.ResolvedGroup
	Bookmarks  []model.ResolvedBookmark
}

// LoadScopeOwners gathers the stored groups and bookmarks for every owner a
// projection may need, plus the username map for owner labels.
func (d *DB) LoadScopeOwners() (map[int64]model.Group, map[int64]model.Bookmark, map[int64]model.User, error) {
	groups, err := d.AllGroups()
	if err != nil {
		return nil, nil, nil, err
	}
	bookmarks, err := d.AllBookmarks()
	if err != nil {
		return nil, nil, nil, err
	}
	users, err := d.AllUsers()
	if err != nil {
		return nil, nil, nil, err
	}
	return groups, bookmarks, users, nil
}

// project builds the projection for a single scope owner (0 = site, >0 = user).
// directPublicOnly restricts direct items to public ones (anonymous visitor
// view); mount projections are ALWAYS public-only regardless of this flag, so
// a private entry can never leak into a mounted public group.
func project(scopeOwner int64, directPublicOnly bool,
	groups map[int64]model.Group, bookmarks map[int64]model.Bookmark, users map[int64]model.User) Projection {

	label := func(id int64) string { return ownerLabel(id, users) }

	// 1. Real groups owned by the scope.
	realGroups := []model.Group{}
	for _, g := range groups {
		if g.UserID == scopeOwner {
			realGroups = append(realGroups, g)
		}
	}
	sort.Slice(realGroups, func(i, j int) bool {
		if realGroups[i].Sort != realGroups[j].Sort {
			return realGroups[i].Sort < realGroups[j].Sort
		}
		return realGroups[i].ID < realGroups[j].ID
	})
	outGroups := make([]model.ResolvedGroup, 0, len(realGroups))
	for _, g := range realGroups {
		var rg model.ResolvedGroup
		rg.Group = g
		rg.Resolve(groups, label)
		outGroups = append(outGroups, rg)
	}

	// 2. Direct bookmarks owned by the scope (respecting visibility), plus the
	//    per-group overlay sets used to de-duplicate projected items.
	var outBookmarks []model.ResolvedBookmark
	overlayCanonical := map[int64]map[int64]bool{} // group -> canonical id
	overlayURL := map[int64]map[string]bool{}      // group -> url key
	for _, b := range bookmarks {
		if b.UserID != scopeOwner {
			continue
		}
		if directPublicOnly && !b.IsPublic {
			continue
		}
		// A symlink whose target is private cannot be exposed in public mode.
		if directPublicOnly && b.IsSymlink() {
			if src, ok := bookmarks[b.Source()]; ok && !src.IsPublic {
				continue
			}
		}
		var rb model.ResolvedBookmark
		rb.Bookmark = b
		rb.Resolve(bookmarks)
		rb.CanonicalID = canonicalIDOf(rb)
		outBookmarks = append(outBookmarks, rb)
		uk := urlKey(rb.URL)
		for _, gid := range rb.GroupIDs {
			cset := overlayCanonical[gid]
			if cset == nil {
				cset = map[int64]bool{}
				overlayCanonical[gid] = cset
			}
			cset[rb.CanonicalID] = true
			uset := overlayURL[gid]
			if uset == nil {
				uset = map[string]bool{}
				overlayURL[gid] = uset
			}
			uset[uk] = true
		}
	}

	// 3. Index direct bookmarks by group and children by parent for the
	//    recursive mount walk.
	directByGroup := map[int64][]model.Bookmark{}
	for _, b := range bookmarks {
		for _, gid := range b.GroupIDs {
			directByGroup[gid] = append(directByGroup[gid], b)
		}
	}
	childrenByParent := map[int64][]model.Group{}
	for _, g := range groups {
		childrenByParent[g.ParentID] = append(childrenByParent[g.ParentID], g)
	}
	for _, arr := range childrenByParent {
		sort.Slice(arr, func(i, j int) bool {
			if arr[i].Sort != arr[j].Sort {
				return arr[i].Sort < arr[j].Sort
			}
			return arr[i].ID < arr[j].ID
		})
	}

	// 4. Projected items are de-duplicated across mounts by canonical id.
	projected := map[int64]*model.ResolvedBookmark{}
	// Virtual ids: site scope uses a 1e6 offset so virtual ids cannot collide
	// with real (positive) ids; user scope reuses the raw id space (negative).
	offset := int64(0)
	if scopeOwner == model.ScopeSite {
		offset = 1_000_000
	}

	var projectInto func(targetGroup, srcGroup int64, visited map[int64]bool)
	projectInto = func(targetGroup, srcGroup int64, visited map[int64]bool) {
		if visited[srcGroup] {
			return
		}
		src := groups[srcGroup]
		if src.ID == 0 {
			return
		}
		next := copySet(visited)
		next[srcGroup] = true

		// 4a. Project the public bookmarks assigned directly to srcGroup.
		for _, raw := range directByGroup[srcGroup] {
			if !raw.IsPublic {
				continue // strict privacy boundary for mounts
			}
			if raw.IsSymlink() {
				if deep, ok := bookmarks[raw.Source()]; ok && !deep.IsPublic {
					continue
				}
			}
			var rs model.ResolvedBookmark
			rs.Bookmark = raw
			rs.Resolve(bookmarks)
			cid := canonicalIDOf(rs)
			uk := urlKey(rs.URL)
			// Overlay wins: an explicit local item in the target group shadows
			// the projected copy of the same link.
			if overlayCanonical[targetGroup][cid] || overlayURL[targetGroup][uk] {
				continue
			}
			if proj, ok := projected[cid]; ok {
				if !containsInt64(proj.GroupIDs, targetGroup) {
					proj.GroupIDs = append(proj.GroupIDs, targetGroup)
				}
				continue
			}
			proj := rs
			proj.ID = -(offset + cid)
			proj.UserID = scopeOwner
			proj.GroupIDs = []int64{targetGroup}
			srcID := cid
			proj.SourceID = &srcID
			proj.CanonicalID = cid
			if rs.SourceUserID == 0 {
				proj.SourceUserID = raw.UserID
			}
			proj.Linked = true
			proj.Projected = true
			stored := proj
			projected[cid] = &stored
		}

		// 4b. If the source group is itself a mount, follow its origin.
		if src.SourceGroupID > 0 {
			projectInto(targetGroup, src.SourceGroupID, next)
		}

		// 4c. Recursively project descendant sub-groups as projected children.
		for _, sub := range childrenByParent[srcGroup] {
			if next[sub.ID] {
				continue
			}
			vGroup := -(scopeOwner*100000 + sub.ID)
			var rsub model.ResolvedGroup
			rsub.Group = sub
			rsub.Resolve(groups, label)
			vg := model.ResolvedGroup{
				Group: model.Group{
					ID:            vGroup,
					UserID:        scopeOwner,
					Name:          rsub.Name,
					ParentID:      targetGroup,
					Sort:          sub.Sort,
					Icon:          rsub.Icon,
					SourceGroupID: sub.ID,
				},
				SourceName:    rsub.Name,
				SourceOwner:   label(sub.UserID),
				Projected:     true,
			}
			outGroups = append(outGroups, vg)
			projectInto(vGroup, sub.ID, next)
		}
	}

	// 5. Walk every real mount owned by the scope.
	for _, g := range realGroups {
		if g.SourceGroupID > 0 {
			projectInto(g.ID, g.SourceGroupID, map[int64]bool{g.ID: true})
		}
	}

	for _, p := range projected {
		outBookmarks = append(outBookmarks, *p)
	}
	sort.Slice(outBookmarks, func(i, j int) bool {
		return abs64(outBookmarks[i].ID) < abs64(outBookmarks[j].ID)
	})

	return Projection{Groups: outGroups, Bookmarks: outBookmarks}
}

// GroupView is the resolved group list for one owner: the owner's real groups
// (with mount metadata) plus nothing synthetic, in sort order.
func (d *DB) GroupView(ownerID int64) ([]model.ResolvedGroup, error) {
	groups, _, users, err := d.LoadScopeOwners()
	if err != nil {
		return nil, err
	}
	label := func(id int64) string { return ownerLabel(id, users) }
	real := []model.Group{}
	for _, g := range groups {
		if g.UserID == ownerID {
			real = append(real, g)
		}
	}
	sort.Slice(real, func(i, j int) bool {
		if real[i].Sort != real[j].Sort {
			return real[i].Sort < real[j].Sort
		}
		return real[i].ID < real[j].ID
	})
	out := make([]model.ResolvedGroup, 0, len(real))
	for _, g := range real {
		var rg model.ResolvedGroup
		rg.Group = g
		rg.Resolve(groups, label)
		out = append(out, rg)
	}
	return out, nil
}

// AllUserGroups resolves every user-owned group (admin view) so the console
// can mount/detach across accounts.
func (d *DB) AllUserGroups() ([]model.ResolvedGroup, error) {
	groups, _, users, err := d.LoadScopeOwners()
	if err != nil {
		return nil, err
	}
	label := func(id int64) string { return ownerLabel(id, users) }
	var real []model.Group
	for _, g := range groups {
		if g.UserID > 0 {
			real = append(real, g)
		}
	}
	sort.Slice(real, func(i, j int) bool {
		if real[i].UserID != real[j].UserID {
			return real[i].UserID < real[j].UserID
		}
		if real[i].Sort != real[j].Sort {
			return real[i].Sort < real[j].Sort
		}
		return real[i].ID < real[j].ID
	})
	out := make([]model.ResolvedGroup, 0, len(real))
	for _, g := range real {
		var rg model.ResolvedGroup
		rg.Group = g
		rg.Resolve(groups, label)
		out = append(out, rg)
	}
	return out, nil
}

// ScopeProjection computes the projection for the bootstrap and list endpoints,
// mirroring the TS server exactly:
//
//	anonymous   -> { Groups: siteProj.groups, SiteGroups: siteProj.groups,
//	                   Bookmarks: siteProj.bookmarks }   (public site only)
//	signed-in   -> { Groups: mineProj.groups, SiteGroups: siteProj.groups,
//	                   Bookmarks: [...siteProj.bookmarks, ...mineProj.bookmarks] }
//
// The site scope is public-only for anonymous visitors and regular users, and
// fully visible (including private site entries) to admins. The user's own
// scope is always fully visible to them. The frontend splits Bookmarks into
// "site" (user_id==0) and "mine" (user_id!=0) sections.
func (d *DB) ScopeProjection(userID int64, isAdmin bool) (*Projection, error) {
	groups, bookmarks, users, err := d.LoadScopeOwners()
	if err != nil {
		return nil, err
	}
	if userID <= 0 {
		site := project(model.ScopeSite, true, groups, bookmarks, users)
		return &Projection{Groups: site.Groups, SiteGroups: site.Groups, Bookmarks: site.Bookmarks}, nil
	}
	site := project(model.ScopeSite, !isAdmin, groups, bookmarks, users)
	mine := project(userID, false, groups, bookmarks, users)
	return &Projection{
		Groups:     mine.Groups,
		SiteGroups: site.Groups,
		Bookmarks:  append(site.Bookmarks, mine.Bookmarks...),
	}, nil
}

// UserScopeProjection projects a single user's scope for the public
// /:username page. full (the viewer is the owner or an admin) returns every
// item; otherwise only public items are surfaced. The site scope is not
// included — a public profile shows that user's own navigation and mounts.
func (d *DB) UserScopeProjection(userID int64, full bool) (*Projection, error) {
	groups, bookmarks, users, err := d.LoadScopeOwners()
	if err != nil {
		return nil, err
	}
	p := project(userID, !full, groups, bookmarks, users)
	return &Projection{Groups: p.Groups, Bookmarks: p.Bookmarks}, nil
}

func canonicalIDOf(rb model.ResolvedBookmark) int64 {
	if rb.CanonicalID != 0 {
		return rb.CanonicalID
	}
	return rb.ID
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func copySet(m map[int64]bool) map[int64]bool {
	out := make(map[int64]bool, len(m)+1)
	for k, v := range m {
		out[k] = v
	}
	return out
}

func containsInt64(s []int64, v int64) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}
