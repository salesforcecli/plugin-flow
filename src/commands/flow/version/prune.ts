/*
 * Copyright 2026, Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { stripVTControlCharacters } from 'node:util';
import { Messages, SfError, type Connection } from '@salesforce/core';
import {
  ConnectFlowVersionListClient,
  ConnectFlowVersionDeleteClient,
  ConnectFlowVersionPruneJobClient,
  FLOW_VERSION_DELETE_MAX_TARGETS,
  FlowVersionError,
  type FlowVersionDeleteResult,
} from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { recordFlowCommand } from '../../../flowTelemetry.js';
import { getFlowVersionConnection } from '../../../flowVersionConnection.js';
import { ConfirmationPrompt } from '../../../ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../ux/confirmationTimeout.js';
import {
  mutationExitCode,
  projectPruneReport,
  type VersionActionResult,
} from '../../../reporters/flowVersionMutationReport.js';
import {
  FlowVersionRetentionService,
  retentionPolicy,
  retentionInterimNotice,
  type RetentionPlan,
  type RetentionExecution,
  type RetentionPolicy,
  type RetentionVersion,
} from '../../../services/flowVersionRetention.js';
import {
  FlowVersionAsyncPruneService,
  type FlowVersionAsyncPruneReport,
} from '../../../services/flowVersionAsyncPrune.js';
import { publicBlockingReason } from '../../../reporters/flowVersionReasons.js';
import {
  projectAsyncPruneCommandResult,
  projectPruneCommandResult,
  type FlowVersionAsyncPruneCommandResult,
  type FlowVersionCommandResult,
} from '../../../reporters/flowVersionPublicReport.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.version.prune');

export type FlowVersionPruneCommandReport = {
  contractVersion: '1';
  mode: 'RETENTION';
  targetOrg: string;
  apiVersion: string;
  dryRun: boolean;
  confirmed: boolean;
  outcome: RetentionExecution['outcome'] | 'PREVIEWED' | 'CANCELLED' | 'TIMED_OUT';
  plan: RetentionPlan;
  deletion: RetentionExecution | null;
};

export type FlowVersionPruneCommandResult = FlowVersionCommandResult | FlowVersionAsyncPruneCommandResult;

const text = (value: unknown): string => stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
const previewRequested = (explicitDryRun: boolean, approved: boolean, canPrompt: boolean): boolean =>
  explicitDryRun || (!approved && !canPrompt);
const sdkError = (error: unknown): never => {
  if (error instanceof FlowVersionError) throw new SfError(error.message, error.code);
  throw error;
};

const versionLines = (row: RetentionVersion): string[] => {
  const lines = [
    `  v${row.versionNumber} | ${text(row.status ?? 'Status unavailable')} | Last modified age: ${
      row.retentionAgeDays === null ? 'Unavailable' : `${row.retentionAgeDays}d`
    } | ${row.disposition}`,
    `    ${row.reasons.map((item) => `${text(item.code)}: ${text(item.message)}`).join(' ')}`,
  ];
  if (row.status === 'Obsolete')
    lines.push(`    Status changed: ${text(row.statusChangeDate ?? 'No stored timestamp')}`);
  if (row.outcome !== 'PASS')
    lines.push(`    List: ${row.outcome} | ${text(row.message ?? row.reasonCode ?? 'Assessment error')}`);
  if (row.assessment)
    lines.push(
      `    Delete preview: ${row.assessment.outcome}${
        row.assessment.reasonCode === null ? '' : ` | ${text(row.assessment.message ?? row.assessment.reasonCode)}`
      }`
    );
  return lines;
};
const resultLines = (result: FlowVersionDeleteResult): string[] => {
  const core = result.coreResult;
  const lines = [`  ${text(result.flowName)} v${result.versionNumber} | ${core?.outcome ?? result.state}`];
  if (core) {
    const detail = [core.reasonCode, core.message]
      .filter((value) => value !== null)
      .map(text)
      .join(': ');
    if (detail) lines.push(`    ${detail}`);
  } else if (result.error) {
    lines.push(`    ${text(result.error.code)}: ${text(result.error.message)}`);
  }
  return lines;
};

export const formatVersionPruneReport = (
  report: FlowVersionPruneCommandReport,
  displayOutcome: string = report.outcome
): string => {
  const lines = [
    '=== Flow version retention cleanup',
    `Target org: ${text(report.targetOrg)} | API: ${text(report.apiVersion)}`,
    `Policy: keep Active, latest ${report.plan.policy.keepLatest}, and interim rollback candidates; Last Modified Date older than ${report.plan.policy.olderThanDays}d`,
    `Mode: ${report.dryRun ? 'Preview' : 'Execute'}`,
  ];
  for (const flow of report.plan.flows) {
    lines.push('', `=== ${text(flow.apiName)}`, `Definition: ${text(flow.definitionId)}`);
    for (const row of flow.versions) lines.push(...versionLines(row));
  }
  if (report.plan.flows.length === 0) lines.push('', 'No Flow versions were returned.');
  if (report.deletion) {
    lines.push('', '=== Deletion results');
    for (const result of report.deletion.results) lines.push(...resultLines(result));
  }
  const candidates = report.plan.flows
    .flatMap((flow) => flow.versions)
    .filter((row) => row.disposition === 'CANDIDATE').length;
  lines.push('', `Cleanup candidates: ${candidates}`, `Outcome: ${displayOutcome}`, retentionInterimNotice);
  if (report.dryRun || !report.confirmed) lines.push('No deletion requests were sent.');
  else for (const warning of report.deletion?.warnings ?? []) lines.push(`Warning: ${text(warning)}`);
  return `\n${lines.join('\n')}\n`;
};

const versionRanges = (numbers: number[]): string => {
  const sorted = [...new Set(numbers)].sort((left, right) => left - right);
  const ranges: string[] = [];
  let start: number | undefined;
  let end: number | undefined;
  for (const number of sorted) {
    if (start === undefined) start = end = number;
    else if (number === end! + 1) end = number;
    else {
      ranges.push(start === end ? String(start) : `${start}-${end!}`);
      start = end = number;
    }
  }
  if (start !== undefined) ranges.push(start === end ? String(start) : `${start}-${end!}`);
  return ranges.join(', ');
};

const displayReason = (code: string | null, message: string | null): string => {
  const blocker = publicBlockingReason(code, message);
  if (!blocker) return text(message ?? 'Assessment unavailable');
  return `${text(blocker.code)}${blocker.count == null ? '' : ` (${blocker.count})`}`;
};

const pruneFlowName = (report: FlowVersionPruneCommandReport): string =>
  report.plan.flows[0]?.apiName ?? report.plan.scope.flowName ?? 'Flow';

const executionDetail = (row: VersionActionResult): string => {
  const blocker = row.blockingReasons[0];
  return row.outcome === 'blocked'
    ? displayReason(blocker?.code ?? row.reasonCode, blocker?.message ?? row.message)
    : row.error?.message ?? displayReason(row.reasonCode, row.message);
};

const formatPruneExecution = (report: FlowVersionPruneCommandReport, flowName: string): string[] => {
  const projected = projectPruneReport(report);
  const summary = projected.summary;
  const lines = [
    `Pruned ${text(flowName)} in ${text(report.targetOrg)}: ${summary.succeeded} deleted, ${summary.blocked} blocked, ${
      summary.failed + summary.notAttempted
    } failed${summary.unknown ? `, ${summary.unknown} unconfirmed` : ''}.`,
  ];
  const afterCount = report.deletion?.counts?.find((item) => item.flowName === flowName)?.versionCountAfter;
  if (afterCount != null) {
    const limit = report.plan.versionLimit;
    lines.push(`The flow is now at ${afterCount}${limit === undefined ? '' : ` of ${limit}`} versions.`);
  }
  for (const row of projected.results.filter(
    (item) => item.outcome === 'blocked' || item.outcome === 'failed' || item.outcome === 'unknown'
  )) {
    const detail = executionDetail(row);
    lines.push(
      `Version ${row.versionNumber}: ${
        row.outcome === 'unknown' ? 'Unconfirmed' : row.outcome === 'blocked' ? 'Blocked' : 'Failed'
      } — ${text(detail)}`
    );
    if (
      row.outcome === 'blocked' &&
      ['HAS_INTERVIEWS', 'INTERVIEWS'].includes(row.reasonCode ?? row.blockingReasons[0]?.code ?? '')
    )
      lines.push(
        `To review force deletion, run sf flow version delete with --versions ${row.versionNumber} and --force, using the same Flow and target org.`
      );
  }
  return lines;
};

const formatPrunePreview = (report: FlowVersionPruneCommandReport, flowName: string): string[] => {
  const policy = report.plan.policy;
  const lines = [
    `Prune ${text(flowName)} in ${text(report.targetOrg)}`,
    `Keep the Active version and the latest ${policy.keepLatest}. Delete inactive versions last modified more than ${policy.olderThanDays} days ago.`,
    '',
    `${'Action'.padEnd(9)}${'Versions'.padEnd(25)}Reason`,
    `${'─'.repeat(7)}  ${'─'.repeat(23)}  ${'─'.repeat(45)}`,
  ];
  const versions = report.plan.flows.flatMap((flow) => flow.versions);
  const candidates = versions.filter((row) => row.disposition === 'CANDIDATE');
  const kept = versions.filter((row) => row.disposition === 'KEPT');
  if (candidates.length)
    lines.push(
      `${'Delete'.padEnd(9)}${versionRanges(candidates.map((row) => row.versionNumber)).padEnd(
        25
      )}Inactive, older than ${policy.olderThanDays} days, and deletable`
    );
  if (kept.length)
    lines.push(
      `${'Keep'.padEnd(9)}${versionRanges(kept.map((row) => row.versionNumber)).padEnd(23)}  Active, latest ${
        policy.keepLatest
      }, or modified within ${policy.olderThanDays} days`
    );
  const restrictions = new Map<string, { action: string; versions: number[] }>();
  for (const row of versions.filter(
    (version) => version.disposition === 'BLOCKED' || version.disposition === 'ERROR'
  )) {
    const reason = row.reasons.map((item) => displayReason(item.code, item.message)).join('; ');
    const action = row.disposition === 'BLOCKED' ? 'Blocked' : 'Error';
    const key = `${action}:${reason}`;
    const group = restrictions.get(key) ?? { action, versions: [] };
    group.versions.push(row.versionNumber);
    restrictions.set(key, group);
  }
  for (const [key, group] of restrictions) {
    lines.push(
      `${group.action.padEnd(9)}${versionRanges(group.versions).padEnd(23)}  ${key.slice(group.action.length + 1)}`
    );
  }
  if (versions.length === 0) lines.push('No Flow versions were returned.');
  if (report.dryRun) lines.push('', 'Dry run. Nothing was deleted.');
  return lines;
};

/** Customer presentation for the approved synchronous retention command. */
export const formatSynchronousVersionPruneReport = (
  report: FlowVersionPruneCommandReport,
  _displayOutcome: string = report.outcome
): string => {
  void _displayOutcome;
  const flowName = pruneFlowName(report);
  const lines = report.deletion ? formatPruneExecution(report, flowName) : formatPrunePreview(report, flowName);
  return `\n${lines.join('\n')}\n`;
};

const assertPruneScope = (flow: string | undefined, all: boolean, async: boolean): void => {
  if (flow || (async && all)) return;
  throw messages.createError(async ? 'error.scopeRequired' : 'error.syncScopeRequired', [], [], 2);
};

// The version list is available independently of cleanup. Standard SOQL evaluates runtime
// action visibility for the current user and org. Any visible Flow supplies the required record context.
const cleanupAvailable = async (connection: Connection): Promise<boolean> => {
  const flows = await connection.query<{ Id: string }>('SELECT Id FROM FlowRecord LIMIT 1');
  const id = flows.records[0]?.Id;
  if (
    flows.done !== true ||
    flows.totalSize !== 1 ||
    flows.records.length !== 1 ||
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(id)
  )
    return false;
  const actions = await connection.query<{ ApiName: string; Type: string }>(
    `SELECT ApiName, Type FROM PlatformAction WHERE SourceEntity = '${id}' ` +
      "AND ActionListContext = 'RelatedList' AND RelatedSourceEntity = 'FlowRecordVersions' AND RetrievalMode = 'All'"
  );
  return (
    actions.done === true &&
    actions.totalSize === actions.records.length &&
    actions.records.some(
      (action) => action.Type === 'StandardButton' && action.ApiName === 'SelectFlowVersionCleanupCandidates'
    )
  );
};

const assertCleanupAvailable = async (connection: Connection): Promise<void> => {
  const apiVersion = Number(connection.getApiVersion());
  if (!Number.isFinite(apiVersion) || apiVersion < 69) throw messages.createError('error.cleanupApiVersion', [], [], 2);
  const available = await cleanupAvailable(connection).catch(() => {
    throw messages.createError('error.cleanupCheckFailed');
  });
  if (!available) throw messages.createError('error.cleanupUnavailable');
};

export default class FlowVersionPrune extends SfCommand<FlowVersionPruneCommandResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ char: 'f', exclusive: ['all'], summary: messages.getMessage('flags.flow.summary') }),
    all: Flags.boolean({
      hidden: true,
      default: false,
      exclusive: ['flow'],
      summary: messages.getMessage('flags.all.summary'),
    }),
    'keep-latest': Flags.integer({ default: 5, summary: messages.getMessage('flags.keep-latest.summary') }),
    'older-than': Flags.string({ default: '90d', summary: messages.getMessage('flags.older-than.summary') }),
    'dry-run': Flags.boolean({ default: false, summary: messages.getMessage('flags.dry-run.summary') }),
    async: Flags.boolean({ default: false, summary: messages.getMessage('flags.async.summary') }),
    execute: Flags.boolean({ hidden: true, default: false, summary: messages.getMessage('flags.execute.summary') }),
    'no-prompt': Flags.boolean({
      char: 'p',
      aliases: ['yes'],
      charAliases: ['y'],
      deprecateAliases: true,
      default: false,
      summary: messages.getMessage('flags.no-prompt.summary'),
    }),
  };

  public async run(): Promise<FlowVersionPruneCommandResult> {
    const { flags, metadata } = await this.parse(FlowVersionPrune);
    recordFlowCommand(this, flags['target-org']);
    assertPruneScope(flags.flow, flags.all, flags.async);
    const policy = ((): RetentionPolicy => {
      try {
        return retentionPolicy(flags['keep-latest'], flags['older-than']);
      } catch (error) {
        if (error instanceof FlowVersionError && error.code === 'INVALID_RETENTION_POLICY') {
          throw messages.createError('error.invalidRetentionPolicy', [error.message], [], 2);
        }
        return sdkError(error);
      }
    })();
    const json = this.jsonEnabled();
    const approved = flags['no-prompt'];
    const canPrompt = !json && process.stdin.isTTY === true && process.stdout.isTTY === true;
    const dryRun = previewRequested(flags['dry-run'], approved, canPrompt);
    const org = flags['target-org'];
    const connection = await getFlowVersionConnection(org, flags['api-version'], 69);
    await assertCleanupAvailable(connection);
    if (flags.async)
      return this.runAsyncPrune({
        connection,
        targetOrg: org.getUsername() ?? 'authenticated org',
        flow: flags.flow ?? null,
        keepLatest: metadata.flags['keep-latest']?.setFromDefault ? null : policy.keepLatest,
        olderThanDays: policy.olderThanDays,
        previewPolicy: policy,
        dryRun: flags['dry-run'] || (!approved && !canPrompt),
        approved,
        json,
      });
    const service = new FlowVersionRetentionService(
      new ConnectFlowVersionListClient(connection),
      new ConnectFlowVersionDeleteClient(connection)
    );
    const plan = await service.plan({ flowName: flags.flow! }, policy).catch(sdkError);
    const count = plan.flows.flatMap((flow) => flow.versions).filter((row) => row.disposition === 'CANDIDATE').length;
    if (count > FLOW_VERSION_DELETE_MAX_TARGETS)
      throw messages.createError('error.tooManyCandidates', [count, FLOW_VERSION_DELETE_MAX_TARGETS], [], 2);
    const report: FlowVersionPruneCommandReport = {
      contractVersion: '1',
      mode: 'RETENTION',
      targetOrg: org.getUsername() ?? 'authenticated org',
      apiVersion: connection.getApiVersion(),
      dryRun,
      confirmed: false,
      outcome: 'PREVIEWED',
      plan,
      deletion: null,
    };
    const finish = (display = true): FlowVersionCommandResult => {
      const legacy = projectPruneReport(report);
      process.exitCode = mutationExitCode(legacy);
      for (const warning of report.deletion?.warnings ?? []) this.warn(text(warning));
      if (display && !json) this.log(formatSynchronousVersionPruneReport(report, legacy.outcome.toUpperCase()));
      return projectPruneCommandResult(report);
    };
    if (report.dryRun) return finish();

    if (!approved && count > 0) {
      this.log(formatSynchronousVersionPruneReport(report));
      let confirmed: boolean;
      try {
        confirmed = await new ConfirmationPrompt().confirm({
          message: messages.getMessage('confirmPrune', [count, report.targetOrg]),
          ms: 60_000,
          defaultAnswer: false,
        });
      } catch (error) {
        if (!(error instanceof ConfirmationTimeoutError)) throw error;
        report.outcome = 'TIMED_OUT';
        this.log(messages.getMessage('timedOut'));
        return finish(false);
      }
      if (!confirmed) {
        report.outcome = 'CANCELLED';
        this.log(messages.getMessage('cancelled'));
        return finish(false);
      }
    }
    report.confirmed = count > 0;
    // Synchronous prune uses normal deletion, which does not check cleanup access after confirmation.
    if (report.confirmed) await assertCleanupAvailable(connection);
    report.deletion = await service.execute(plan).catch(sdkError);
    report.outcome = report.deletion.outcome;
    return finish();
  }

  private async runAsyncPrune(input: {
    connection: Connection;
    targetOrg: string;
    flow: string | null;
    keepLatest: number | null;
    olderThanDays: number;
    previewPolicy: RetentionPolicy;
    dryRun: boolean;
    approved: boolean;
    json: boolean;
  }): Promise<FlowVersionAsyncPruneCommandResult> {
    const { connection, targetOrg, flow, keepLatest, olderThanDays, dryRun, approved, json } = input;
    const previewPlan = await new FlowVersionRetentionService(
      new ConnectFlowVersionListClient(connection),
      new ConnectFlowVersionDeleteClient(connection)
    )
      .plan(flow === null ? { all: true } : { flowName: flow }, input.previewPolicy, { legacyRollbackProtection: true })
      .catch(sdkError);
    const preview: FlowVersionPruneCommandReport = {
      contractVersion: '1',
      mode: 'RETENTION',
      targetOrg,
      apiVersion: connection.getApiVersion(),
      dryRun: true,
      confirmed: false,
      outcome: 'PREVIEWED',
      plan: previewPlan,
      deletion: null,
    };
    const report: FlowVersionAsyncPruneReport = {
      contractVersion: '1',
      mode: 'ASYNC_PRUNE',
      targetOrg,
      apiVersion: connection.getApiVersion(),
      flow,
      rule: {
        keepLatest,
        olderThanDays,
        ageBasis: 'CREATED_DATE',
      },
      dryRun,
      confirmed: false,
      outcome: 'previewed',
      jobId: null,
      submission: 'not_submitted',
      status: null,
      preview: projectPruneReport(preview),
      versions: null,
      error: null,
      warnings: [],
    };
    const finishAsync = (): FlowVersionAsyncPruneCommandResult => {
      process.exitCode =
        report.outcome === 'queued' || report.outcome === 'previewed'
          ? 0
          : report.outcome === 'timed_out'
          ? 69
          : report.outcome === 'interrupted'
          ? 130
          : 1;
      if (!json) {
        if (report.outcome === 'queued' && report.jobId !== null) {
          this.log(messages.getMessage('asyncQueued', [text(report.jobId)]));
          this.log(
            messages.getMessage('asyncReportCommand', [this.config.bin, text(report.targetOrg), text(report.jobId)])
          );
          return projectAsyncPruneCommandResult(report, preview);
        }
        this.log(
          `\n=== Asynchronous Flow version retention cleanup\nOutcome: ${report.outcome}\n${
            report.submission === 'not_submitted'
              ? 'No job was submitted.'
              : report.jobId === null
              ? 'Job submission is unconfirmed. Check the server before resubmitting.'
              : `Job ID: ${text(report.jobId)} | Status: ${text(report.status ?? 'Unconfirmed')}`
          }`
        );
        if (report.error) this.log(`${text(report.error.code)}: ${text(report.error.message)}`);
        for (const warning of report.warnings) this.warn(text(warning));
      }
      return projectAsyncPruneCommandResult(report, preview);
    };
    const policyDescription = messages.getMessage('asyncPolicy', [
      text(report.flow ?? 'all Flows'),
      report.rule.keepLatest ?? 'server default (1)',
      report.rule.olderThanDays,
    ]);
    if (!json) {
      this.log(formatVersionPruneReport(preview));
      this.log(messages.getMessage('asyncPreviewNotice'));
      this.log(`\n${policyDescription}`);
    }
    if (report.dryRun) return finishAsync();
    if (!report.dryRun && !approved) {
      try {
        report.confirmed = await new ConfirmationPrompt().confirm({
          message: messages.getMessage('confirmAsyncPrune', [text(report.targetOrg)]),
          ms: 60_000,
          defaultAnswer: false,
        });
      } catch (error) {
        if (!(error instanceof ConfirmationTimeoutError)) throw error;
        report.outcome = 'timed_out';
        return finishAsync();
      }
      if (!report.confirmed) {
        report.outcome = 'cancelled';
        return finishAsync();
      }
    }
    report.confirmed = !report.dryRun;
    const asyncService = new FlowVersionAsyncPruneService(new ConnectFlowVersionPruneJobClient(connection));
    const controller = new AbortController();
    const interrupt = (): void => controller.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      await asyncService.run(report, controller.signal).catch(sdkError);
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
    return finishAsync();
  }
}
