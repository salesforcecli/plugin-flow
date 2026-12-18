# summary

List the flows in an org.

# description

Show each flow's API name, process type, active and latest version numbers, and last modified date. The process type and date come from the latest version. If no version is active, the Active column shows None and activeVersionNumber is null in JSON.

Use `sf flow display` to inspect a flow or `sf flow version list` to see all its versions. If any page can't be read, the command fails without returning a partial list.

# examples

- List the flows in an org:

  <%= config.bin %> <%= command.id %> --target-org prod

- List only flows that have an active version:

  <%= config.bin %> <%= command.id %> --target-org prod --active

- List autolaunched flows and return JSON:

  <%= config.bin %> <%= command.id %> --target-org prod --process-type AutoLaunchedFlow --json

# flags.active.summary

Show only flows that have an active version.

# flags.process-type.summary

Show only flows of this process type, such as AutoLaunchedFlow. Use a processType value from the Metadata API Flow reference.

# heading

Flows in %s

# columns.flow

Flow

# columns.processType

Process Type

# columns.active

Active

# columns.latest

Latest

# columns.lastModified

Last Modified

# none

None

# empty

No flows match the selected filters.
