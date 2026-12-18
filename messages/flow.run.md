# summary

Run the active version of an autolaunched flow.

# description

Run a flow that has no trigger and display its output variables. The flow can change data in your org.

Use --input or --input-file to supply a JSON object. Use ISO 8601 strings for dates and date/times, arrays for collections, and objects for records and Apex-defined values. For a record, include the sObject type in attributes.type.

The command checks the inputs against the active version and asks for confirmation. The default answer is no. Use --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal.

The command rechecks the active version immediately before sending the request. If it detects a version change, it stops. Salesforce selects the active version when it processes the request. If the connection fails after submission, check the org before trying again because the flow might have run.

The command exits with code 0 on success, 1 on a fault, cancellation or other failure, 2 for invalid usage, and 69 if the confirmation times out after 60 seconds.

# examples

- Run a flow with inline input variables:

  <%= config.bin %> <%= command.id %> --target-org test-sandbox --flow Start_Account_Onboarding --input '{"accountId":"001XXXXXXXXXXXXXXX","amount":42.5,"isPriority":true}'

- Run a flow in a pipeline with input from a file and return JSON:

  <%= config.bin %> <%= command.id %> --target-org test-sandbox --flow Start_Account_Onboarding --input-file inputs.json --no-prompt --json

# flags.flow.summary

API name of the autolaunched flow to run.

# flags.input.summary

Input variables for the flow as a JSON object.

# flags.input-file.summary

Path to a JSON file that contains the flow's input variables.

# flags.no-prompt.summary

Run without asking for confirmation.

# confirm

Run %s (active version %s) in %s? The flow can change data in the org.

# success

%s (active version %s) succeeded in %s.

# fault

Error: %s (active version %s) faulted in %s.
Fault: %s
Try this: Check the input variables and the flow's fault details.

# columns.variable

Output Variable

# columns.value

Value

# error.cannotPrompt

sf flow run can't ask for confirmation when you use --json or run without a terminal.

# error.cannotPrompt.actions

Add --no-prompt to run the flow without asking for confirmation.

# error.timeout

The confirmation timed out, so the flow didn't run.

# error.timeout.actions

Run the command again and answer the prompt, or add --no-prompt to run the flow without asking for confirmation.

# error.readInputFile

Couldn't read the input file "%s".

# error.readInputFile.actions

Check the file path and read permissions.

# error.invalidInput

Provide a valid JSON object with --input or --input-file.

# hint.input

Check the input variable names and types in Flow Builder.

# hint.name

Check the flow API name and target org.

# hint.inactive

Activate the flow in Flow Builder, and then run the command again.

# hint.changed

Check the new active version and its inputs before you run the command again.

# hint.type

Choose an autolaunched flow that has no trigger.

# hint.unconfirmed

Check the org before you run the command again.
