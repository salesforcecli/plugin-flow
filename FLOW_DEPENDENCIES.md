# Flow dependency analysis

## Find direct callers and callees

```bash
sf flow dependencies list --target-org my-org --flow Account_Onboarding
sf flow dependencies list --target-org my-org --flow Account_Onboarding --direction Callees
sf flow dependencies list --target-org my-org --flow Account_Onboarding --direction Callers --json
```

The command inspects the active version of each flow, falling back to its latest
version when there is no active version. Callees include direct subflows and Apex
actions. Callers include flows that name the selected flow as a subflow.
The search excludes Apex source and indirect calls.

A caller search reads metadata for each visible flow in batches of up to four.
Use `--direction Callees` to read a single flow. If a required page or metadata
record can't be read, the command fails. In JSON, an empty array means the search
completed without matches. A null value means the direction was omitted.

## Inspect an explicit scan scope

`flow dependencies` reads direct relationships for a selected Flow and an explicit scan scope. Run it from the plugin-flow checkout after compiling:

```bash
node bin/run.js flow dependencies \
  --target-org my-org \
  --flow-name Account_Onboarding \
  --scan-flow FirstCaller \
  --scan-flow SecondCaller
```

Names, definition IDs and version IDs are resolved from the authenticated org. `--scan-flow` is optional and repeatable; it selects candidate caller Flows whose metadata will be inspected. It does not request an automatic org-wide scan. The root and explicit caller list are capped at 20 Flow definitions.

The command reads selected Flow metadata and queries the dependency API for incoming/outgoing records. API-reported Apex callers can be displayed without supplying an Apex class name. A relationship to a Flow definition does not establish a dependency on a particular inactive version and is not a deletion assessment.

Use `--version-policy latest` (the default) or `--version-policy active`. Active requires an active version for every explicitly selected Flow and does not silently fall back. Flow names are DeveloperName values; `--namespace` applies to the root and explicit scan Flows.

Console output includes the root identity and incoming/outgoing evidence. `--json` also returns scan scope, provider status and coverage warnings. Empty or limited dependency-API results do not prove that no relationship exists.

This command is read-only. Its supported scope is direct relationships: no recursive traversal, complete caller enumeration, Apex source parser, arbitrary runtime reference discovery, manifest generation or delete eligibility is claimed. Use version-management assessment for normal-delete eligibility.
