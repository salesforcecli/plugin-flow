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
  ConnectFlowVersionForceDeleteClient,
  FlowVersionForceDeleteService,
  FlowVersionError,
  type FlowVersionForceDeletePlan,
  type FlowVersionForceDeleteResult,
} from '@salesforce/flow-node';
import { ForceDeleteConfirmationPrompt } from '../ux/forceDeleteConfirmation.js';
import { ConfirmationTimeoutError } from '../ux/confirmationTimeout.js';
import { terminalMessage } from '../ux/flowVersionText.js';
import { mutationExitCode, projectForceReport } from '../reporters/flowVersionMutationReport.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.version.delete');

export type FlowVersionForceDeleteCommandReport = {
  contractVersion: '1';
  mode: 'FORCE';
  targetOrg: string;
  apiVersion: string;
  dryRun: boolean;
  confirmed: boolean;
  confirmationMethod: 'TYPED_FLOW_NAME' | null;
  outcome: FlowVersionForceDeleteResult['state'] | 'PREVIEWED' | 'CANCELLED' | 'TIMED_OUT';
  plan: FlowVersionForceDeletePlan;
  deletion: FlowVersionForceDeleteResult | null;
};

export type ForceDeleteCommandInput = {
  connection: Connection;
  targetOrg: string;
  flowName: string;
  versionNumber: number;
  namespace?: string;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
  display: (message: string) => void;
};

const terminalText = (value: unknown): string =>
  stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
const nullableText = (value: string | null): string => (value === null ? 'Not supplied' : terminalText(value));
const blockerLines = (blockers: FlowVersionForceDeletePlan['impact']['blockers']): string[] =>
  blockers.map((blocker) => {
    const message = blocker.message == null ? '' : `: ${terminalMessage(blocker.message)}`;
    return `  ${terminalText(blocker.code)}${message}`;
  });
const qualifiedFlowName = (plan: FlowVersionForceDeletePlan): string =>
  plan.namespace ? `${plan.namespace}__${plan.flowName}` : plan.flowName;

export const forceDeleteVersionNumber = (value: string): number => {
  const number = /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(number)) throw messages.createError('error.forceSingleVersion', [], [], 2);
  return number;
};

export const assertForceDeleteTerminal = (json: boolean): void => {
  if (json) throw messages.createError('error.forceJsonUnsupported', [], [], 2);
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    throw messages.createError('error.forceInteractiveRequired', [], [], 2);
  }
};

export const formatVersionForceDeleteReport = (
  report: FlowVersionForceDeleteCommandReport,
  options: { awaitingConfirmation?: boolean } = {}
): string => {
  const { plan } = report;
  const impact = report.deletion?.response ?? plan.impact;
  const blockers = report.deletion?.response?.blockers ?? plan.executionBlockers;
  const lines = [
    '=== Flow version force deletion',
    `Target org: ${terminalText(report.targetOrg)} | API: ${terminalText(report.apiVersion)} | Mode: FORCE`,
    `Flow: ${terminalText(qualifiedFlowName(plan))} | Version: ${plan.versionNumber} | Status: ${nullableText(
      plan.versionStatus
    )}`,
    `Definition: ${terminalText(plan.definitionId)} | Version ID: ${terminalText(plan.versionId)}`,
    '',
    report.deletion?.response ? '=== Impact at submission' : '=== Impact preview',
    `Backend assessment: ${terminalText(impact.outcome)}`,
    `Flow interviews: ${impact.interviewCount}`,
    `Running interviews: ${impact.runningInterviewCount}`,
    `Orchestration interviews: ${impact.orchestrationInterviewCount}`,
    `Autosaved interviews: ${impact.autosavedInterviewCount}`,
    `Autosave status records: ${impact.autosaveStatusRecordCount}`,
    '',
    'Interviews by status:',
  ];
  if (impact.interviewCountsByStatus.length === 0) lines.push('  None reported.');
  for (const item of impact.interviewCountsByStatus)
    lines.push(`  ${item.status === '' ? '(blank)' : terminalText(item.status)}: ${item.count}`);
  lines.push('', 'Blockers:');
  if (blockers.length === 0) lines.push('  None reported.');
  lines.push(...blockerLines(blockers));
  lines.push('', messages.getMessage('forceIrreversible'));
  if (report.deletion) {
    const deletion = report.deletion;
    lines.push('', '=== Result', `Outcome: ${report.outcome}`);
    if (deletion.state === 'QUEUED' || deletion.state === 'IN_PROGRESS') {
      lines.push(
        messages.getMessage(deletion.state === 'QUEUED' ? 'forceQueued' : 'forceInProgress', [
          terminalText(deletion.jobId),
        ]),
        `Submission status: ${terminalText(deletion.status)}`,
        messages.getMessage('forceJobReportCommand', [
          'sf',
          terminalText(report.targetOrg),
          terminalText(deletion.jobId),
        ])
      );
    }
    if (deletion.error) lines.push(`${terminalText(deletion.error.code)}: ${terminalMessage(deletion.error.message)}`);
    if (deletion.state === 'UNKNOWN') lines.push(messages.getMessage('forceUnknown'));
  } else if (options.awaitingConfirmation) {
    lines.push('', messages.getMessage('forceAwaitingConfirmation'));
  } else {
    lines.push('', `Outcome: ${report.outcome}`, messages.getMessage('forceNoMutation'));
  }
  return `\n${lines.join('\n')}\n`;
};

const sdkError = (error: unknown): never => {
  if (error instanceof FlowVersionError) {
    const exitCode = error.code === 'INVALID_IDENTIFIER' || error.code === 'INVALID_SELECTION' ? 2 : 1;
    throw new SfError(terminalMessage(error.message), error.code, undefined, exitCode);
  }
  throw error;
};

export const runForceVersionDeletion = async (
  input: ForceDeleteCommandInput
): Promise<FlowVersionForceDeleteCommandReport> => {
  assertForceDeleteTerminal(input.json);
  const service = new FlowVersionForceDeleteService(new ConnectFlowVersionForceDeleteClient(input.connection));
  const plan = await service
    .preview({ flowName: input.flowName, versionNumber: input.versionNumber, namespace: input.namespace })
    .catch(sdkError);
  const report: FlowVersionForceDeleteCommandReport = {
    contractVersion: '1',
    mode: 'FORCE',
    targetOrg: input.targetOrg,
    apiVersion: input.connection.getApiVersion(),
    dryRun: input.dryRun,
    confirmed: false,
    confirmationMethod: null,
    outcome: 'PREVIEWED',
    plan,
    deletion: null,
  };
  try {
    if (plan.impact.outcome === 'NOT_FOUND') {
      report.outcome = 'NOT_FOUND';
      process.exitCode = 1;
      input.display(formatVersionForceDeleteReport(report));
      return report;
    }
    if (input.dryRun) {
      if (!input.json) input.display(formatVersionForceDeleteReport(report));
      return report;
    }
    if (plan.executionBlockers.length > 0) {
      report.outcome = 'BLOCKED';
      process.exitCode = mutationExitCode(projectForceReport(report));
      if (!input.json) input.display(formatVersionForceDeleteReport(report));
      return report;
    }
    assertForceDeleteTerminal(input.json);
    input.display(formatVersionForceDeleteReport(report, { awaitingConfirmation: true }));
    if (input.yes) input.display(messages.getMessage('forceYesIgnored'));
    const flowApiName = qualifiedFlowName(plan);
    if (!flowApiName || plan.impact.versionNumber !== plan.versionNumber)
      throw new SfError(messages.getMessage('forceInvalidPreview'), 'InvalidForceDeletePreview');
    let confirmed: boolean;
    try {
      confirmed = await new ForceDeleteConfirmationPrompt().confirm({
        flowApiName,
        flowNameMessage: messages.getMessage('forceConfirmFlow', [flowApiName]),
        ms: 120_000,
        output: process.stdout,
      });
    } catch (error) {
      if (!(error instanceof ConfirmationTimeoutError)) throw error;
      report.outcome = 'TIMED_OUT';
      process.exitCode = mutationExitCode(projectForceReport(report));
      input.display(messages.getMessage('forceConfirmationTimedOut'));
      return report;
    }
    if (!confirmed) {
      report.outcome = 'CANCELLED';
      process.exitCode = mutationExitCode(projectForceReport(report));
      input.display(messages.getMessage('forceCancelled'));
      return report;
    }
    assertForceDeleteTerminal(input.json);
    report.confirmed = true;
    report.confirmationMethod = 'TYPED_FLOW_NAME';
    const controller = new AbortController();
    const interrupt = (): void => controller.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      report.deletion = await service.execute(plan, { signal: controller.signal }).catch(sdkError);
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
    report.outcome = report.deletion.state;
    process.exitCode =
      report.outcome === 'QUEUED' || report.outcome === 'IN_PROGRESS'
        ? 0
        : mutationExitCode(projectForceReport(report));
    if (!input.json) input.display(formatVersionForceDeleteReport(report));
    return report;
  } finally {
    service.cancel(plan);
  }
};
