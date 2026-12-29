# summary

Delete an inactive flow and all its versions.

# description

This command deletes the flow definition and every version in the target org. You can't undo this operation with the CLI. To delete specific versions, use `sf flow version delete`.

Deactivate the active version in Flow Builder first. To check which flows call this flow, run `sf flow dependencies list --target-org <org> --flow <flow> --direction Callers`.

The command shows the flow, number of versions, and target org before asking for confirmation. The default answer is no. If the versions change after inspection, Salesforce rejects the request. This command requires API version 69.0 or later and supports up to 100 versions per flow.

Use --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal. Press Ctrl-C to cancel the prompt (exit code 1). If you don't answer within 60 seconds, the command exits with code 69. Neither action deletes the flow.

If the connection fails after submission, the flow might have been deleted. The command exits with code 1 without retrying. Check the org with `sf flow display` before trying again.

# examples

- Delete a flow after confirming its name and version count:

  <%= config.bin %> <%= command.id %> --target-org test-sandbox --flow Old_Lead_Router

- Delete a flow without a prompt and return JSON:

  <%= config.bin %> <%= command.id %> --target-org test-sandbox --flow Old_Lead_Router --no-prompt --json

# flags.flow.summary

API name of the flow to delete, including its namespace if applicable.

# flags.no-prompt.summary

Delete the flow and all its versions without asking for confirmation.

# scope.single

%s and its %s version from %s

# scope.multiple

%s and its %s versions from %s

# confirm

Delete %s? This can't be undone.

# success

Deleted %s.

# error.cannotPrompt

sf flow delete can't ask for confirmation when you use --json or run without a terminal.

# error.cannotPrompt.actions

Add --no-prompt to delete the flow without asking for confirmation.

# error.timeout

The confirmation timed out, so the flow wasn't deleted.

# error.timeout.actions

Run the command again and answer the prompt, or add --no-prompt to delete the flow without asking for confirmation.

# error.canceled

Canceled. The flow wasn't deleted.

# error.active

Flow %s has an active version (%s) in %s, so the flow wasn't deleted.

# hint.active

Deactivate version %s in Flow Builder, and then run the command again.

# error.missing

Flow %s doesn't exist in %s.

# hint.missing

Run `sf flow list --target-org %s` to see the flows in the org.

# error.unconfirmed

Salesforce didn't confirm the deletion. Flow %s might have been deleted from %s. The command didn't retry the request.

# hint.unconfirmed

Run `sf flow display --target-org %s --flow %s` to check whether the flow exists before trying again.

# error.unexpected

Couldn't confirm the deletion. Check the flow in the target org before trying again.
