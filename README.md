# Salesforce Flow CLI Plugin

![npm (scoped)](https://img.shields.io/npm/v/@salesforce/plugin-flow)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](https://opensource.org/license/apache-2-0)
[![Commitizen friendly](https://img.shields.io/badge/commitizen-friendly-brightgreen.svg)](http://commitizen.github.io/cz-cli/)

## Introduction

List flows, inspect versions, find direct dependencies, export XML, run active autolaunched flows, delete inactive flows, and run flow tests. The Flow Basics commands use `@salesforce/flow-node`. Flow tests use `@salesforce/apex-node`.

### Building the Plugin

Clone the project and `cd` into it:

```
$ git clone git@github.com:salesforcecli/plugin-flow.git
$ cd plugin-flow
```

Ensure you have [Yarn](https://yarnpkg.com/) installed, then run:

```
$ yarn install
$ yarn build
```

<br />

### Linking the Plugin

Link the plugin from the `plugin-flow` package directory and then run your command:

```
$ sf plugins link .
$ sf flow run test -o myOrg@example.com
```

Alternatively, you can also run the command from the `plugin-flow` package directory without linking the plugin:

```
$ bin/dev.js flow run test -o myOrg@example.com
```

<br />

### Running the Test Suite

Test the test suite locally by building the project first and then running the tests.

```
$ yarn build
$ yarn test
```

<br />

# Commands

<!-- commands -->
* [`sf flow delete`](#sf-flow-delete)
* [`sf flow dependencies list`](#sf-flow-dependencies-list)
* [`sf flow display`](#sf-flow-display)
* [`sf flow export`](#sf-flow-export)
* [`sf flow get test`](#sf-flow-get-test)
* [`sf flow list`](#sf-flow-list)
* [`sf flow run`](#sf-flow-run)
* [`sf flow run test`](#sf-flow-run-test)

## `sf flow delete`

Delete an inactive flow and all its versions.

```
USAGE
  $ sf flow delete -o <value> --flow <value> [--json] [--flags-dir <value>] [--api-version <value>] [-p]

FLAGS
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --no-prompt            Delete the flow and all its versions without asking for confirmation.
      --api-version=<value>  Override the api version used for api requests made by this command
      --flow=<value>         (required) API name of the flow to delete, including its namespace if applicable.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Delete an inactive flow and all its versions.

  This command deletes the flow definition and every version in the target org. You can't undo this operation with the
  CLI. To delete specific versions, use `sf flow version delete`.

  Deactivate the active version in Flow Builder first. To check which flows call this flow, run `sf flow dependencies
  list --target-org <org> --flow <flow> --direction Callers`.

  The command shows the flow, number of versions, and target org before asking for confirmation. The default answer is
  no. If the versions change after inspection, Salesforce rejects the request. This command requires API version 69.0 or
  later and supports up to 100 versions per flow.

  Use --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal. Press
  Ctrl-C to cancel the prompt (exit code 1). If you don't answer within 60 seconds, the command exits with code 69.
  Neither action deletes the flow.

  If the connection fails after submission, the flow might have been deleted. The command exits with code 1 without
  retrying. Check the org with `sf flow display` before trying again.

EXAMPLES
  Delete a flow after confirming its name and version count:

    $ sf flow delete --target-org test-sandbox --flow Old_Lead_Router

  Delete a flow without a prompt and return JSON:

    $ sf flow delete --target-org test-sandbox --flow Old_Lead_Router --no-prompt --json
```

_See code: [src/commands/flow/delete.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/delete.ts)_

## `sf flow dependencies list`

List the flows and Apex actions that a flow calls and the flows that call it.

```
USAGE
  $ sf flow dependencies list -o <value> --flow <value> [--json] [--flags-dir <value>] [--api-version <value>] [--direction
    Callers|Callees]

FLAGS
  -o, --target-org=<value>         (required) Username or alias of the target org. Not required if the `target-org`
                                   configuration variable is already set.
      --api-version=<value>        Override the api version used for api requests made by this command
      --direction=Callers|Callees  Show only the flows that call this flow (Callers) or only what this flow calls
                                   (Callees). Defaults to both directions.
      --flow=<value>               (required) API name of the flow to inspect.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  List the flows and Apex actions that a flow calls and the flows that call it.

  Inspect the active version of the flow, or the latest version when no version is active. Callees are the subflows and
  Apex actions that this version calls directly. A subflow reference names a flow and Salesforce resolves its version at
  runtime.

  To find callers, the command reads the active version of each visible flow, or its latest version if none is active.
  The search covers direct subflow references in flow metadata. It excludes Apex source, other metadata, and indirect
  dependencies. Caller discovery reads metadata once per visible flow and can take longer in large orgs. Use --direction
  Callees to skip the caller search.

  If a required read fails, the command fails without returning a partial result. None means the search found no
  references in the requested scope. In JSON, an empty array means the search found no matches and null means that
  direction wasn't requested.

EXAMPLES
  Show what a flow calls and which flows call it:

    $ sf flow dependencies list --target-org prod --flow Opportunity_After_Save

  List flows that call a flow and return JSON:

    $ sf flow dependencies list --target-org prod --flow Route_Approval --direction Callers --json

  Show the subflows and Apex actions a flow calls directly:

    $ sf flow dependencies list --target-org prod --flow Opportunity_After_Save --direction Callees
```

_See code: [src/commands/flow/dependencies/list.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/dependencies/list.ts)_

## `sf flow display`

Show the details of a flow.

```
USAGE
  $ sf flow display -o <value> --flow <value> [--json] [--flags-dir <value>] [--api-version <value>]

FLAGS
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command
      --flow=<value>         (required) API name of the flow to inspect.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Show the details of a flow.

  Inspect the active version of the flow, even when a newer draft exists. If the flow has no active version, inspect the
  latest version. The output identifies the version used for the label, description, process type, trigger, API version,
  and run mode.

  See the active and latest version numbers, how many versions exist, the org's version limit, and who last modified the
  inspected version. For record-triggered flows, see the triggering event and object. The version limit requires access
  to the Flow version list API. If a system flow has no stored API version, its API version is null in JSON. Use `sf
  flow export` to get the flow's definition.

EXAMPLES
  Show the details of a flow:

    $ sf flow display --target-org prod --flow Account_Onboarding

  Show the details of a flow and return JSON:

    $ sf flow display --target-org prod --flow Account_Onboarding --json
```

_See code: [src/commands/flow/display.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/display.ts)_

## `sf flow export`

Export the definition of one flow version to an XML file.

```
USAGE
  $ sf flow export -o <value> --flow <value> [--json] [--flags-dir <value>] [--api-version <value>]
    [--version-number <value>] [-d <value>] [--overwrite]

FLAGS
  -d, --output-dir=<value>      [default: .] Directory to write the file to. The command creates the directory if
                                needed.
  -o, --target-org=<value>      (required) Username or alias of the target org. Not required if the `target-org`
                                configuration variable is already set.
      --api-version=<value>     Override the api version used for api requests made by this command
      --flow=<value>            (required) API name of the flow to export.
      --overwrite               Replace the output file if it exists.
      --version-number=<value>  Version number to export. Defaults to the active version, or the latest if none is
                                active.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Export the definition of one flow version to an XML file.

  Write <flow>.flow-meta.xml without a project or manifest. The command exports the active version by default, or the
  latest version if the flow has no active version. Use --version-number to select a specific version.

  The command verifies the version returned by the Metadata API before writing the file. Use --overwrite to replace an
  existing file. This command leaves source tracking unchanged.

EXAMPLES
  Export the active version to the current directory:

    $ sf flow export --target-org prod --flow Account_Onboarding

  Export a specific version and replace an existing file:

    $ sf flow export --target-org prod --flow Account_Onboarding --version-number 11 --output-dir exports \
      --overwrite

  Export a flow in a pipeline and return JSON:

    $ sf flow export --target-org prod --flow Account_Onboarding -d exports --json
```

_See code: [src/commands/flow/export.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/export.ts)_

## `sf flow get test`

Display test results for a specific asynchronous test run.

```
USAGE
  $ sf flow get test -o <value> -i <value> [--json] [--flags-dir <value>] [--api-version <value>]
    [--detailed-coverage -c] [-d <value>] [-r human|tap|junit|json] [--concise]

FLAGS
  -c, --code-coverage           Retrieve code coverage results.
  -d, --output-dir=<value>      Directory in which to store test result files.
  -i, --test-run-id=<value>     (required) ID of the test run.
  -o, --target-org=<value>      (required) Username or alias of the target org. Not required if the `target-org`
                                configuration variable is already set.
  -r, --result-format=<option>  [default: human] Format of the test results.
                                <options: human|tap|junit|json>
      --api-version=<value>     Override the api version used for api requests made by this command
      --concise                 Display only failed test results; works with human-readable output only.
      --detailed-coverage       Not available for flow tests.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Display test results for a specific asynchronous test run.

  Provide a flow test run ID to display test results for an enqueued or completed asynchronous test run. The test run ID
  is displayed after running the "sf flow run test" command.

  To see code coverage results, use the --code-coverage flag with --result-format. The output displays a high-level
  summary of the test run and the code coverage values for flow tests in your org. If you specify human-readable result
  format, use the --detailed-coverage flag to see detailed coverage results for each test method run.

EXAMPLES
  Display flow test results for your default org using a test run ID:

    $ sf flow get test --test-run-id <test run id>

  Similar to previous example, but output the result in JUnit format:

    $ sf flow get test --test-run-id <test run id> --result-format junit

  Also retrieve code coverage results and output in JSON format:

    $ sf flow get test --test-run-id <test run id> --code-coverage --json

  Specify a directory in which to save the test results from the org with the “me@my.org” username (rather than your
  default org):

    $ sf flow get test --test-run-id <test run id> --code-coverage --output-dir <path to outputdir> --target-org \
      me@my.org'
```

_See code: [src/commands/flow/get/test.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/get/test.ts)_

## `sf flow list`

List the flows in an org.

```
USAGE
  $ sf flow list -o <value> [--json] [--flags-dir <value>] [--api-version <value>] [--active] [--process-type
    <value>]

FLAGS
  -o, --target-org=<value>    (required) Username or alias of the target org. Not required if the `target-org`
                              configuration variable is already set.
      --active                Show only flows that have an active version.
      --api-version=<value>   Override the api version used for api requests made by this command
      --process-type=<value>  Show only flows of this process type, such as AutoLaunchedFlow. Use a processType value
                              from the Metadata API Flow reference.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  List the flows in an org.

  Show each flow's API name, process type, active and latest version numbers, and last modified date. The process type
  and date come from the latest version. If no version is active, the Active column shows None and activeVersionNumber
  is null in JSON.

  Use `sf flow display` to see the active and latest version numbers for a flow. If any page can't be read, the command
  fails without returning a partial list.

EXAMPLES
  List the flows in an org:

    $ sf flow list --target-org prod

  List only flows that have an active version:

    $ sf flow list --target-org prod --active

  List autolaunched flows and return JSON:

    $ sf flow list --target-org prod --process-type AutoLaunchedFlow --json
```

_See code: [src/commands/flow/list.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/list.ts)_

## `sf flow run`

Run the active version of an autolaunched flow.

```
USAGE
  $ sf flow run -o <value> --flow <value> [--json] [--flags-dir <value>] [--api-version <value>] [--input
    <value> | --input-file <value>] [-p]

FLAGS
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --no-prompt            Run without asking for confirmation.
      --api-version=<value>  Override the api version used for api requests made by this command
      --flow=<value>         (required) API name of the autolaunched flow to run.
      --input=<value>        Input variables for the flow as a JSON object.
      --input-file=<value>   Path to a UTF-8 JSON file that contains the flow's input variables.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Run the active version of an autolaunched flow.

  Run a flow that has no trigger and display its output variables. The flow can change data in your org.

  Use --input or --input-file to supply a JSON object. Use ISO 8601 strings for dates and date/times, arrays for
  collections, and objects for records and Apex-defined values. For a record, include the sObject type in
  attributes.type.

  Save input files as UTF-8. If the CLI can't preserve a number's decimal value when sending the inputs, it exits with
  code 2 before running the flow.

  The command checks the inputs against the active version and asks for confirmation. The default answer is no. Use
  --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal.

  Salesforce runs the version active when it starts the interview. If the CLI detects an activation change before
  submission, it checks your inputs against the new active version and asks again unless you specified --no-prompt. If
  the active version changes again during this check, the command stops without submitting the request.

  In JSON, versionNumber identifies the last version the CLI checked. The active version can change between that check
  and execution. If the connection fails after submission, check the org before trying again because the flow might have
  run.

  The command exits with code 0 on success, 1 on a fault, cancellation or other failure, 2 for invalid usage, and 69 if
  the confirmation times out after 60 seconds.

EXAMPLES
  Run a flow with inline input variables:

    $ sf flow run --target-org test-sandbox --flow Start_Account_Onboarding --input \
      '{"accountId":"001XXXXXXXXXXXXXXX","amount":42.5,"isPriority":true}'

  Run a flow in a pipeline with input from a file and return JSON:

    $ sf flow run --target-org test-sandbox --flow Start_Account_Onboarding --input-file inputs.json --no-prompt \
      --json
```

_See code: [src/commands/flow/run.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/run.ts)_

## `sf flow run test`

Invoke flow tests in an org.

```
USAGE
  $ sf flow run test -o <value> [--json] [--flags-dir <value>] [--api-version <value>] [-r human|tap|junit|json]
    [--concise] [-d <value>] [-c] [-y] [-l RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests] [-n <value>... | -s
    <value>... | -t <value>...]

FLAGS
  -c, --code-coverage           Retrieve code coverage results.
  -d, --output-dir=<value>      Directory in which to store test result files.
  -l, --test-level=<option>     Level of tests to run; default is RunLocalTests.
                                <options: RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests>
  -n, --class-names=<value>...  Flow names that contain flow tests to run.
  -o, --target-org=<value>      (required) Username or alias of the target org. Not required if the `target-org`
                                configuration variable is already set.
  -r, --result-format=<option>  [default: human] Format of the test results.
                                <options: human|tap|junit|json>
  -s, --suite-names=<value>...  Not available for flow tests.
  -t, --tests=<value>...        Flow test names to run.
  -y, --synchronous             Run flow tests for one flow synchronously; if not specified, tests are run
                                asynchronously.
      --api-version=<value>     Override the api version used for api requests made by this command
      --concise                 Display only failed test results; works with human-readable output only.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Invoke flow tests in an org.

  Specify which tests to run by using the --class-names flag followed by the names of the flows you want to test. For
  example, if you save a flow with the name Flow1, then use: --class-names Flow1.

  To see code coverage results, use the --code-coverage flag with --result-format. The output displays a high-level
  summary of the test run and the code coverage values for classes in your org. If you specify human-readable result
  format, use the --detailed-coverage flag to see detailed coverage results for each test method run.

  By default, "flow run test" runs asynchronously and immediately returns a test run ID. If you use the -–synchronous
  flag, you can use the --wait flag to specify the number of minutes to wait; if the tests finish in that timeframe, the
  command displays the results. If the tests haven't finished by the end of the wait time, the command displays a test
  run ID. Use the "flow get test --test-run-id" command to get the results.

  To run both Flow and Apex tests together, run the "sf logic run test" CLI command, which has similar flags as this
  command, but expands the --tests flag to also include Apex tests.

  You must have the "View All Data" org system permission to use this command. The permission is disabled by default and
  can be enabled only by a system administrator.

EXAMPLES
  Run all local tests in your default org:

    $ sf flow run test --test-level RunLocalTests

  Run all the Flow1 and Flow2 flow tests in the org with alias “scratchOrg”:

    $ sf flow run test --target-org scratchOrg --class-names Flow1 --class-names Flow2

  Run specific Flow1 and Flow2 flow tests in your default org:

    $ sf flow run test --tests Flow1.Test1 --tests Flow2.Test2 --test-level RunSpecifiedTests

  Run all tests synchronously in your default org; the command waits to display the test results until all tests
  finish:

    $ sf flow run test –synchronous

  Run all local tests in the org with the username “me@my.org”; save the output to the specified directory:

    $ sf flow run test --test-level RunLocalTests --output-dir /Users/susan/temp/cliOutput --target-org me@my.org

FLAG DESCRIPTIONS
  -l, --test-level=RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests  Level of tests to run; default is RunLocalTests.

    Here's what the levels mean:

    - RunLocalTests — All tests in your org are run, except the ones that originate from installed managed and unlocked
    packages.
    - RunAllTestsInOrg — All tests are run. The tests include all tests in your org, including tests of managed
    packages.
    - RunSpecifiedTests - Only the tests that you specify with the --tests flag are run.

  -n, --class-names=<value>...  Flow names that contain flow tests to run.

    Default is all flow tests. If you select --class-names, you can't specify --tests.

  -s, --suite-names=<value>...  Not available for flow tests.

    Not available for flow tests.

  -t, --tests=<value>...  Flow test names to run.

    Default is all flow tests. If you specify --tests, you can't specify --class-names.
```

_See code: [src/commands/flow/run/test.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/run/test.ts)_
<!-- commandsstop -->
