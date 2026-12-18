# Salesforce Flow CLI Plugin

![npm (scoped)](https://img.shields.io/npm/v/@salesforce/plugin-flow)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](https://opensource.org/license/apache-2-0)
[![Commitizen friendly](https://img.shields.io/badge/commitizen-friendly-brightgreen.svg)](http://commitizen.github.io/cz-cli/)

## Introduction

List flows, display version details, find direct dependencies, export XML, run autolaunched flows, invoke flow tests, and manage versions. Flow tests use `@salesforce/apex-node`. The Flow Basics and version management commands use `@salesforce/flow-node` from the [flows repository](https://github.com/forcedotcom/flows).

See [Flow version management](FLOW_VERSION_MANAGEMENT.md) and [Flow dependency analysis](FLOW_DEPENDENCIES.md) for command examples and backend compatibility.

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

### Developing with Flow Node

Clone `forcedotcom/flows` beside this checkout to use your local library while developing:

```bash
cd ../flows
yarn install --frozen-lockfile
yarn build
yarn link --link-folder .yarn-links

cd ../plugin-flow
yarn install --frozen-lockfile
yarn link --link-folder ../flows/.yarn-links @salesforce/flow-node
yarn compile
node bin/run.js flow version list --help
```

Rebuild Flow Node after library changes. The local link uses the same public package entry point as the installed dependency. If Yarn is not on your PATH, use `corepack yarn`.

### Running the Test Suite

Test the test suite locally by building the project first and then running the tests.

```
$ yarn build
$ yarn test
```

<br />

# Commands

<!-- commands -->

- [`sf flow dependencies`](#sf-flow-dependencies)
- [`sf flow dependencies list`](#sf-flow-dependencies-list)
- [`sf flow display`](#sf-flow-display)
- [`sf flow export`](#sf-flow-export)
- [`sf flow get test`](#sf-flow-get-test)
- [`sf flow list`](#sf-flow-list)
- [`sf flow run`](#sf-flow-run)
- [`sf flow run test`](#sf-flow-run-test)
- [`sf flow version delete`](#sf-flow-version-delete)
- [`sf flow version job report`](#sf-flow-version-job-report)
- [`sf flow version list`](#sf-flow-version-list)
- [`sf flow version prune`](#sf-flow-version-prune)

## `sf flow dependencies`

Inspect direct Flow dependencies and references in a target org.

```
USAGE
  $ sf flow dependencies -o <value> -f <value> [--json] [--flags-dir <value>] [--api-version <value>] [--namespace
    <value>] [--scan-flow <value>...] [--version-policy latest|active]

FLAGS
  -f, --flow-name=<value>        (required) API DeveloperName of the root Flow (without a namespace prefix).
  -o, --target-org=<value>       (required) Username or alias of the target org. Not required if the `target-org`
                                 configuration variable is already set.
      --api-version=<value>      Override the api version used for api requests made by this command
      --namespace=<value>        Namespace of the root and scanned Flows; omit for unmanaged Flows.
      --scan-flow=<value>...     Additional caller Flow DeveloperName to inspect; repeat for more Flows (20 total
                                 including the root).
      --version-policy=<option>  [default: latest] Select the latest or active version of each explicitly named Flow.
                                 <options: latest|active>

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Inspect direct Flow dependencies and references in a target org.

  Resolve the root Flow from --flow-name in --target-org, then read the selected version's metadata and extract its
  subflow references. Names, definition IDs, and version IDs are resolved from the org on every run; no fixture names or
  IDs are built into the command. Inspect additional candidate caller Flows when explicitly provided with --scan-flow.
  Also query MetadataComponentDependency for incoming and outgoing references to the root definition and selected
  version.

  --scan-flow is optional and repeatable. It defines which candidate caller Flows to inspect; it is not an automatic
  search for every caller in the org. Without it, the command still reads the root Flow and queries the dependency API,
  but incoming references can be incomplete.

  The default version policy is latest, including Draft versions. The active policy requires an active version for every
  selected Flow; it does not fall back silently. Flow names are DeveloperName values; use --namespace separately. The
  namespace applies to the root and explicitly selected scan Flows.

  This read-only command does not deploy, activate, execute, or delete metadata. It does not scan Apex source, resolve
  arbitrary runtime references, traverse dependencies recursively, generate a manifest, or claim a complete org-wide
  impact analysis. Empty dependency-API results do not mean no dependencies. Console output shows the root identity and
  incoming/outgoing relationships with their evidence. Use --json for structured results, including scan scope,
  dependency-API status, and coverage warnings.

EXAMPLES
  Inspect any Flow by its API DeveloperName in an authenticated org:

    $ sf flow dependencies --target-org my-org --flow-name MyFlowApiName

  Also inspect two candidate caller Flows without changing the command implementation:

    $ sf flow dependencies --target-org my-org --flow-name MyFlowApiName --scan-flow FirstCaller --scan-flow \
      SecondCaller

  Select active versions in a namespace and return structured evidence and coverage information:

    $ sf flow dependencies --target-org my-org --namespace acme --flow-name MyFlowApiName --version-policy active \
      --json
```

_See code: [src/commands/flow/dependencies.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/dependencies.ts)_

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

_See code: [src/commands/flow/dependencies/list.ts](src/commands/flow/dependencies/list.ts)_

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

_See code: [src/commands/flow/display.ts](src/commands/flow/display.ts)_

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

_See code: [src/commands/flow/export.ts](src/commands/flow/export.ts)_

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

  Use `sf flow display` to inspect a flow or `sf flow version list` to see all its versions. If any page can't be read,
  the command fails without returning a partial list.

EXAMPLES
  List the flows in an org:

    $ sf flow list --target-org prod

  List only flows that have an active version:

    $ sf flow list --target-org prod --active

  List autolaunched flows and return JSON:

    $ sf flow list --target-org prod --process-type AutoLaunchedFlow --json
```

_See code: [src/commands/flow/list.ts](src/commands/flow/list.ts)_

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
      --input-file=<value>   Path to a JSON file that contains the flow's input variables.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Run the active version of an autolaunched flow.

  Run a flow that has no trigger and display its output variables. The flow can change data in your org.

  Use --input or --input-file to supply a JSON object. Use ISO 8601 strings for dates and date/times, arrays for
  collections, and objects for records and Apex-defined values. For a record, include the sObject type in
  attributes.type.

  The command checks the inputs against the active version and asks for confirmation. The default answer is no. Use
  --no-prompt to skip confirmation. This flag is required with --json or without an interactive terminal.

  The command rechecks the active version immediately before sending the request. If it detects a version change, it
  stops. Salesforce selects the active version when it processes the request. If the connection fails after submission,
  check the org before trying again because the flow might have run.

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

_See code: [src/commands/flow/run.ts](src/commands/flow/run.ts)_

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

## `sf flow version delete`

Delete selected Flow versions normally, or force-delete one version with interactive confirmation.

```
USAGE
  $ sf flow version delete -o <value> -f <value> --versions <value>... [--json] [--flags-dir <value>] [--api-version
    <value>] [--namespace <value>] [--dry-run] [-p] [--async | --force]

FLAGS
  -f, --flow=<value>         (required) API DeveloperName of the Flow, without its namespace prefix.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --no-prompt            Authorize normal deletion without prompting; ignored by --force, which requires typed
                             confirmation.
      --api-version=<value>  Override the api version used for api requests made by this command
      --async                Queue normal deletion as a server job and return its job ID. Cannot be combined with
                             --force.
      --dry-run              Preview normal deletion from the list, or force-deletion impact, without queuing or
                             deleting anything.
      --force                Queue force deletion of one version after an interactive impact preview and typed Flow API
                             name confirmation.
      --namespace=<value>    Namespace of the Flow; omit for an unmanaged Flow.
      --versions=<value>...  (required) Version number or inclusive range; repeat the flag for multiple values.
                             Comma-separated values are also supported. With --force, specify exactly one number.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Delete selected Flow versions normally, or force-delete one version with interactive confirmation.

  Select versions of one Flow by API name. Use --namespace separately for a namespaced Flow. Asynchronous normal
  deletion and force deletion require API 69.0 or later. The API-version flag is optional: the CLI uses the configured
  version or discovers the latest version supported by the org. Use --api-version only when an explicit override is
  needed; the command does not silently replace an older configured version.

  Repeat --versions to select multiple numbers or inclusive ranges, for example --versions 1 --versions 3-5.
  Comma-separated values remain supported, including when mixed with repeated flags. The selection is limited to 200
  distinct versions. Each requested version receives a result; missing or blocked versions do not remove eligible
  siblings from the request.

  Normal deletion previews the exact selection using the Flow version list and asks for confirmation when input and
  output are terminals. The prompt defaults to no and allows 60 seconds. Use -p or --no-prompt to explicitly authorize
  deletion without a prompt. The compatibility flags --yes and -y still work. With --json, or without an interactive
  terminal, the command previews unless --no-prompt is specified. --dry-run always previews, including when an approval
  flag is also supplied.

  Without --async, approval sends one synchronous bulk-delete request containing every resolved version ID. Core checks
  each version and returns its individual deletion result in that response. The CLI displays the per-version results and
  returns. It does not create or poll a background job.

  With --async, approval submits one BULK_DELETE job containing a JSON array of the resolved version IDs and returns its
  job ID immediately. The job continues server-side after the CLI closes. Use 'sf flow version job report' with that ID,
  the same target org and API version to read its status. Complete means the job finished; it does not establish each
  version outcome. --dry-run never submits a job. JSON and noninteractive execution still require --no-prompt; otherwise
  they preview only. --async cannot be combined with --force.

  A normal preview reads each selected version's deletable flag, reason code, message and saved-interview count from the
  list. Preview does not send a deletion or job request. HAS_INTERVIEWS is displayed as INTERVIEWS (n) using the list's
  savedInterviewCount, including zero; the CLI does not calculate this total. Both execution modes send every resolved
  selected ID, including versions blocked in the list. Core rechecks the versions during execution. Missing version
  numbers remain visible and are never substituted. An execution request with no existing selected versions stops after
  preview with exit code 1, without confirmation or a deletion request. Requests are not automatically retried.

  Last-version protection and other deletion rules are enforced by Core. Preview displays the list's current result; it
  does not simulate a different deletion policy.

  Value options also accept the compatible bare name/value form: target-org my-org flow MyFlow versions 1,2,4-6. Bare
  and dashed options can be mixed, including repeated versions. Supported bare names are target-org, flow, versions,
  namespace and api-version. Boolean options still require dashes. Singleton value options cannot be repeated.

  Synchronous execution returns the customer-facing results, summary and blockingReasons from the bulk-delete response.
  Prepared SDK plans are not included. Each version reports its own outcome and reason; one blocked version does not
  prevent eligible versions from being deleted. Asynchronous submissions report the queued job ID and status, not
  per-version deletion outcomes. An unresolved version is not sent; a partial asynchronous submission exits 68, and an
  entirely unresolved selection queues nothing.

  A completed preview exits 0 even when selected versions are blocked. Synchronous execution exits 0 when all requested
  actions succeed, 68 for confirmed partial success, and 1 for wholly blocked, failed or unconfirmed outcomes.
  Cancellation exits 1, invalid usage exits 2, and a confirmation deadline expires with exit 69. Reconcile unconfirmed
  outcomes before another attempt.

  Force deletion

  --force accepts exactly one positive version number. Commas, ranges and repeated --versions flags are rejected before
  any API call. Force deletion requires interactive input and output, including --dry-run, and cannot be used with
  --json. Core returns the impact counts and every blocker. The preview shows interviews by status, running interviews,
  orchestration interviews and autosaved interviews. Autosave status records are displayed separately from flow
  interviews.

  Force deletion preserves the last remaining version of a Flow. Active versions, unsupported statuses, packaged
  versions, high-scale flows, running interviews and in-progress orchestrations can block it. Paused, failed and
  finished interviews are impact counts rather than blockers. Both preview and execution require Delete Flows and Force
  Delete Flow Versions; the CLI does not grant permissions.

  Force execution always requires typing the exact Flow API name. --no-prompt, --yes and -y cannot bypass the prompt.
  The prompt has a two-minute deadline. A mismatch or cancellation exits 1; expiration exits 69. Both cases send no
  force-delete execution request. --dry-run displays the checks and counts without submitting a job.

  After confirmation, the command sends one force-delete request. SUCCESS with QUEUED acknowledges a new job;
  IN_PROGRESS returns the job already queued or running for that version. Neither means the version has been deleted.
  The command prints the job ID and returns without polling. Use 'sf flow version job report' with the same target org
  and API version to check the job status. Force deletion always runs as a server job and does not use the normal
  --async option. BLOCKED returns the blockers and queues nothing. NOT_FOUND means the version is no longer in the
  selected org. No request is automatically retried.

  The job removes the affected flow interviews, their scheduled resumes and the version's autosave status records, then
  deletes the version. Their saved data cannot be resumed or retried. Reconcile an interrupted or unconfirmed submission
  before another attempt.

EXAMPLES
  Assess a mixed selection without deleting anything:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 1 --versions 2 --versions 4-6 --dry-run

  Select versions and confirm interactively:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 1-3

  Queue normal deletion and check the job later:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 1,3-5 --async

  Preview an asynchronous selection without submitting a job:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 1,3-5 --async --dry-run

  Use equivalent bare name/value pairs:

    $ sf flow version delete target-org my-org flow MyFlow versions 1-3

  Approve the exact selection and return JSON:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 1-3 --no-prompt --json

  Preview force-deletion impact for one version from an interactive terminal:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 2 --force --dry-run

  Review force-deletion impact and type the Flow API name to queue the job:

    $ sf flow version delete --target-org my-org --flow MyFlow --versions 2 --force
```

_See code: [src/commands/flow/version/delete.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/version/delete.ts)_

## `sf flow version job report`

Report the status of an existing Flow version job.

```
USAGE
  $ sf flow version job report -o <value> --job-id <value> [--json] [--flags-dir <value>] [--api-version <value>]

FLAGS
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command
      --job-id=<value>       (required) Job ID returned by an async Flow version operation.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Report the status of an existing Flow version job.

  Use the job ID printed when a Flow version job is queued. Read /xds/operation/{jobId} using the authenticated org and
  API version. The API version is selected automatically from your Salesforce CLI configuration or the org's latest
  supported version. Use --api-version only when you need an override, and keep any override consistent with the command
  that submitted the job. This command reads job status only; it does not poll, submit, cancel or resume jobs, or delete
  versions.

  Display the job ID, status, target org and API version. Status is Scheduled, Running, Complete or Error. Run this
  command again later for a new snapshot. Closing the CLI does not cancel the server job.

  Complete means the job finished. It does not establish whether individual versions were deleted, blocked or failed.
  The command does not read or display the background-operation result.

  Exit 0 for a successful report showing Scheduled, Running or Complete. Exit 1 when the job reports Error, the status
  read fails, or the response status cannot be validated. Missing or invalid command arguments exit 2. A 404 can mean
  that the ID is missing, invalid or inaccessible; it is not evidence that a job completed or was cancelled.

  Use --json for automation. The report contains jobId, status, targetOrg and apiVersion. The standard JSON envelope
  status is the command exit code.

EXAMPLES
  Check a job using the ID returned by async prune:

    $ sf flow version job report --target-org my-org --job-id 08P000000000001

  Return the current job status as JSON:

    $ sf flow version job report --target-org my-org --job-id 08P000000000001 --json
```

_See code: [src/commands/flow/version/job/report.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/version/job/report.ts)_

## `sf flow version list`

List Flow versions and show whether each can be deleted.

```
USAGE
  $ sf flow version list -o <value> [--json] [--flags-dir <value>] [--api-version <value>] [-f <value> | ]
    [--older-than <value>] [--deletable]

FLAGS
  -f, --flow=<value>         Flow API name. Omit it to show a summary of every Flow in the org.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
      --api-version=<value>  Override the api version used for api requests made by this command
      --deletable            Show only versions that can be deleted. Requires --flow.
      --older-than=<value>   Show versions last modified more than this long ago, such as 90d. Requires --flow.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  List Flow versions and show whether each can be deleted.

  List flow versions.

  The API version is selected automatically from your Salesforce CLI configuration or the org's latest supported
  version. Use --api-version only when you need to override that selection.

  By default, show a summary of every Flow in the org, ordered by version count. Each summary row contains the Flow API
  name, version count, and deletable count. Use --flow to list versions of one Flow, with the latest version first.

  For each version, show Version, Status, Flow Version Name, Created, Last Modified, Created By, Age, Run in Mode, API
  Version, Capacity Category, Log Metrics to Data Cloud, Paused, Failed, Autosaved, Saved Interviews, Deletable and
  Reason. The one-Flow view groups all information for each version into a labeled text block. Dividers separate
  versions, with the latest version first. Deletion eligibility, blocking reasons, and nonzero saved interview totals
  are emphasized. Text labels remain readable without color. Values are not truncated. Age is Core's returned ageDays
  value, and the Flow header keeps its full version count and limit.

  Read each count directly from the list API. Saved Interviews is the server's savedInterviewCount, not a total
  calculated in the CLI. HAS_INTERVIEWS displays as INTERVIEWS (n), including INTERVIEWS (0) when a different persisted
  interview category blocks deletion. Other reason codes stay unchanged. Null count cells stay blank, including on ERROR
  rows. A missing value never becomes zero. referenceCount is not displayed or queried separately.

  --older-than and --deletable filter versions of one Flow and require --flow. Age uses Last Modified Date: --older-than
  90d includes only versions modified strictly more than 90 days ago. Versions with no last-modified date don't match an
  age filter. --deletable includes only versions the backend assessed as deletable.

  JSON uses the standard sf envelope. Org summaries omit the versions array. Single-Flow version details retain the API
  field names: versionNumber, status, versionName, createdDate, lastModifiedDate, createdByName, ageDays, runInMode,
  apiVersion, capacityCategory, areMetricsLoggedToDataCloud, pausedInterviewCount, failedInterviewCount,
  autosavedInterviewCount, savedInterviewCount, deletable, reasonCode and message. Outcome, blockingReasons and error
  distinguish a blocked version from an assessment error. The API's deletable value is preserved; ERROR never authorizes
  deletion. Missing optional fields and unavailable counts are null. JSON preserves false and zero values.

  This command only reads data and never deletes versions or interviews. A later delete performs its own validation. To
  preview a cleanup, run 'sf flow version prune --target-org <org> --flow <Flow API name> --dry-run'.

EXAMPLES
  Show a summary of every Flow in the org:

    $ sf flow version list --target-org prod

  List all versions of one Flow:

    $ sf flow version list --target-org prod --flow Account_Onboarding

  List deletable versions last modified more than 90 days ago and return JSON:

    $ sf flow version list --target-org prod --flow Account_Onboarding --older-than 90d --deletable --json
```

_See code: [src/commands/flow/version/list.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/version/list.ts)_

## `sf flow version prune`

Preview or execute retention cleanup for one Flow or all Flows in an org.

```
USAGE
  $ sf flow version prune -o <value> [--json] [--flags-dir <value>] [--api-version <value>] [-f <value> | ]
    [--keep-latest <value>] [--older-than <value>] [--dry-run] [--async] [-p]

FLAGS
  -f, --flow=<value>         Flow API name; required for synchronous prune.
  -o, --target-org=<value>   (required) Username or alias of the target org. Not required if the `target-org`
                             configuration variable is already set.
  -p, --no-prompt            Approve synchronous cleanup or an async server job without prompting; --yes and -y remain
                             compatibility aliases.
      --api-version=<value>  Override the api version used for api requests made by this command
      --async                Queue one server prune job after confirmation and return its job ID; uses Created Date and
                             server keep default 1 when omitted.
      --dry-run              Preview without deletion or job submission; overrides execution and approval flags.
      --keep-latest=<value>  [default: 5] Number of latest versions to keep (at least 1); default 5 synchronously,
                             server default 1 with --async when omitted.
      --older-than=<value>   [default: 90d] Age cutoff such as 90d (default 90d); Last Modified Date synchronously,
                             Created Date with --async.

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Preview or execute retention cleanup for one Flow or all Flows in an org.

  Delete old inactive versions of one Flow. The command keeps the Active version, the latest N by version number
  (default 5), and versions last modified within the --older-than period (default 90d). Versions exactly at the age
  cutoff are kept. Missing Last Modified Date never makes a version a cleanup candidate. This command never
  force-deletes.

  The API version is selected automatically from your Salesforce CLI configuration or the org's latest supported
  version. Use --api-version only when you need to override that selection.

  The command reads the complete unfiltered Core list before applying retention. Preview uses the list response without
  a separate deletion-assessment call. Only old, unprotected versions that the list marks deletable are candidates.
  Versions already blocked by the list, and versions whose eligibility could not be read, remain visible. After
  confirmation, Core checks deletion restrictions again during execution. Each version is handled independently. A
  blocked version remains in the org and does not prevent eligible versions from being deleted.

  By default, an interactive invocation shows the preview and asks for confirmation. Deleted versions cannot be
  restored. To skip the confirmation, use --no-prompt (or -p). With --json, or without interactive input and output
  terminals, the command shows only the preview unless --no-prompt is supplied. An explicit --dry-run always prevents
  deletion, even with approval flags. Confirmation defaults to no and allows 60 seconds.

  Execution preserves the exact approved version IDs. Before deletion, the CLI re-reads the complete Flow catalog and
  checks identity, protections and Last Modified Date again. It can remove versions from the approved selection, but
  cannot add or substitute a version. Core performs its final per-version checks during deletion. An unconfirmed
  deletion outcome stops further mutations. The CLI reads the list again after execution to report the actual remaining
  version count; if that read fails, acknowledged deletion results are preserved and the count is unavailable.

  Synchronous prune supports up to 500 cleanup candidates in one request. Larger selections are rejected before
  confirmation. Use --async or adjust the retention rule for a larger selection; the async server policy is described
  below.

  JSON uses the standard sf envelope with per-version results, summary, blockingReasons and the retention rule. A
  completed preview exits 0, even with blocked versions. Success exits 0, failure or cancellation exits 1, invalid usage
  exits 2, partial success exits 68, and confirmation timeout exits 69.

  With --async, show the existing CLI prune preview before requesting confirmation, then queue one server PRUNE job
  instead of running the synchronous per-Flow delete. The async preview preserves the existing interim rollback rule: it
  also keeps the Obsolete version with the newest statusChangeDate, including tied or undated rollback candidates
  conservatively. Omitted --keep-latest is omitted from the job request and uses the server default of 1; an explicit
  value is sent unchanged. The server uses Created Date for --older-than (default 90d). These server rules can select a
  different set from the observed CLI preview, which uses Last Modified Date, default keep 5 and interim rollback
  protection. The confirmation displays the server policy separately. Core owns final candidate selection and execution
  for the entire requested scope when the job runs.

  Async --dry-run, or JSON/nonterminal use without --no-prompt, stops at the existing CLI prune preview, with no queue
  prompt or job POST. This is not an assessment of the server job's exact future candidates. After Core acknowledges the
  submission, async execution prints the job ID and returns successfully without polling or listing remaining versions.
  A successful submission means the job was queued, not that deletion completed. The server job continues after the CLI
  exits. A failed or interrupted submission never automatically resubmits the job. With --json, async report contract 1
  returns outcome queued, the CLI preview, job identity, submission state and server policy in the standard JSON
  envelope. No per-version deletion acknowledgements are inferred; versions remains null.

  To check the saved job ID later without polling or submitting another job, use flow version job report --target-org
  <org> --job-id <id>. Add --json for automation. If you overrode the API version when submitting, use the same override
  when reporting.

EXAMPLES
  Preview one Flow using the default keep count and age:

    $ sf flow version prune --target-org my-org --flow MyFlow --dry-run

  Preview an explicit retention rule:

    $ sf flow version prune --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --dry-run

  Review and confirm interactively:

    $ sf flow version prune --target-org my-org --flow MyFlow

  Prune one Flow without prompting and return JSON:

    $ sf flow version prune --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --no-prompt --json

  Queue a server prune job after confirmation and return its job ID:

    $ sf flow version prune --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --async

  Preview org-wide retention cleanup without queuing a job:

    $ sf flow version prune --target-org my-org --all --async --dry-run
```

_See code: [src/commands/flow/version/prune.ts](https://github.com/salesforcecli/plugin-flow/blob/v2.0.2/src/commands/flow/version/prune.ts)_

<!-- commandsstop -->
