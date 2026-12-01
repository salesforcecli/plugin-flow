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

import {
  FlowVersionError,
  FlowVersionJobRequestError,
  type FlowVersionBulkDeleteJob,
  type FlowVersionJobStatus,
  type FlowVersionDeletePlan,
} from '@salesforce/flow-node';
import type {
  FlowVersionCommandResult,
  FlowVersionCommandVersionResult,
} from '../reporters/flowVersionPublicReport.js';

export type FlowVersionAsyncDeleteReport = {
  contractVersion: '1';
  mode: 'ASYNC_DELETE';
  targetOrg: string;
  apiVersion: string;
  flow: string;
  dryRun: boolean;
  confirmed: boolean;
  outcome: 'previewed' | 'queued' | 'error' | 'cancelled' | 'timed_out' | 'interrupted';
  jobId: string | null;
  submission: 'not_submitted' | 'acknowledged' | 'unconfirmed';
  status: FlowVersionJobStatus | null;
  /** Version numbers are queued only after the server acknowledges the exact IDs. */
  queuedVersions: number[];
  /** Submission acknowledgements contain no final version outcomes. */
  versions: FlowVersionCommandVersionResult[];
  notQueued: Array<{ versionNumber: number; reasonCode: string; message: string }>;
  /** Advisory normal-delete preview; the job rechecks eligibility on the server. */
  preview: FlowVersionCommandResult;
  error: { code: string; message: string } | null;
};

type JobClient = {
  submitBulkDelete(
    versionIds: readonly string[],
    options?: { expectedOrgId?: string }
  ): Promise<FlowVersionBulkDeleteJob>;
};

/** Submit the resolved selection once. Subsequent progress and results belong to job report. */
export class FlowVersionAsyncDeleteService {
  public constructor(private readonly jobs: JobClient) {}

  public async run(
    report: FlowVersionAsyncDeleteReport,
    plan: FlowVersionDeletePlan,
    signal?: AbortSignal
  ): Promise<FlowVersionAsyncDeleteReport> {
    if (report.dryRun) return report;
    const resolved = plan.versions.filter((version) => version.versionId !== null);
    if (resolved.length === 0) {
      report.outcome = 'error';
      report.error = {
        code: 'ASYNC_DELETE_NO_RESOLVED_VERSIONS',
        message: 'None of the requested version numbers could be resolved. No job was submitted.',
      };
      return report;
    }
    if (!report.confirmed) throw new FlowVersionError('DELETE_JOB_NOT_APPROVED', 'Confirm the deletion job first.');
    if (signal?.aborted) {
      report.outcome = 'interrupted';
      return report;
    }
    try {
      report.submission = 'unconfirmed';
      const job = await this.jobs.submitBulkDelete(
        resolved.map((version) => version.versionId!),
        { expectedOrgId: plan.orgId }
      );
      report.jobId = job.jobId;
      report.submission = 'acknowledged';
      report.status = job.status;
      report.queuedVersions = resolved.map((version) => version.versionNumber);
      report.outcome = 'queued';
    } catch (error) {
      if (error instanceof FlowVersionJobRequestError) {
        const rejected = error.statusCode === 400 && error.code === 'BAD_REQUEST' && error.jobId === null;
        report.submission = error.requestSent && !rejected ? 'unconfirmed' : 'not_submitted';
        report.jobId = error.jobId;
      } else if (error instanceof FlowVersionError) {
        report.submission = 'not_submitted';
      }
      report.outcome = signal?.aborted ? 'interrupted' : 'error';
      report.error =
        error instanceof FlowVersionError
          ? { code: error.code, message: error.message }
          : {
              code: 'DELETE_JOB_REQUEST_FAILED',
              message: 'The deletion job request could not complete. Check the server before submitting again.',
            };
    }
    return report;
  }
}
