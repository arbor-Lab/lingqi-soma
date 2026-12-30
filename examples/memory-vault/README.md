# CompanionBot 示例记忆库（Markdown Vault）

本目录是完全虚构的示例记忆库，用于演示 M1 B4.5 的类 Obsidian Markdown Vault 记忆后端：

- **真相源**：每条记忆对应根目录下一份独立 `.md` 文件，YAML frontmatter 记录元数据与标注，正文使用 `[[wikilink]]` 建立双链。
- **可直接用 Obsidian 打开**：在 Obsidian 中选择「打开本地仓库（Open folder as vault）」并指向本目录 `examples/memory-vault`，即可直接查看双向链接与关系图谱。
- **可重建索引**：`MarkdownVaultMemoryStore` 会在 `.index/memory-index.db` 中维护 SQLite + FTS5 trigram 二级索引；删除 `.index/` 后重新打开或调用 `rebuildIndex()` 即可全量重建。

## 示例笔记结构

- `星露谷春季种草莓.md` → 链接到 `[[矿洞铜矿探险]]`、`[[雨天热红茶偏好]]`
- `矿洞铜矿探险.md` → 链接到 `[[星露谷春季种草莓]]`、`[[周末联机钓鱼约定]]`
- `周末联机钓鱼约定.md` → 链接到 `[[星露谷春季种草莓]]`
- `雨天热红茶偏好.md` → 被 `星露谷春季种草莓.md` 引用（演示反向链接）
