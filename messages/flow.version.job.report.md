# summary

Report the status of an existing Flow version job.

# description

Use the job ID printed when a Flow version job is queued. Read /xds/operation/{jobId} using the authenticated org and API version. The API version is selected automatically from your Salesforce CLI configuration or the org's latest supported version. Use --api-version only when you need an override, and keep any override consistent with the command that submitted the job. This command reads job status only; it does not poll, submit, cancel or resume jobs, or delete versions.

Display the job ID, status, target org and API version. Status is Scheduled, Running, Complete or Error. Run this command again later for a new snapshot. Closing the CLI does not cancel the server job.

Complete means the job finished. It does not establish whether individual versions were deleted, blocked or failed. The command does not read or display the background-operation result.

Exit 0 for a successful report showing Scheduled, Running or Complete. Exit 1 when the job reports Error, the status read fails, or the response status cannot be validated. Missing or invalid command arguments exit 2. A 404 can mean that the ID is missing, invalid or inaccessible; it is not evidence that a job completed or was cancelled.

Use --json for automation. The report contains jobId, status, targetOrg and apiVersion. The standard JSON envelope status is the command exit code.

# examples

- Check a job using the ID returned by async prune:

  <%= config.bin %> <%= command.id %> --target-org my-org --job-id 08P000000000001

- Return the current job status as JSON:

  <%= config.bin %> <%= command.id %> --target-org my-org --job-id 08P000000000001 --json

# flags.job-id.summary

Job ID returned by an async Flow version operation.

# title

=== Flow version job report

# target

Target org: %s | API: %s

# job

Job ID: %s

# status

Status: %s

# unrecognizedResultLine

Unrecognized job result line: %s

# noVersionLines

The job stored no per-version lines.
