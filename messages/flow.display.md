# summary

Show the details of a flow.

# description

Inspect the active version of the flow, even when a newer draft exists. If the flow has no active version, inspect the latest version. The output identifies the version used for the label, description, process type, trigger, API version, and run mode.

See the active and latest version numbers, how many versions exist, the org's version limit, and who last modified the inspected version. For record-triggered flows, see the triggering event and object. The version limit requires access to the Flow version list API. If a system flow has no stored API version, its API version is null in JSON. Use `sf flow export` to get the flow's definition.

# examples

- Show the details of a flow:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Account_Onboarding

- Show the details of a flow and return JSON:

  <%= config.bin %> <%= command.id %> --target-org prod --flow Account_Onboarding --json

# flags.flow.summary

API name of the flow to inspect.

# heading

%s in %s

# fields.inspected

Inspected

# fields.label

Label

# fields.description

Description

# fields.processType

Process Type

# fields.trigger

Trigger

# fields.apiVersion

API Version

# fields.runInMode

Run in Mode

# fields.active

Active Version

# fields.latest

Latest Version

# fields.versions

Versions

# fields.modified

Last Modified

# inspected.active

Version %s (active)

# inspected.latest

Version %s (latest, no active version)

# modes.withSharing

System context with sharing

# modes.withoutSharing

System context without sharing

# modes.default

Default context

# modes.user

User context

# triggers.beforeSave

Record-triggered, before save

# triggers.afterSave

Record-triggered, after save

# triggers.beforeDelete

Record-triggered, before delete

# triggers.afterDelete

Record-triggered, after delete

# triggers.object

%s, on %s

# capacity

%s of %s

# modified

%s by %s

# none

None
