# ADR-0019 — 自定义共享域自动识别（配置规则与 `*.domain.ts`）

## 背景

ADR-0018 固定了四个内置域，识别规则也写死在插件里。用户希望把「一类工作」的域做成可扩展的：同一台机器或同一类项目命中某个领域时，域自动激活，不必每个项目重复写 `domains`。两种需求同时存在：

- 简单条件（操作系统、主机名）应当只改配置文件，不写代码；
- 复杂条件（目录内容、外部命令、环境变量之外的判断）允许用户写一段自己的检测逻辑。

2026-12-15 设计讨论中，用户明确要求：

- TS 接口只要领域名、`description` 和一个返回布尔的 `detect()`；不要在接口里声明 `os` / `hostname` 字段，也不要传检测上下文；
- `os` / `hostname` 作为默认实现，直接写在用户级配置文件里；
- 插件负责目录扫描、类型声明与编辑器配置，用户不需要搭 TypeScript 工程。

## 决定

### TS 检测器接口

`pi-dual-mem/domain-detector` 导出：

```ts
export interface DomainDetector {
  readonly name: string;
  readonly description: string;
  readonly detect: () => boolean;
}
```

- `name` 与共享域名规则一致：`^[a-z][a-z0-9-]{0,63}$`，不能是保留名 `self` / `global`。
- `description` 非空；用于 `Active domains` 索引和 `/dual-mem status`。
- `detect()` 只返回布尔值；插件不向它传上下文，也不支持返回原因字符串。需要操作系统或主机名时，检测器自己 import `node:os` / 读 `process.platform`。
- 用户定义同名 `domainDefinitions` 时，用户说明优先；检测器的 `description` 只作兜底。

### 文件位置与加载

- 目录：`<agentDir>/dual-mem/domain-detectors/`，与数据目录的默认值相同，但不跟随 `dataDir` 配置移动。
- 扫描：目录顶层的 `*.domain.ts`，按文件名排序；不做递归。
- 加载：Node 原生类型擦除 + `createRequire`，不引入 ts-node、esbuild 或编译缓存；每次扫描先清该文件的 require 缓存。文件必须是可擦除语法（不能有 `enum`、`namespace` 等）。
- 编辑器：首次扫描时创建目录；目录里没有 `tsconfig.json` 时生成一份，`paths` 把 `pi-dual-mem/domain-detector` 指到插件自己的 `src/domain-detector.ts`。已有的 `tsconfig.json` 永不覆盖。
- 任何一个文件加载失败、导出形状不对、`detect()` 抛错或返回非布尔值，都只产生一条启动警告并跳过该文件，不影响其他域和记忆加载。

### 配置文件默认实现

用户级 `pi-dual-mem.json` 增加 `domainDetectors`：

```json
{
  "domainDetectors": {
    "work-laptop": {
      "description": "Work laptop setup",
      "os": ["windows"],
      "hostname": ["MY-LAPTOP"]
    },
    "linux-box": {
      "description": "Linux build box",
      "os": ["linux"]
    }
  }
}
```

- 规则的键就是域名；`description` 必填非空。
- `os` 取 `linux` / `macos` / `windows`；`hostname` 大小写不敏感。字段之间 AND，数组内 OR；至少写一个条件，空条件规则被忽略并产生警告。
- `os` / `hostname` 只属于配置规则，不进入 TS 接口；JSON 里不能写 `detect`。
- 只允许用户级设置；项目 `.pi/pi-dual-mem.json` 写 `domainDetectors` 会被忽略并警告，与 `domainDefinitions` / 预算键同级。

### 激活与展示

- 激活顺序：显式 `domains` / `defaultDomains` → 内置域 → `domainDetectors` 配置规则 → `*.domain.ts` 文件；按域名去重，已激活的域不重复追加。
- `/dual-mem status` 对自动激活的域显示 `(auto: <原因>)`：配置规则为 `os windows` / `hostname MY-LAPTOP` 组合；文件检测器为 `detector <文件名>`。
- 检测器描述与内置定义一样先铺进 `domainDefinitions`，随后用户定义覆盖同名项；空域仍然只进 `Active domains` 索引，不建目录。
- 检测逻辑同步执行，读盘与用户代码都在插件主进程里；错误转为警告，不阻塞启动。

## 被否决的选项

- **TS 接口里声明 `os` / `hostname`**：用户明确不要；声明式字段会把简单条件固化成接口的一部分，复杂条件仍要写代码，反而多一层。
- **向 `detect()` 传 cwd / agentDir / os / hostname 上下文**：用户要的是最小接口；需要这些值时检测器自己从 Node 读取，插件不维护第二套上下文。
- **在接口里返回字符串原因**：布尔接口更简单；状态原因由插件生成，避免用户控制状态栏文本。
- **自动安装 ts-node 或带编译缓存**：Node 22.18+ 已原生擦除类型；多一个依赖和编译目录不值得。
- **把 `domainDetectors` 放进项目配置**：识别条件描述的是这台机器/这类环境，不是某个仓库；项目配置只保留 `domains` 与 `writePolicy`。
- **沙箱化用户检测器**：检测器与插件同进程，能读 fs 和 env；这是用户自己放在 agent 目录里的代码，文档明确说明权限，不做假隔离。
- **让检测器自动建域目录**：与 ADR-0018 相同，自动激活只影响激活列表和索引，不产生空目录。

## 后果

- 新增 `src/domain-detector.ts`、`src/domain-detectors.ts`、`src/domain-name.ts`；`src/config.ts` 增加 `domainDetectors` 解析与检测结果合并。
- 用户级配置 schema 增加 `domainDetectors`；`PROJECT_CONFIG_KEYS` 仍只有 `domains` 与 `writePolicy`。
- 新技能 `skills/pi-dual-mem-domain-detector/SKILL.md` 记录两种写法、目录、接口、tsconfig 与排查；`skills/pi-dual-mem/SKILL.md` 的设置表补一行。
- 测试：`test/unit/domain-detectors.test.ts` 覆盖配置规则匹配、非法规则、文件扫描、类型导入、错误跳过、tsconfig 生成与 `loadConfig` 集成。
- 安全边界：`*.domain.ts` 在插件进程里执行，拥有与插件相同的文件与网络权限；只应放入自己信任的代码，不要从不可信来源复制。
