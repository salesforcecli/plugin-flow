# summary

Preview or execute retention cleanup for one Flow or all Flows in an org.

# description

Delete old inactive versions of one Flow. The command keeps the Active version, the latest N by version number (default 5), and versions last modified within the --older-than period (default 90d). Versions exactly at the age cutoff are kept. Missing Last Modified Date never makes a version a cleanup candidate. This command never force-deletes.

Preview and execution require access to flow version cleanup and API version 69.0 or later. The API version is selected automatically from your Salesforce CLI configuration or the org's latest supported version. Use --api-version only when you need to override that selection.

The command reads the complete unfiltered Core list before applying retention. Preview uses the list response without a separate deletion-assessment call. Only old, unprotected versions that the list marks deletable are candidates. Versions already blocked by the list, and versions whose eligibility could not be read, remain visible. After confirmation, Core checks deletion restrictions again during execution. Each version is handled independently. A blocked version remains in the org and does not prevent eligible versions from being deleted.

By default, an interactive invocation shows the preview and asks for confirmation. Deleted versions cannot be restored. To skip the confirmation, use --no-prompt (or -p). With --json, or without interactive input and output terminals, the command shows only the preview unless --no-prompt is supplied. An explicit --dry-run always prevents deletion, even with approval flags. Confirmation defaults to no and allows 60 seconds.

Execution preserves the exact approved version IDs. Before deletion, the CLI re-reads the complete Flow catalog and checks identity, protections and Last Modified Date again. It can remove versions from the approved selection, but cannot add or substitute a version. Core performs its final per-version checks during deletion. An unconfirmed deletion outcome stops further mutations. The CLI reads the list again after execution to report the actual remaining version count; if that read fails, acknowledged deletion results are preserved and the count is unavailable.

Synchronous prune supports up to 500 cleanup candidates in one request. Larger selections are rejected before confirmation. Use --async or adjust the retention rule for a larger selection; the async server policy is described below.

JSON uses the standard sf envelope with per-version results, summary, blockingReasons and the retention rule. A completed preview exits 0, even with blocked versions. Success exits 0, failure or cancellation exits 1, invalid usage exits 2, partial success exits 68, and confirmation timeout exits 69.

With --async, show the existing CLI prune preview before requesting confirmation, then queue one server PRUNE job instead of running the synchronous per-Flow delete. The async preview preserves the existing interim rollback rule: it also keeps the Obsolete version with the newest statusChangeDate, including tied or undated rollback candidates conservatively. Omitted --keep-latest is omitted from the job request and uses the server default of 1; an explicit value is sent unchanged. The server uses Created Date for --older-than (default 90d). These server rules can select a different set from the observed CLI preview, which uses Last Modified Date, default keep 5 and interim rollback protection. The confirmation displays the server policy separately. Core owns final candidate selection and execution for the entire requested scope when the job runs.

Async --dry-run, or JSON/nonterminal use without --no-prompt, stops at the existing CLI prune preview, with no queue prompt or job POST. This is not an assessment of the server job's exact future candidates. After Core acknowledges the submission, async execution prints the job ID and returns successfully without polling or listing remaining versions. A successful submission means the job was queued, not that deletion completed. The server job continues after the CLI exits. A failed or interrupted submission never automatically resubmits the job. With --json, async report contract 1 returns outcome queued, the CLI preview, job identity, submission state and server policy in the standard JSON envelope. No per-version deletion acknowledgements are inferred; versions remains null.

To check the saved job ID later without polling or submitting another job, use flow version job report --target-org <org> --job-id <id>. Add --json for automation. If you overrode the API version when submitting, use the same override when reporting.

# examples

- Preview one Flow using the default keep count and age:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --dry-run

- Preview an explicit retention rule:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --dry-run

- Review and confirm interactively:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow

- Prune one Flow without prompting and return JSON:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --no-prompt --json

- Queue a server prune job after confirmation and return its job ID:

  <%= config.bin %> <%= command.id %> --target-org my-org --flow MyFlow --keep-latest 5 --older-than 90d --async

- Preview org-wide retention cleanup without queuing a job:

  <%= config.bin %> <%= command.id %> --target-org my-org --all --async --dry-run

# flags.flow.summary

Flow API name; required for synchronous prune.

# flags.all.summary

Target every Flow in the org with --async.

# flags.keep-latest.summary

Number of latest versions to keep (at least 1); default 5 synchronously, server default 1 with --async when omitted.

# flags.older-than.summary

Age cutoff such as 90d (default 90d); Last Modified Date synchronously, Created Date with --async.

# flags.dry-run.summary

Preview without deletion or job submission; overrides execution and approval flags.

# flags.execute.summary

Compatibility flag; interactive synchronous prune already asks for confirmation.

# flags.async.summary

Queue one server prune job after confirmation and return its job ID; uses Created Date and server keep default 1 when omitted.

# flags.no-prompt.summary

Approve synchronous cleanup or an async server job without prompting; --yes and -y remain compatibility aliases.

# error.scopeRequired

Choose exactly one scope: --flow <API name> or --all.

# error.scopeRequired.actions

Specify --flow with a Flow API name, or use --all to evaluate every Flow.

# error.syncScopeRequired

Specify --flow <API name> for synchronous prune.

# error.syncScopeRequired.actions

Use --flow with the Flow API name.

# error.invalidRetentionPolicy

%s

# error.invalidRetentionPolicy.actions

Use --keep-latest with an integer of at least 1 and --older-than with a duration such as 90d.

# error.cleanupApiVersion

Flow version cleanup requires API version 69.0 or later. Use --api-version 69.0 or a later supported version.

# error.cleanupUnavailable

Flow version cleanup is unavailable for this user in the target org. Check that cleanup is enabled and that you have permission to delete flows.

# error.cleanupCheckFailed

Couldn't verify access to flow version cleanup. Check your connection and permissions, then try again.

# error.tooManyCandidates

This prune selection contains %s candidates; synchronous prune supports at most %s. No deletion was requested.

# error.tooManyCandidates.actions

Use --async or adjust --keep-latest and --older-than to reduce the selection. The async job uses its own server retention policy.

# confirmPrune

Delete these %s cleanup candidates from %s? Deletion cannot be undone. You have 60 seconds to respond; without a response, no deletion requests are sent. Retention is checked again before each Core delete request.

# cancelled

Cleanup cancelled. No deletion requests were sent.

# timedOut

Cleanup confirmation timed out. No deletion requests were sent. Preview again before retrying.

# asyncPolicy

Server policy: %s | Keep latest: %s | Created Date age: %sd. Core selects and deletes versions when the job runs.

# confirmAsyncPrune

Queue this prune job in %s? The server can delete versions after this CLI closes. You have 60 seconds to respond; without approval, no job is submitted.

# asyncQueued

Prune job queued. Job ID: %s | Status: Scheduled. The job continues server-side if this CLI closes.

# asyncReportCommand

Check status: %s flow version job report --target-org %s --job-id %s

# asyncPreviewNotice

The preview above uses the existing CLI retention rules. The queued job uses the server policy below and re-evaluates when it runs, so its final candidates can differ.
