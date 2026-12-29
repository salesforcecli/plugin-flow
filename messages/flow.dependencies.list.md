# summary

List the flows and Apex actions that a flow calls and the flows that call it.

# description

Inspect the active version of the flow, or the latest version when no version is active. Callees are the subflows and Apex actions that this version calls directly. A subflow reference names a flow and Salesforce resolves its version at runtime.

To find callers, the command reads the active version of each visible flow, or its latest version if none is active. The search covers direct subflow references in flow metadata. It excludes Apex source, other metadata, and indirect dependencies. Caller discovery reads metadata once per visible flow and can take longer in large orgs. Use --direction Callees to skip the caller search.

If a required read fails, the command fails without returning a partial result. None means the search found no references in the requested scope. In JSON, an empty array means the search found no matches and null means that direction wasn't requested.

# examples

- Show what a flow calls and which flows call it:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Opportunity_After_Save

- List flows that call a flow and return JSON:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Route_Approval --direction Callers --json

- Show the subflows and Apex actions a flow calls directly:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Opportunity_After_Save --direction Callees

# flags.flow.summary

API name of the flow to inspect.

# flags.direction.summary

Show only the flows that call this flow (Callers) or only what this flow calls (Callees). Defaults to both directions.

# heading.active

Dependencies of %s (active version %s) in %s

# heading.latest

Dependencies of %s (latest version %s) in %s

# callees

Calls

# callers

Called by

# columns.type

Type

# columns.name

Name

# none

None

# error.invalidDirection

Specify Callers or Callees for --direction.
