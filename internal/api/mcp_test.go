package api

import (
	"encoding/json"
	"testing"
)

func TestMCPToolsHaveValidObjectInputSchemas(t *testing.T) {
	adminCtx := AuthContext{
		User:        &UserRecord{ID: 1, Username: "owner", Role: "owner", IsActive: true},
		Method:      "api_token",
		TokenScopes: "site:read,site:write,personal:read,personal:write,mcp",
	}
	tools := listAllowedMCPTools(adminCtx)
	if len(tools) == 0 {
		t.Fatalf("expected non-empty MCP tools list")
	}

	raw, err := json.Marshal(map[string]any{"tools": tools})
	if err != nil {
		t.Fatalf("failed to marshal tools: %v", err)
	}

	var decoded struct {
		Tools []map[string]any `json:"tools"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("failed to unmarshal tools: %v", err)
	}

	for i, tool := range decoded.Tools {
		schema, ok := tool["inputSchema"].(map[string]any)
		if !ok || schema == nil {
			t.Fatalf("tools[%d] (%v) missing object inputSchema", i, tool["name"])
		}
		if schema["type"] != "object" {
			t.Fatalf("tools[%d] (%v) inputSchema.type = %v, want object", i, tool["name"], schema["type"])
		}
		if _, ok := schema["properties"].(map[string]any); !ok {
			t.Fatalf("tools[%d] (%v) inputSchema.properties must be an object", i, tool["name"])
		}
	}
}

func TestMCPToolScopeFilteringPreventsUserEscalation(t *testing.T) {
	userCtx := AuthContext{
		User:        &UserRecord{ID: 2, Username: "alice", Role: "user", IsActive: true},
		Method:      "api_token",
		TokenScopes: "site:read,site:write,personal:read,personal:write,mcp",
	}
	tools := listAllowedMCPTools(userCtx)
	seen := map[string]bool{}
	for _, tool := range tools {
		seen[tool.Name] = true
	}
	if !seen["list_my_bookmarks"] || !seen["create_my_bookmark"] || !seen["list_site_bookmarks"] {
		t.Fatalf("expected user personal and site:read tools to be exposed")
	}
	if seen["create_site_bookmark"] || seen["delete_site_bookmark"] {
		t.Fatalf("regular user must never receive admin site:write tools")
	}
}
