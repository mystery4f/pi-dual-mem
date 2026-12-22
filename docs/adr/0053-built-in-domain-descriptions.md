# ADR-0053 — Built-in domain descriptions

## Background

The four built-in shared domains (`pi-plugin`, `git`, `java`, `typescript`) carried no description anywhere. `dual_mem_list_domains` printed them as `name [built-in]` with no description while user-defined domains had one, and the `<dual-mem-domains>` system-prompt index printed `- pi-plugin` with no description. The model could not tell what belongs in each built-in domain: a memory about aihead worker orchestration was written into `pi-plugin` because its purpose was invisible.

ADR-0018 originally decided that built-in domains carry no description and that descriptions come only from user `domains.definitions`. This ADR revises that decision.

## Decision

- `BuiltInDomain` carries a required `readonly description: string`; each of the four built-in domains ships one English sentence:
  - `pi-plugin`: "Generic pi extension and plugin development only: extension API, tool and card rendering, settings keys and package layout gotchas; never facts about one specific plugin's product."
  - `git`: "Git workflows and repository conventions: branching, commit and PR hygiene, release practices."
  - `java`: "Java code conventions, build tools and pitfalls in Java projects."
  - `typescript`: "TypeScript code conventions, patterns and pitfalls in TypeScript projects."
- `detectBuiltInDomains` returns the built-in description on every `DetectedDomain`.
- `withDetectedDomains` in `src/config.ts` seeds every `BUILT_IN_DOMAINS` entry as `{ name, description }`. A user `domains.definitions` entry for the same name still wins and replaces the description.
- The `dual-mem-guidance` routing sentence tells the model to pick the shared domain whose description in the Active domains index matches the fact, and to ask the user when none matches.
- `dual_mem_list_domains` and the Active domains index render the description through their existing description path with no further change.

## Rejected options

- **Keep descriptions out of the plugin and explain each domain only in docs**: the model reads the Active domains index and `dual_mem_list_domains`, not the repository docs.
- **Make the description optional and only set it in a user config**: the zero-config built-in behaviour is the point; requiring an entry defeats it.
- **Drop built-in domains in favour of detectors with descriptions**: detection rules are already built-in and unchanged; the gap was the missing label, not the activation mechanism.

## Consequences

- Fresh projects show each built-in domain with its description in `dual_mem_list_domains` and in the Active domains index.
- A user definition of the same name still overrides the built-in description.
- Tests: `test/unit/builtin-domains.test.ts`, `test/unit/config.test.ts`, `test/unit/domain-tool.test.ts`, `test/integration/injection.test.ts`.
