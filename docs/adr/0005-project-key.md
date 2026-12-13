# ADR-0005 — 项目键取 git remote 归一化，回退绝对路径

## 背景

项目记忆必须跟着项目走，而不是跟着当前 shell 的目录或机器上的某个克隆路径走。同一个仓库可以在不同路径克隆，不同仓库也可能同名；Windows 与 POSIX 的路径分隔符和保留文件名不同。

## 决定

- 项目根用 `git rev-parse --show-toplevel` 解析；不是 git 仓库时用当前工作目录的真实绝对路径。
- 项目键取 `git config --get-regexp '^remote\..*\.url$'` 的 remote 列表，按优先级选第一个可用 URL：名为 `origin` 的 remote，其次当前分支跟踪的 remote（`git rev-parse --abbrev-ref --symbolic-full-name @{upstream}` 输出 `origin/main` 时取前缀 `origin`），最后按 remote 名字排序。URL 归一化为 `host[:port]/path`：支持 `https://`、`http://`、`ssh://`、`git://` 与 scp 风格 `user@host:path`，去掉末尾 `.git`；同一组 remote 在不同机器上得到同一个键。
- 没有可用 remote、或 remote 是本地路径 / `file://` 时，项目键为 `local/<绝对路径>`。
- 项目键编码为单级目录名：路径分隔符换成 `__`；Windows 上清理保留字符、结尾点和空格、设备名；超过 200 字节时截断并追加 sha256 前 8 位。
- 项目库路径为 `projects/<编码后的项目键>/MEMORY.md`。

## 被否决的选项

- **用仓库目录名或最后一段路径**：不同组织下同名仓库会串记忆，同名本地目录也会串。
- **直接用原始 remote URL**：协议、用户名、端口和 `.git` 后缀不同会造成同一仓库多个键；带凭据的 URL 还会把密码写进目录名。
- **只用当前 cwd**：在子目录启动就变成另一个项目，记忆碎片化。
- **只用哈希**：不可读，用户无法从目录名知道是哪个项目。

## 后果

- 同一仓库的不同克隆共享项目记忆；不同仓库即使同名也隔离。
- 修改或删除 remote 会改变项目键，旧目录需要手动迁移或保留。
- 本地非 git 项目的键带绝对路径，跨机器不共享；这是有意的隔离。
- Windows 的目录名规则必须单测，不能只在 POSIX 上验证。

## 修订

- 2026-12-13：POSIX 上本地键不再带双斜杠。`local/` 之后接绝对路径去掉开头分隔符的部分：`local/home/me/proj`；Windows 仍是 `local/C:/work/repo`。旧写法 `local//home/me/proj` 编码出的目录名（`local____home__…`）只出现在修复前的 POSIX 机器上，把目录改名为 `local__home__…` 即可。`scripts/import-legacy.mjs` 按同一规则把旧插件的 `local/<目录名>` 还原成项目键，再求目标目录。
- 2026-12-13：多 remote 时不再只按名字排序。克隆里同时有 `fork` 与 `origin` 时，`fork` 名字更小会被选中，两个克隆因此分成两个库。改为 `origin` → 当前分支跟踪的 remote → 名字排序（issue #12）。
