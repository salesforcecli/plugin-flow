# Flow version command integration tests

Build the library and plugin using the documented local development setup. Authorize a dedicated test org through the standard Salesforce CLI login workflow and ensure the required API 69.0 Flow version endpoints are installed. The suite uses the existing org session; it does not create an org, deploy fixtures, grant permissions or delete versions.

Prepare an isolated Flow fixture with known versions, then explicitly configure it:

```sh
FLOW_VERSION_NUT_TARGET_ORG=my-test-org \
FLOW_VERSION_NUT_FLOW=My_Fixture_Flow \
FLOW_VERSION_NUT_VERSIONS=1,2 \
FLOW_VERSION_NUT_API_VERSION=69.0 \
corepack yarn test:nuts:flow-versions
```

The org must already be authenticated. The Flow name is its qualified API identifier; every selected version must exist. Versions are comma-separated positive numbers for this fixture configuration. The production command independently supports repeated flags and inclusive ranges. The live-test fixture's API version defaults to 69.0 when its environment setting is omitted; production commands use the standard Salesforce CLI configuration or org discovery when --api-version is omitted. Alias/username, Flow, API and version values are bounded and validated before invoking the testkit shell command. Option-like values and shell metacharacters are rejected.

With no fixture variables, Mocha reports the live tests as pending. A partial or invalid configuration fails before launching a child command. A skipped suite is not evidence of a successful integration. The dedicated script excludes the unrelated legacy scratch-org test suite.

The tests launch real CLI child processes through `@salesforce/cli-plugins-testkit` using the local compiled plugin from a temporary working directory. An explicit absolute `TESTKIT_EXECUTABLE_PATH` can select another approved CLI installation when required; ensure it contains the intended plugin build.

The suite checks one-Flow and default org-summary listing, repeated version selection, explicit normal preview, implicit JSON/nonterminal previews, retention preview and the legacy JSON `--execute` compatibility path, async-prune retention previews with no job submission, and force JSON/nonterminal rejection. It validates the approved customer JSON envelopes and schemas, exact selected version numbers, and zero acknowledged deletions in previews. A separate authenticated SDK observer re-reads every fixture definition/version ID after each case and requires them to remain unchanged; customer JSON does not expose those internal IDs.

No approval flag appears in the live suite. Force cases use `--dry-run` and verify invalid usage before force processing. Actual deletion, interview abandonment, permission enforcement, audit, concurrent mutations and rollback require separately approved disposable fixtures and mutation integration tests; this read-only suite does not certify them.

The job-report NUT is separately opt-in through `FLOW_VERSION_JOB_NUT_ID`, together with `FLOW_VERSION_JOB_NUT_TARGET_ORG` and optional `FLOW_VERSION_JOB_NUT_API_VERSION` (default 67.0). Supply an existing accessible job ID. These independent variables do not activate the Flow fixture suite. This case launches one read-only `flow version job report --json` command against `/xds/operation/{jobId}`. It validates only `jobId`, `status`, `targetOrg` and `apiVersion`; the background-operation result is ignored. Complete means that the job finished, not that each version was deleted. The test creates no job and requires no Flow/version fixtures. Without a job ID the case is pending. A failed or inaccessible lookup is a test failure.

For local unit, type and lint checks:

```sh
corepack yarn test
corepack yarn prettier --check 'src/**/*.ts' 'test/**/*.ts' 'schemas/**/*.json' command-snapshot.json
```

Command schemas under `schemas/` are generated from TypeScript for reproducible CLI tooling. The strict C1 semantic contract is preserved in `test/contracts/flow-version-list.json`; positive command reports validate both and negative semantic cases remain covered. Wireit tracks contract JSON so fixture-only changes rerun the unit checks.

## Asynchronous normal deletion

`flow version delete --async` uses the normal exact-version preview and confirmation rules, then submits one `BULK_DELETE` job and returns its ID. Run `flow version job report` separately for job status. It does not return per-version deletion outcomes. An explicit dry run and JSON or nonterminal invocation without `--no-prompt` never submit a job.

Synchronous and async delete/prune JSON use the same top-level `results` and `summary`; prune also keeps `rule: { keepLatest, olderThan }`. Async job identity and submission state are additional fields, not a wrapper around the preview. Until execution results are available, those rows remain preview observations and do not acquire successful deletion outcomes. Async prune exposes its actual queued policy separately as `serverPolicy`, including the Created Date age basis and an omitted keep-latest value; it does not relabel that policy as the Last Modified Date preview. Org-wide rows include the Flow API name in `flow` so repeated version numbers stay unambiguous. Unit tests cover these contracts, and the live read-only suite validates them without submitting a job.

The command and service tests use mocks to cover one submission, no polling or synchronous fallback, blocked targets, unresolved version numbers, confirmation cancellation and expiry, and ambiguous HTTP acknowledgements. SDK tests verify the request body, org binding, native HTTP acknowledgement and replay protection without contacting an org.

Normal deletion without `--async` sends one synchronous bulk-delete request after approval and displays its per-version response. Offline command transport tests must reject any jobs POST or operation-status GET on this path. With `--async`, tests require one jobs POST and no synchronous bulk-delete request or polling.

The synchronous request body is exactly `{ "versionIds": ["301..."] }` at the top level. It has no `contractVersion`, `targets`, or `expectedDefinitionId`; the backend accepts at most 500 IDs, while the CLI selection limit remains 200 versions. Its response is `{ "results": [{ "versionId": "301...", "status": "DELETED", "reason": null, "message": null }] }`. Each wire status is `DELETED`, `BLOCKED`, or `FAILED`, and the SDK normalizes these into the existing command report. Transport fixtures cover mixed per-version statuses, whole-request HTTP 400/403 rejections, successful HTTP 200/201 responses, and uncertain malformed or pending acknowledgements. None of these offline tests calls an org.
