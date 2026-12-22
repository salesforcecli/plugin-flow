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

import type { FlowVersionDeleteCommandReport } from '../commands/flow/version/delete.js';
import type { FlowVersionPruneCommandReport } from '../commands/flow/version/prune.js';
import type { FlowVersionAsyncDeleteReport } from '../services/flowVersionAsyncDelete.js';
import type { FlowVersionAsyncPruneReport } from '../services/flowVersionAsyncPrune.js';
import type { FlowVersionForceDeleteCommandReport } from '../services/flowVersionForceDeletion.js';
import {
  projectForceReport,
  projectNormalReport,
  projectPruneReport,
  type FlowVersionMutationReport,
  type VersionActionResult,
} from './flowVersionMutationReport.js';
import { publicBlockingReason, type PublicBlockingReason } from './flowVersionReasons.js';

export type FlowVersionCommandRow = {
  /** Present for an org-wide selection, where version numbers alone are ambiguous. */
  flow?: string;
  versionNumber: number;
  /** Exact C1 list facts displayed during normal-deletion preview. */
  deletable?: boolean;
  reasonCode?: string | null;
  message?: string | null;
  savedInterviewCount?: number | null;
  action?: 'delete' | 'keep' | 'blocked';
  outcome?: 'succeeded' | 'blocked' | 'failed' | 'unconfirmed';
  blockingReasons?: PublicBlockingReason[];
  error?: string;
  keepReason?: 'active' | 'latest' | 'recent';
  /** Additional retention protections without a standard keepReason alias. */
  keepReasons?: Array<{ code: string; message: string }>;
};

export type FlowVersionCommandVersionResult = {
  versionId: string;
  outcome: 'DELETED' | 'BLOCKED' | 'FAILED';
  reason: string | null;
};

export type FlowVersionCommandResult = {
  flow: string | null;
  dryRun: boolean;
  results: FlowVersionCommandRow[];
  summary: { succeeded: number; blocked: number; failed: number; unconfirmed: number; kept?: number };
  rule?: { keepLatest: number; olderThan: string };
  versionCountBefore?: number | null;
  versionCountAfter?: number | null;
};

export type FlowVersionAsyncDeleteCommandResult = FlowVersionCommandResult &
  Omit<FlowVersionAsyncDeleteReport, 'preview'>;

export type FlowVersionForceCommandResult = FlowVersionCommandResult & {
  outcome: FlowVersionMutationReport['outcome'];
  jobId: string | null;
  status: 'QUEUED' | 'IN_PROGRESS' | null;
};

export type FlowVersionAsyncPruneCommandResult = FlowVersionCommandResult &
  Omit<FlowVersionAsyncPruneReport, 'preview' | 'rule'> & {
    rule: NonNullable<FlowVersionCommandResult['rule']>;
    /** The queued job's policy can differ from the advisory CLI preview rule. */
    serverPolicy: FlowVersionAsyncPruneReport['rule'];
  };

const keepReason = (row: VersionActionResult): FlowVersionCommandRow['keepReason'] => {
  if (row.keepReason.some((reason) => reason.code === 'ACTIVE_VERSION')) return 'active';
  if (row.keepReason.some((reason) => reason.code === 'LATEST_N')) return 'latest';
  if (row.keepReason.some((reason) => reason.code === 'AGE_THRESHOLD' || reason.code === 'TOO_RECENT')) return 'recent';
  return undefined;
};

const customerRow = (row: VersionActionResult, preview: boolean, retention: boolean): FlowVersionCommandRow => {
  const result: FlowVersionCommandRow = { versionNumber: row.versionNumber };
  if (retention || preview)
    result.action = row.action === 'keep' ? 'keep' : row.action === 'blocked' ? 'blocked' : 'delete';
  if (row.action === 'keep') {
    const reason = keepReason(row);
    if (reason) result.keepReason = reason;
    else if (row.keepReason.length) result.keepReasons = row.keepReason.map((item) => ({ ...item }));
    return result;
  }
  const blockers = row.blockingReasons
    .map((reason) => publicBlockingReason(reason.code, reason.message, reason.count))
    .filter((reason): reason is PublicBlockingReason => reason !== null);
  if (blockers.length) result.blockingReasons = blockers;
  if (row.error) result.error = row.error.message;
  if (!preview) {
    if (row.outcome === 'unknown') result.outcome = 'unconfirmed';
    else if (row.outcome === 'not_attempted') {
      result.outcome = 'failed';
      result.error ??= 'This version was not deleted because the request could not be attempted.';
    } else if (row.outcome === 'succeeded' || row.outcome === 'blocked' || row.outcome === 'failed') {
      result.outcome = row.outcome;
    }
  }
  return result;
};

const project = (legacy: FlowVersionMutationReport, retention: boolean): FlowVersionCommandResult => {
  const results = legacy.results.map((row) => ({
    ...(legacy.flow === null ? { flow: row.flow } : {}),
    ...customerRow(row, legacy.dryRun, retention),
  }));
  const summary: FlowVersionCommandResult['summary'] = { succeeded: 0, blocked: 0, failed: 0, unconfirmed: 0 };
  if (retention) summary.kept = results.filter((row) => row.action === 'keep').length;
  for (const row of results) {
    if (row.outcome) summary[row.outcome]++;
    else if (row.action === 'blocked') summary.blocked++;
    else if (row.error) summary.failed++;
  }
  return { flow: legacy.flow, dryRun: legacy.dryRun, results, summary };
};

/** Preserve Core facts when no structured error or blocking reason can carry the message. */
const preserveNormalExecutionDetails = (
  rows: FlowVersionCommandRow[],
  report: FlowVersionDeleteCommandReport
): void => {
  for (const row of rows) {
    const core = report.deletion?.results.find((version) => version.versionNumber === row.versionNumber)?.coreResult;
    if (
      core &&
      (core.outcome === 'BLOCKED' || core.outcome === 'ERROR') &&
      row.error === undefined &&
      !row.blockingReasons?.length
    ) {
      row.reasonCode = core.reasonCode;
      row.message = core.message;
    }
  }
};

/** The same public preview projection is used by synchronous and async commands. */
export const projectNormalCommandResult = (report: FlowVersionDeleteCommandReport): FlowVersionCommandResult => {
  const result = project(projectNormalReport(report), false);
  if (report.dryRun) {
    for (const row of result.results) {
      const selected = report.plan.versions.find((version) => version.versionNumber === row.versionNumber);
      if (selected?.versionId == null) continue;
      if (selected.deletable !== undefined) row.deletable = selected.deletable;
      if (selected.savedInterviewCount !== undefined) row.savedInterviewCount = selected.savedInterviewCount;
      row.reasonCode = selected.assessment?.reasonCode ?? null;
      row.message = selected.assessment?.message ?? null;
      const reason = publicBlockingReason(row.reasonCode, row.message, selected.savedInterviewCount ?? null);
      if (reason && selected.assessment?.outcome === 'BLOCKED') row.blockingReasons = [reason];
    }
  } else preserveNormalExecutionDetails(result.results, report);
  return result;
};

export const projectForceCommandResult = (
  report: FlowVersionForceDeleteCommandReport
): FlowVersionForceCommandResult => {
  const legacy = projectForceReport(report);
  const queued = legacy.outcome === 'queued' || legacy.outcome === 'in_progress';
  return {
    ...project(queued ? { ...legacy, dryRun: true } : legacy, false),
    dryRun: report.dryRun,
    outcome: legacy.outcome,
    jobId: report.deletion?.jobId ?? null,
    status: report.deletion?.status ?? null,
  };
};

export const projectPruneCommandResult = (report: FlowVersionPruneCommandReport): FlowVersionCommandResult => {
  const result = project(projectPruneReport(report), true);
  const before = report.plan.flows.length === 1 ? report.plan.flows[0].versionCount : null;
  const count = report.deletion?.counts?.find((item) => item.definitionId === report.plan.flows[0]?.definitionId);
  return {
    ...result,
    rule: { keepLatest: report.plan.policy.keepLatest, olderThan: `${report.plan.policy.olderThanDays}d` },
    versionCountBefore: count?.versionCountBefore ?? before,
    versionCountAfter: report.dryRun ? null : count?.versionCountAfter ?? null,
  };
};

type AsyncSubmissionReport = FlowVersionAsyncDeleteReport | FlowVersionAsyncPruneReport;
type SubmissionFields =
  | 'contractVersion'
  | 'mode'
  | 'targetOrg'
  | 'apiVersion'
  | 'confirmed'
  | 'outcome'
  | 'jobId'
  | 'submission'
  | 'status'
  | 'error';

const submissionFields = <T extends AsyncSubmissionReport>(report: T): Pick<T, SubmissionFields> => ({
  contractVersion: report.contractVersion,
  mode: report.mode,
  targetOrg: report.targetOrg,
  apiVersion: report.apiVersion,
  confirmed: report.confirmed,
  outcome: report.outcome,
  jobId: report.jobId,
  submission: report.submission,
  status: report.status,
  error: report.error === null ? null : { ...report.error },
});

/** Queue acknowledgement metadata does not turn preview observations into deletion outcomes. */
export const projectAsyncDeleteCommandResult = (
  report: FlowVersionAsyncDeleteReport
): FlowVersionAsyncDeleteCommandResult => ({
  ...report.preview,
  ...submissionFields(report),
  flow: report.flow,
  dryRun: report.dryRun,
  results: report.preview.results.map((row) => ({ ...row })),
  summary: { ...report.preview.summary },
  queuedVersions: [...report.queuedVersions],
  versions: report.versions.map((row) => ({ ...row })),
  notQueued: report.notQueued.map((row) => ({ ...row })),
});

export const projectAsyncPruneCommandResult = (
  report: FlowVersionAsyncPruneReport,
  preview: FlowVersionPruneCommandReport
): FlowVersionAsyncPruneCommandResult => ({
  ...projectPruneCommandResult(preview),
  ...submissionFields(report),
  flow: report.flow,
  dryRun: report.dryRun,
  rule: { keepLatest: preview.plan.policy.keepLatest, olderThan: `${preview.plan.policy.olderThanDays}d` },
  serverPolicy: { ...report.rule },
  versions: null,
  warnings: [...report.warnings],
});
