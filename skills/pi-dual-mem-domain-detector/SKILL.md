---
name: pi-dual-mem-domain-detector
description: "Write or debug pi-dual-mem custom domain detectors — triggers: domain detector, domains.detectors, auto-activate a shared domain, *.domain.ts, domain detection by os or hostname, detector tsconfig, detector warning."
metadata:
  author: mystery4f
  version: "1.1"
created: 2026-12-15T17:35
updated: 2026-12-19T16:49
---
# pi-dual-mem domain detectors
A domain detector activates a shared memory domain without a project `domains.active` entry. Two forms exist; start with the config rule unless the condition needs real code.

## Config rule (no TypeScript)
Use the user-level config, `<agentDir>/pi-dual-mem.json` (default `~/.pi/agent/pi-dual-mem.json`). The project file may not set this key:

```json
{
  "domains": {
    "detectors": {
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
}
```

| Field | Meaning |
| --- | --- |
| key | Shared-domain name: `^[a-z][a-z0-9-]{0,63}$`, not `self` or `global` |
| `description` | Required non-empty text for `Active domains` and `/dual-mem status` |
| `os` | Array of `linux` / `macos` / `windows`; entries are ORed |
| `hostname` | Array of hostnames, case-insensitive; entries are ORed |

`os` and `hostname` are ANDed; at least one is required. A bad rule is reported at startup and skipped. `domains.definitions` of the same name wins for the description.

## TypeScript detector
Put a top-level `*.domain.ts` file in `<agentDir>/dual-mem/domain-detectors/` (default `~/.pi/agent/dual-mem/domain-detectors/`). The default export implements the public type:

```ts
import os from "node:os";
import type { DomainDetector } from "pi-dual-mem/domain-detector";

export default {
  name: "work-laptop",
  description: "Work laptop setup",
  detect() {
    return process.platform === "win32" && os.hostname().toLowerCase() === "my-laptop";
  },
} satisfies DomainDetector;
```

- `detect()` takes no arguments and must return a boolean; throw or a non-boolean result is reported and the file is ignored.
- The interface deliberately has no `os` / `hostname` fields or context parameter; import Node APIs inside the file.
- The plugin scans the directory top level only, sorted by file name, and loads with Node's native type stripping. The file must use erasable syntax: no `enum`, `namespace`, parameter properties or other constructs that need code generation.
- On first use the plugin creates the directory and a `tsconfig.json` whose `paths` maps `pi-dual-mem/domain-detector` to the plugin type file. An existing `tsconfig.json` is never overwritten; keep the mapping if you replace it.
- Settings and detector files are read at session start. Open a new session, compact, or run `/dual-mem refresh` for a new snapshot; `/dual-mem status` reads the current config immediately.
- Two files with the same `name`: the first by file name wins and the later one is reported. Config rules and file detectors may share a name; activation is deduplicated.

## Activation and status
Order: explicit `domains.active` / `domains.defaults` → built-in domains → `domains.detectors` → `*.domain.ts`, deduplicated. Detected domains appear in `Active domains` and `/dual-mem status`:

```text
Domain work-laptop (auto: os windows, hostname MY-LAPTOP)
Domain personal-box (auto: detector personal.domain.ts)
```

An auto-activated domain with no entries appears only in the `Active domains` index; no directory or empty section is created.

## Troubleshooting
- Warning `Could not load domain detector ...` — syntax or import error; run the file directly with `node <file>` to see the full error.
- Warning about `name`, `description` or `detect()` — the default export does not match `DomainDetector`.
- Warning `detect() must return a boolean` — return `true` / `false`, not a truthy string.
- Detector not listed — check file extension `.domain.ts`, that it is directly inside the detector directory, and that the returned value is `true` on this machine.
- Editor does not resolve `pi-dual-mem/domain-detector` — keep the generated `tsconfig.json` in the detector directory and open that directory as the workspace, or add its `paths` mapping to your own config.

## Security
Detector files run inside the pi process with the plugin's file and network permissions. They are not sandboxed. Only put code there that you wrote or trust; do not copy a detector from an untrusted source.
