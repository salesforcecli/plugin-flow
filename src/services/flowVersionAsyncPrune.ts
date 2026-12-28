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
  FlowVersionPruneJobRequestError,
  type FlowVersionPruneJob,
  type FlowVersionPruneJobInput,
  type FlowVersionPruneJobStatus,
} from '@salesforce/flow-node';
import type { FlowVersionMutationReport } from '../reporters/flowVersionMutationReport.js';

export type FlowVersionAsyncPruneReport = {
  contractVersion: '1';
  mode: 'ASYNC_PRUNE';
  targetOrg: string;
  apiVersion: string;
  flow: string | null;
  rule: { keepLatest: number | null; olderThanDays: number; ageBasis: 'CREATED_DATE' };
  dryRun: boolean;
  confirmed: boolean;
  outcome: 'previewed' | 'queued' | 'error' | 'cancelled' | 'timed_out' | 'interrupted';
  jobId: string | null;
  submission: 'not_submitted' | 'acknowledged' | 'unconfirmed';
  status: FlowVersionPruneJobStatus | null;
  /** Existing CLI retention preview; the queued job re-evaluates under the server policy. */
  preview: FlowVersionMutationReport;
  /** No post-submission catalog read is performed. Retained for async report compatibility. */
  versions: null;
  error: { code: string; message: string } | null;
  warnings: string[];
};

type JobClient = {
  submitPrune(input: FlowVersionPruneJobInput): Promise<FlowVersionPruneJob>;
};

/** Submit once and return the acknowledgement; job report owns subsequent status reads. */
export class FlowVersionAsyncPruneService {
  public constructor(private readonly jobs: JobClient) {}

  private static recordFailure(report: FlowVersionAsyncPruneReport, error: unknown, signal?: AbortSignal): void {
    if (error instanceof FlowVersionPruneJobRequestError && report.submission !== 'acknowledged') {
      report.submission = error.requestSent ? 'unconfirmed' : 'not_submitted';
      report.jobId = error.jobId;
    } else if (error instanceof FlowVersionError && report.submission !== 'acknowledged') {
      report.submission = 'not_submitted';
    }
    if (signal?.aborted) {
      report.outcome = 'interrupted';
      return;
    }
    report.outcome = 'error';
    report.error =
      error instanceof FlowVersionError
        ? { code: error.code, message: error.message }
        : {
            code: 'PRUNE_JOB_REQUEST_FAILED',
            message:
              'The prune job request could not complete. Do not resubmit without checking whether a job was queued.',
          };
  }

  public async run(report: FlowVersionAsyncPruneReport, signal?: AbortSignal): Promise<FlowVersionAsyncPruneReport> {
    if (report.dryRun) return report;
    if (!report.confirmed) throw new FlowVersionError('PRUNE_JOB_NOT_APPROVED', 'Confirm the prune job first.');
    try {
      if (signal?.aborted) {
        report.outcome = 'interrupted';
        return report;
      }
      report.submission = 'unconfirmed';
      const job = await this.jobs.submitPrune({
        ...(report.flow === null ? {} : { flowApiName: report.flow }),
        ...(report.rule.keepLatest === null ? {} : { keepLatest: report.rule.keepLatest }),
        olderThanDays: report.rule.olderThanDays,
      });
      report.jobId = job.jobId;
      report.submission = 'acknowledged';
      report.status = job.status;
      report.outcome = 'queued';
    } catch (error) {
      FlowVersionAsyncPruneService.recordFailure(report, error, signal);
      return report;
    }
    return report;
  }
}
