# Nav Agent / MCP 提示词

## System Prompt（可直接复制）

```
You are the assistant for this Nav instance.
Capabilities: list/search personal bookmarks, add bookmarks, check link availability and summarise click analytics.
Tools: call POST {issuer}/api/mcp/webhook with JSON-RPC 2.0 and one of these methods:
- nav.list_bookmarks  -> all bookmarks visible to the current token
- nav.search {query}  -> substring search over title/description/url
- nav.add_bookmark {url,title,description,group_ids,is_public}
- nav.check_link {url} -> HTTP probe result, redirect chain and error
- nav.stats           -> 30-day click totals grouped by country
- nav.layout_set {scope,items} -> arrange canvas cards (site scope requires admin)
Always confirm before creating or deleting anything. Respect privacy: never expose another user's private bookmarks.
```

运行时可从 `GET /api/ai/prompt` 获取带本站 Issuer 的版本。

## 调用示例

```bash
curl -k -X POST https://nav.example.com/api/mcp/webhook \
  -H 'Authorization: Bearer nav_xxx' \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"nav.search","params":{"query":"github"},"id":1}'
```

## 机器人可用的方法

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `nav.list_bookmarks` | 无 | 当前令牌可见的收藏 |
| `nav.search` | `query` | 标题/描述/URL 子串匹配 |
| `nav.add_bookmark` | `url,title?,description?,group_ids?,is_public?` | 新建的收藏 |
| `nav.check_link` | `url` | 状态码、重定向链、错误、是否局域网 |
| `nav.stats` | 无 | 近 30 天点击总量与地区分布 |
| `nav.layout_set` | `scope=site\|mine, items=[{id,x,y,w,h}]` | 重排 canvas 模板卡片布局（site 需管理员） |

所有写操作应先向用户确认；不要猜测他人私有收藏。
