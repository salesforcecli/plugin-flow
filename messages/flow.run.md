# summary

Run the active version of an autolaunched flow.

# description

Run a flow that has no trigger and display its output variables. The flow can change data in your org.

Use --input or --input-file to supply a JSON object. Use ISO 8601 strings for dates and date/times, arrays for collections, and objects for records and Apex-defined values. For a record, include the sObject type in attributes.type.

Save input files as UTF-8. If the CLI can't preserve a number's decimal value when sending the inputs, it exits with code 2 before running the flow.

The command checks the inputs against the active version and asks for confirmation. The default answer is no. Use --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal.

Salesforce runs the version active when it starts the interview. If the CLI detects an activation change before submission, it checks your inputs against the new active version and asks again unless you specified --no-prompt. If the active version changes again during this check, the command stops without submitting the request.

In JSON, versionNumber identifies the last version the CLI checked. The active version can change between that check and execution. If the connection fails after submission, check the org before trying again because the flow might have run.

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

Path to a UTF-8 JSON file that contains the flow's input variables.

# flags.no-prompt.summary

Run without asking for confirmation.

# confirm

Run the active version of %s (currently version %s) in %s? The flow can change data in the org.

# confirm.changed

The active version changed. Inputs passed validation for %s version %s. Run the active version in %s? The flow can change data in the org.

# success

%s (last checked version %s) succeeded in %s.

# fault

Error: %s (last checked version %s) faulted in %s.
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

# error.invalidEncoding

The input file contains invalid UTF-8. The flow didn't run.

# error.invalidEncoding.actions

Save the JSON file as UTF-8 and try again.

# error.inexactNumber

The CLI can't preserve the exact value of a number in the input. The flow didn't run.

# error.inexactNumber.actions

Check the range and precision of the numbers in your input.

# error.unexpected

The CLI couldn't confirm whether the flow ran.

# error.unexpected.actions

Check the target org before trying again.

# hint.input

Check the input variable names and types in Flow Builder.

# hint.name

Check the flow API name and target org.

# hint.inactive

Activate the flow in Flow Builder, and then run the command again.

# hint.changed

Wait until the active version is stable, then run the command again.

# hint.type

Choose an autolaunched flow that has no trigger.

# hint.unconfirmed

Check the org before you run the command again.
