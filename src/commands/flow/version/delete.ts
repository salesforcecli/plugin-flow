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
import { Messages, SfError } from '@salesforce/core';
import {
  FlowVersionDeleteService,
  ConnectFlowVersionDeleteClient,
  ConnectFlowVersionJobClient,
  FlowVersionError,
  parseFlowVersionSelection,
  type FlowVersionDeleteExecutionReport,
  type FlowVersionDeletePlan,
} from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { recordFlowCommand } from '../../../flowTelemetry.js';
import { ConfirmationPrompt } from '../../../ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../ux/confirmationTimeout.js';
import { terminalMessage } from '../../../ux/flowVersionText.js';
import {
  projectNormalReport,
  projectForceReport,
  mutationExitCode,
} from '../../../reporters/flowVersionMutationReport.js';
import {
  projectNormalCommandResult,
  projectAsyncDeleteCommandResult,
  projectForceCommandResult,
  type FlowVersionCommandResult,
  type FlowVersionAsyncDeleteCommandResult,
  type FlowVersionForceCommandResult,
} from '../../../reporters/flowVersionPublicReport.js';
import { publicBlockingReason } from '../../../reporters/flowVersionReasons.js';
import { getFlowVersionConnection } from '../../../flowVersionConnection.js';
import {
  assertForceDeleteTerminal,
  forceDeleteVersionNumber,
  runForceVersionDeletion,
} from '../../../services/flowVersionForceDeletion.js';
import {
  FlowVersionAsyncDeleteService,
  type FlowVersionAsyncDeleteReport,
} from '../../../services/flowVersionAsyncDelete.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.version.delete');

export type FlowVersionDeleteCommandReport = {
  contractVersion: '2';
  mode: 'NORMAL';
  targetOrg: string;
  apiVersion: string;
  dryRun: boolean;
  confirmed: boolean;
  outcome: FlowVersionDeleteExecutionReport['outcome'] | 'PREVIEWED' | 'CANCELLED' | 'TIMED_OUT';
  plan: FlowVersionDeletePlan;
  deletion: FlowVersionDeleteExecutionReport | null;
};

export type FlowVersionDeleteCommandResult =
  | FlowVersionCommandResult
  | FlowVersionAsyncDeleteCommandResult
  | FlowVersionForceCommandResult;

type ArgumentFlag = {
  type: 'option' | 'boolean';
  char?: string;
  aliases?: readonly string[];
  charAliases?: readonly string[];
};

const normalizeVersionDeleteArgv = (argv: string[], flags: Record<string, ArgumentFlag>): string[] => {
  const bareOptions = new Set(['target-org', 'flow', 'versions', 'namespace', 'api-version']);
  const longFlags = new Map<string, ArgumentFlag>();
  const shortFlags = new Map<string, ArgumentFlag>();
  for (const [name, flag] of Object.entries(flags)) {
    longFlags.set(name, flag);
    for (const alias of flag.aliases ?? []) longFlags.set(alias, flag);
    if (flag.char) shortFlags.set(flag.char, flag);
    for (const alias of flag.charAliases ?? []) shortFlags.set(alias, flag);
  }
  const normalized: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--') {
      normalized.push(...argv.slice(index));
      break;
    }
    let consumesValue = false;
    if (bareOptions.has(token)) {
      normalized.push(`--${token}`);
      consumesValue = true;
    } else {
      normalized.push(token);
      if (token.startsWith('--')) {
        consumesValue = !token.includes('=') && longFlags.get(token.slice(2))?.type === 'option';
      } else if (token.startsWith('-')) {
        const characters = token.slice(1);
        for (let position = 0; position < characters.length; position++) {
          const flag = shortFlags.get(characters[position]);
          if (!flag) break;
          if (flag.type === 'option') {
            consumesValue = position === characters.length - 1;
            break;
          }
        }
      }
    }
    if (consumesValue && index + 1 < argv.length) normalized.push(argv[++index]);
  }
  return normalized;
};

const terminalText = (value: unknown): string =>
  stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ');

const sdkError = (error: unknown, json: boolean): never => {
  if (error instanceof FlowVersionError) {
    const usageCodes = new Set(['INVALID_IDENTIFIER', 'INVALID_SELECTION', 'SELECTION_TOO_LARGE']);
    throw new SfError(
      json ? error.message : terminalMessage(error.message),
      error.code,
      undefined,
      usageCodes.has(error.code) ? 2 : 1
    );
  }
  throw error;
};

const formattedFlowName = (plan: FlowVersionDeletePlan): string =>
  plan.namespace ? `${terminalText(plan.namespace)}__${terminalText(plan.flowName)}` : terminalText(plan.flowName);

const detail = (code: string | null, message: string | null, count: number | null = null): string => {
  const reason = publicBlockingReason(code, message, count);
  if (!reason) return message === null ? '' : terminalMessage(message);
  const countText = reason.count == null ? '' : ` (${reason.count})`;
  return `${terminalText(reason.code)}${countText}${
    message && message !== code ? `: ${terminalMessage(message)}` : ''
  }`;
};

type DisplayRow = { version: number; result: string; detail: string };

/** C1 evaluates each version independently; covering the whole Flow needs Core's batch keep-one check. */
const requiresKeepOneValidation = (plan: FlowVersionDeletePlan): boolean => {
  const resolved = plan.versions.filter((version) => version.versionId !== null);
  return (
    plan.availableVersionCount > 0 &&
    new Set(resolved.map((version) => version.versionId)).size === plan.availableVersionCount &&
    resolved.every((version) => !version.error && version.assessment?.outcome === 'PASS' && version.deletable !== false)
  );
};

export const formatVersionDeleteReport = (report: FlowVersionDeleteCommandReport, includeWarnings = true): string => {
  const keepOneCheck = report.deletion === null && requiresKeepOneValidation(report.plan);
  const rows: DisplayRow[] = report.deletion
    ? report.deletion.results.map((target) => {
        const core = target.coreResult;
        const reason = core ?? target.error ?? target.assessment;
        const code = reason && 'reasonCode' in reason ? reason.reasonCode : reason?.code ?? null;
        const message = reason?.message ?? null;
        if (target.state === 'UNKNOWN')
          return { version: target.versionNumber, result: 'UNCONFIRMED', detail: terminalMessage(message ?? '') };
        if (core?.outcome === 'DELETED')
          return { version: target.versionNumber, result: 'DELETED', detail: detail(core.reasonCode, core.message) };
        if (core?.outcome === 'BLOCKED' || target.state === 'BLOCKED')
          return { version: target.versionNumber, result: 'BLOCKED', detail: detail(code, message) };
        return {
          version: target.versionNumber,
          result: 'FAILED',
          detail:
            [code && terminalText(code), message && terminalMessage(message)].filter(Boolean).join(': ') ||
            'Deletion failed',
        };
      })
    : report.plan.versions.map((target) => {
        if (target.error)
          return { version: target.versionNumber, result: 'Would fail', detail: terminalMessage(target.error.message) };
        const assessment = target.assessment;
        const listDetail = [
          `deletable: ${target.deletable ?? 'unavailable'}`,
          detail(assessment?.reasonCode ?? null, assessment?.message ?? null, target.savedInterviewCount ?? null),
        ]
          .filter(Boolean)
          .join('; ');
        if (assessment?.outcome === 'PASS')
          return {
            version: target.versionNumber,
            result: keepOneCheck ? 'Eligible' : 'Would delete',
            detail: listDetail,
          };
        if (assessment?.outcome === 'BLOCKED')
          return {
            version: target.versionNumber,
            result: 'Would be blocked',
            detail: listDetail,
          };
        return {
          version: target.versionNumber,
          result: 'Would fail',
          detail: listDetail,
        };
      });
  const lines = [
    `${report.deletion ? 'Deleting' : 'Preview deletion of'} ${
      report.plan.versions.length
    } versions of ${formattedFlowName(report.plan)} in ${terminalText(report.targetOrg)}`,
  ];
  if (report.dryRun) lines.push('Dry run. Nothing was deleted.');
  lines.push(
    '',
    ' Version  Result            Detail',
    ' ───────  ────────────────  ──────────────────────────────────────'
  );
  for (const row of rows)
    lines.push(` ${String(row.version).padEnd(7)}  ${row.result.padEnd(16)}  ${terminalText(row.detail)}`.trimEnd());
  if (report.deletion) {
    const succeeded = rows.filter((row) => row.result === 'DELETED').length;
    const blocked = rows.filter((row) => row.result === 'BLOCKED').length;
    const failed = rows.filter((row) => row.result === 'FAILED').length;
    const unconfirmed = rows.filter((row) => row.result === 'UNCONFIRMED').length;
    lines.push(
      '',
      `${succeeded} succeeded, ${blocked} blocked, ${failed} failed${
        unconfirmed ? `, ${unconfirmed} unconfirmed` : ''
      }.`
    );
    for (const row of rows.filter((item) => item.result === 'BLOCKED' && item.detail.startsWith('INTERVIEWS')))
      lines.push(
        `Version ${row.version} is blocked by saved interviews. To remove it, use --versions ${row.version} --force.`
      );
    if (unconfirmed)
      lines.push(
        'Reconcile the exact selected versions with flow version list or Setup before another deletion attempt.'
      );
  }
  if (includeWarnings)
    for (const warning of report.deletion?.warnings ?? report.plan.warnings)
      lines.push(`Warning: ${terminalMessage(warning)}`);
  return `\n${lines.join('\n')}\n`;
};

export default class FlowVersionDelete extends SfCommand<FlowVersionDeleteCommandResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly strict = false;

  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ char: 'f', required: true, summary: messages.getMessage('flags.flow.summary') }),
    versions: Flags.string({
      required: true,
      multiple: true,
      multipleNonGreedy: true,
      summary: messages.getMessage('flags.versions.summary'),
    }),
    namespace: Flags.string({ summary: messages.getMessage('flags.namespace.summary') }),
    'dry-run': Flags.boolean({ default: false, summary: messages.getMessage('flags.dry-run.summary') }),
    'no-prompt': Flags.boolean({
      char: 'p',
      aliases: ['yes'],
      charAliases: ['y'],
      deprecateAliases: true,
      default: false,
      summary: messages.getMessage('flags.no-prompt.summary'),
    }),
    async: Flags.boolean({
      default: false,
      exclusive: ['force'],
      summary: messages.getMessage('flags.async.summary'),
    }),
    force: Flags.boolean({ default: false, exclusive: ['async'], summary: messages.getMessage('flags.force.summary') }),
  };

  public async run(): Promise<FlowVersionDeleteCommandResult> {
    this.spinner.start(messages.getMessage('progress.loadingPreview'));
    try {
      return await this.runCommand();
    } catch (error) {
      this.spinner.stop(messages.getMessage('progress.failed'));
      throw error;
    } finally {
      this.spinner.stop();
    }
  }

  private async runCommand(): Promise<FlowVersionDeleteCommandResult> {
    const { flags } = await this.parse(
      {
        flags: FlowVersionDelete.flags,
        baseFlags: FlowVersionDelete.baseFlags,
        enableJsonFlag: FlowVersionDelete.enableJsonFlag,
        strict: true,
      },
      normalizeVersionDeleteArgv(this.argv, {
        ...FlowVersionDelete.baseFlags,
        ...FlowVersionDelete.flags,
        json: { type: 'boolean' },
      })
    );
    recordFlowCommand(this, flags['target-org']);
    const json = this.jsonEnabled();
    const approved = flags['no-prompt'];
    if (flags.force) {
      if (flags.versions.length !== 1) throw messages.createError('error.forceSingleVersion', [], [], 2);
      const versionNumber = forceDeleteVersionNumber(flags.versions[0]);
      assertForceDeleteTerminal(json);
      const org = flags['target-org'];
      const internalReport = await runForceVersionDeletion({
        connection: await getFlowVersionConnection(org, flags['api-version'], 69),
        targetOrg: org.getUsername() ?? 'authenticated org',
        flowName: flags.flow,
        versionNumber,
        namespace: flags.namespace,
        dryRun: flags['dry-run'],
        yes: approved,
        json,
        display: (message: string): void => {
          this.spinner.stop();
          this.log(message);
        },
      });
      process.exitCode = mutationExitCode(projectForceReport(internalReport));
      return projectForceCommandResult(internalReport);
    }
    try {
      parseFlowVersionSelection(flags.versions.join(','));
    } catch (error) {
      sdkError(error, json);
    }
    const canPrompt = !json && process.stdin.isTTY === true && process.stdout.isTTY === true;
    const dryRun = flags['dry-run'] || (!approved && !canPrompt);
    const org = flags['target-org'];
    const connection = await getFlowVersionConnection(org, flags['api-version'], flags.async ? 69 : 67);
    const apiVersion = Number.parseFloat(connection.getApiVersion());
    if (flags.async && (!Number.isFinite(apiVersion) || apiVersion < 69))
      throw messages.createError('error.jobsApiVersion', [connection.getApiVersion()], [], 2);
    const service = new FlowVersionDeleteService(new ConnectFlowVersionDeleteClient(connection));
    const plan = await service
      .plan(
        { flowName: flags.flow, versions: flags.versions.join(','), namespace: flags.namespace },
        { preview: false }
      )
      .catch((error: unknown) => sdkError(error, json));
    this.spinner.stop();
    const report: FlowVersionDeleteCommandReport = {
      contractVersion: '2',
      mode: 'NORMAL',
      targetOrg: org.getUsername() ?? 'authenticated org',
      apiVersion: connection.getApiVersion(),
      dryRun,
      confirmed: false,
      outcome: 'PREVIEWED',
      plan,
      deletion: null,
    };
    if (requiresKeepOneValidation(plan))
      this.warn(messages.getMessage('warning.keepOneVersion', [plan.availableVersionCount, formattedFlowName(plan)]));
    if (flags.async) return this.runAsyncDelete(report, new ConnectFlowVersionJobClient(connection), approved, json);
    return this.runNormalDeletion(report, service, approved, json);
  }

  private async runNormalDeletion(
    report: FlowVersionDeleteCommandReport,
    service: FlowVersionDeleteService,
    approved: boolean,
    json: boolean
  ): Promise<FlowVersionCommandResult> {
    const finish = (): FlowVersionCommandResult => {
      process.exitCode = mutationExitCode(projectNormalReport(report));
      return projectNormalCommandResult(report);
    };
    if (!json) this.log(formatVersionDeleteReport(report));
    if (report.dryRun) return finish();

    const resolvedCount = report.plan.versions.filter((version) => version.versionId !== null).length;
    if (resolvedCount === 0) {
      report.outcome = 'FAILED';
      if (!json) this.log(messages.getMessage('noResolvedVersions'));
      return finish();
    }
    if (resolvedCount > 0 && !approved) {
      try {
        report.confirmed = await new ConfirmationPrompt().confirm({
          message: messages.getMessage('confirmDelete', [
            report.plan.versions.length,
            formattedFlowName(report.plan),
            terminalText(report.targetOrg),
            report.plan.versions.filter((version) => version.versionId !== null && version.deletable === true).length,
          ]),
          ms: 60_000,
          defaultAnswer: false,
        });
      } catch (error) {
        if (!(error instanceof ConfirmationTimeoutError)) throw error;
        report.outcome = 'TIMED_OUT';
        this.log(messages.getMessage('confirmationTimedOut'));
        return finish();
      }
      if (!report.confirmed) {
        report.outcome = 'CANCELLED';
        this.log(messages.getMessage('cancelled'));
        return finish();
      }
    }
    report.confirmed = resolvedCount > 0;
    report.deletion = await service.execute(report.plan).catch((error: unknown) => sdkError(error, json));
    report.outcome = report.deletion.outcome;
    const result = finish();
    if (!json) this.log(formatVersionDeleteReport(report));
    return result;
  }

  private async runAsyncDelete(
    normalReport: FlowVersionDeleteCommandReport,
    jobs: ConnectFlowVersionJobClient,
    approved: boolean,
    json: boolean
  ): Promise<FlowVersionAsyncDeleteCommandResult> {
    const { plan } = normalReport;
    const previewReport: FlowVersionDeleteCommandReport = { ...normalReport, dryRun: true };
    const resolvedCount = plan.versions.filter((version) => version.versionId !== null).length;
    const report: FlowVersionAsyncDeleteReport = {
      contractVersion: '1',
      mode: 'ASYNC_DELETE',
      targetOrg: normalReport.targetOrg,
      apiVersion: normalReport.apiVersion,
      flow: plan.namespace ? `${plan.namespace}__${plan.flowName}` : plan.flowName,
      dryRun: normalReport.dryRun,
      confirmed: false,
      outcome: 'previewed',
      jobId: null,
      status: null,
      submission: 'not_submitted',
      queuedVersions: [],
      versions: [],
      notQueued: plan.versions
        .filter((version) => version.versionId === null)
        .map((version) => ({
          versionNumber: version.versionNumber,
          reasonCode: version.error?.code ?? 'VERSION_NOT_FOUND',
          message: version.error?.message ?? 'This version number could not be resolved to a Flow version ID.',
        })),
      preview: projectNormalCommandResult(previewReport),
      error: null,
    };
    const finish = (): FlowVersionAsyncDeleteCommandResult => {
      process.exitCode =
        report.outcome === 'queued'
          ? report.notQueued.length > 0
            ? 68
            : 0
          : report.outcome === 'previewed'
          ? 0
          : report.outcome === 'timed_out'
          ? 69
          : report.outcome === 'interrupted'
          ? 130
          : 1;
      if (!json) {
        for (const version of report.notQueued)
          this.log(
            `Version ${version.versionNumber} not queued: ${terminalText(version.reasonCode)}: ${terminalText(
              version.message
            )}`
          );
        if (report.outcome === 'queued' && report.jobId !== null) {
          this.log(messages.getMessage('asyncQueued', [terminalText(report.jobId)]));
          this.log(
            messages.getMessage('asyncReportCommand', [
              this.config.bin,
              terminalText(report.targetOrg),
              terminalText(report.jobId),
            ])
          );
        } else if (report.outcome === 'previewed') this.log(messages.getMessage('asyncPreviewNotice'));
        else if (report.outcome === 'cancelled') this.log(messages.getMessage('asyncCancelled'));
        else if (report.outcome === 'timed_out') this.log(messages.getMessage('asyncTimedOut'));
        if (report.outcome === 'error' && report.submission === 'not_submitted')
          this.log(messages.getMessage('asyncRejected'));
        if (report.submission === 'unconfirmed') {
          this.warn(messages.getMessage('asyncUnconfirmed'));
          if (report.jobId !== null) this.log(`Possible job ID: ${terminalText(report.jobId)}`);
        }
        if (report.error) this.log(`${terminalText(report.error.code)}: ${terminalText(report.error.message)}`);
      }
      return projectAsyncDeleteCommandResult(report);
    };
    if (!json) this.log(formatVersionDeleteReport(normalReport));
    if (report.dryRun) return finish();
    if (resolvedCount === 0) {
      report.outcome = 'error';
      report.error = {
        code: 'ASYNC_DELETE_NO_RESOLVED_VERSIONS',
        message: messages.getMessage('error.asyncNoResolvedVersions'),
      };
      return finish();
    }
    if (!approved) {
      try {
        report.confirmed = await new ConfirmationPrompt().confirm({
          message: messages.getMessage('confirmAsyncDelete', [
            resolvedCount,
            formattedFlowName(plan),
            terminalText(report.targetOrg),
          ]),
          ms: 60_000,
          defaultAnswer: false,
        });
      } catch (error) {
        if (!(error instanceof ConfirmationTimeoutError)) throw error;
        report.outcome = 'timed_out';
        return finish();
      }
      if (!report.confirmed) {
        report.outcome = 'cancelled';
        return finish();
      }
    }
    report.confirmed = true;
    const controller = new AbortController();
    const interrupt = (): void => controller.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      await new FlowVersionAsyncDeleteService(jobs).run(report, plan, controller.signal);
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
    return finish();
  }
}
