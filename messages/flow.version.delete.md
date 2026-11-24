# summary

Delete selected Flow versions normally, or force-delete one version with interactive confirmation.

# description

Select versions of one Flow by API name. Use --namespace separately for a namespaced Flow. Asynchronous normal deletion requires API 69.0 or later. Synchronous and force deletion use their respective API requirements.

Repeat --versions to select multiple numbers or inclusive ranges, for example --versions 1 --versions 3-5. Comma-separated values remain supported, including when mixed with repeated flags. The selection is limited to 200 distinct versions. Each requested version receives a result; missing or blocked versions do not remove eligible siblings from the request.

Normal deletion previews the exact selection using the Flow version list and asks for confirmation when input and output are terminals. The prompt defaults to no and allows 60 seconds. Use -p or --no-prompt to explicitly authorize deletion without a prompt. The compatibility flags --yes and -y still work. With --json, or without an interactive terminal, the command previews unless --no-prompt is specified. --dry-run always previews, including when an approval flag is also supplied.

Without --async, approval sends one synchronous bulk-delete request containing every resolved version ID. Core checks each version and returns its individual deletion result in that response. The CLI displays the per-version results and returns. It does not create or poll a background job.

With --async, approval submits one BULK_DELETE job containing a JSON array of the resolved version IDs and returns its job ID immediately. The job continues server-side after the CLI closes. Use 'sf flow version job report' with that ID, the same target org and API version to read its status. Complete means the job finished; it does not establish each version outcome. --dry-run never submits a job. JSON and noninteractive execution still require --no-prompt; otherwise they preview only. --async cannot be combined with --force.

A normal preview reads each selected version's deletable flag, reason code, message and saved-interview count from the list. Preview does not send a deletion or job request. HAS_INTERVIEWS is displayed as INTERVIEWS (n) using the list's savedInterviewCount, including zero; the CLI does not calculate this total. Both execution modes send every resolved selected ID, including versions blocked in the list. Core rechecks the versions during execution. Missing version numbers remain visible and are never substituted. An execution request with no existing selected versions stops after preview with exit code 1, without confirmation or a deletion request. Requests are not automatically retried.

Last-version protection and other deletion rules are enforced by Core. Preview displays the list's current result; it does not simulate a different deletion policy.

Value options also accept the compatible bare name/value form: target-org my-org flow MyFlow versions 1,2,4-6. Bare and dashed options can be mixed, including repeated versions. Supported bare names are target-org, flow, versions, namespace and api-version. Boolean options still require dashes. Singleton value options cannot be repeated.

Synchronous execution returns the customer-facing results, summary and blockingReasons from the bulk-delete response. Prepared SDK plans are not included. Each version reports its own outcome and reason; one blocked version does not prevent eligible versions from being deleted. Asynchronous submissions report the queued job ID and status, not per-version deletion outcomes. An unresolved version is not sent; a partial asynchronous submission exits 68, and an entirely unresolved selection queues nothing.

A completed preview exits 0 even when selected versions are blocked. Synchronous execution exits 0 when all requested actions succeed, 68 for confirmed partial success, and 1 for wholly blocked, failed or unconfirmed outcomes. Cancellation exits 1, invalid usage exits 2, and a confirmation deadline expires with exit 69. Reconcile unconfirmed outcomes before another attempt.

Force deletion

--force accepts exactly one positive version number. Commas, ranges and repeated --versions flags are rejected before any API call. Force deletion requires interactive input and output, including --dry-run, and cannot be used with --json. It shows the impact from Core before execution. Saved-interview and scheduled-work reasons describe the impact that force deletion can remove; Active, packaging, access, reference, incomplete evaluation and unsupported-status restrictions still block execution. Running or unsupported interview statuses also block execution.

Force deletion also preserves the last remaining version of a Flow.

Force execution always requires typing the exact Flow API name. --no-prompt, --yes and -y cannot bypass the prompt. The prompt has a two-minute deadline. A mismatch or cancellation exits 1; expiration exits 69. Both cases send no force-delete execution request. --dry-run only displays the impact.

Force deletion abandons affected saved interviews and deletes the selected version. The saved data cannot be resumed or retried. Delete requires the ForceDeleteFlowVersions user permission; the CLI does not grant it. Acknowledged IN_PROGRESS responses continue the same exact version. Blocked, failed, unknown or HTTP-error responses stop further calls. Reconcile an interrupted or unconfirmed deletion before another attempt.

# examples

- Assess a mixed selection without deleting anything:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --versions 1 --versions 2 --versions 4-6 --dry-run

- Select versions and confirm interactively:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --versions 1-3

- Queue normal deletion and check the job later:

  <%= config.bin %> <%= command.id %> --target-org my-org --api-version 69.0 --flow MyFlow --versions 1,3-5 --async

- Preview an asynchronous selection without submitting a job:

  <%= config.bin %> <%= command.id %> --target-org my-org --api-version 69.0 --flow MyFlow --versions 1,3-5 --async --dry-run

- Use equivalent bare name/value pairs:

  <%= config.bin %> <%= command.id %> target-org my-org flow MyFlow versions 1-3

- Approve the exact selection and return JSON:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --versions 1-3 --no-prompt --json

- Preview force-deletion impact for one version from an interactive terminal:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --versions 2 --force --dry-run

- Review force-deletion impact and type the Flow API name to confirm:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --versions 2 --force

# flags.flow.summary

API DeveloperName of the Flow, without its namespace prefix.

# flags.versions.summary

Version number or inclusive range; repeat the flag for multiple values. Comma-separated values are also supported. With --force, specify exactly one number.

# flags.namespace.summary

Namespace of the Flow; omit for an unmanaged Flow.

# flags.dry-run.summary

Preview normal deletion from the list, or force-deletion impact, without queuing or deleting anything.

# flags.no-prompt.summary

Authorize normal deletion without prompting; ignored by --force, which requires typed confirmation.

# flags.force.summary

Force-delete one version using an interactive impact preview and typed Flow API name confirmation.

# confirmDelete

Attempt deletion of all %s selected versions of %s in %s (%s currently eligible)? This can't be undone. You have 60 seconds to respond; without approval, nothing is deleted. Core checks all selected versions again, so eligibility can change after this preview.

# cancelled

Deletion cancelled. No deletion requests were sent.

# dryRunNotice

Dry run only. No deletion requests were sent. Assessment reflects current state; Core checks each exact target again during execution.

# noResolvedVersions

Preview failed: none of the requested version numbers exist in the selected Flow. No deletion requests were sent.

# error.forceSingleVersion

Force deletion accepts exactly one positive version number, for example --versions 2. Commas, ranges and repeated --versions flags are not allowed.

# error.forceSingleVersion.actions

Run the command with one --versions flag containing a single version number.

# error.forceInteractiveRequired

Force deletion requires interactive input and output terminals, including dry run. Approval flags cannot bypass this requirement.

# error.forceInteractiveRequired.actions

Run the command in an interactive terminal without redirected input or output.

# error.forceJsonUnsupported

Force deletion cannot be used with --json, including dry run.

# error.forceJsonUnsupported.actions

Remove --json and run the command in an interactive terminal.

# forceIrreversible

Force deletion abandons the affected saved interviews and deletes this Flow version. Abandonment deletes their saved data; those interviews cannot be resumed or retried. This action cannot be undone.

# forceNoMutation

No force-delete execution request has been sent.

# forceUnknown

The force-delete outcome is unconfirmed. Reconcile this exact Flow version and its interviews before another attempt. No automatic retry was sent.

# forceYesIgnored

--no-prompt and its compatibility aliases are ignored for force deletion. You must type the exact Flow API name below.

# forceInvalidPreview

The force preview does not identify the exact Flow name and version required for deletion. Nothing was executed.

# forceConfirmFlow

Type the exact Flow API name (%s)

# forceCancelled

Canceled. The confirmation did not match or was canceled, so nothing was deleted. Run the command again and type the Flow API name exactly.

# confirmationTimedOut

Deletion confirmation timed out. No deletion requests were sent.

# forceConfirmationTimedOut

Force deletion confirmation timed out. No force-delete execution request was sent.

# flags.async.summary

Queue normal deletion as a server job and return its job ID. Cannot be combined with --force.

# confirmAsyncDelete

Queue normal deletion of %s resolved versions of %s in %s? Core checks every version again when the job runs. The job can delete versions after this CLI closes. You have 60 seconds to respond; without approval, no job is submitted.

# asyncQueued

Deletion job queued. Job ID: %s. The job continues server-side after this CLI closes.

# asyncReportCommand

Check job status with: %s flow version job report --target-org %s --api-version %s --job-id %s

# asyncPreviewNotice

Asynchronous preview only. No job was submitted.

# asyncCancelled

Deletion job cancelled. No job was submitted.

# asyncTimedOut

Deletion job confirmation timed out. No job was submitted.

# asyncUnconfirmed

Job submission is unconfirmed. Check the server before submitting again.

# error.asyncNoResolvedVersions

None of the requested version numbers could be resolved. No job was submitted.

# error.jobsApiVersion

Asynchronous Flow version deletion requires API 69.0 or later; the selected API version is %s.

# asyncRejected

No job was queued.
