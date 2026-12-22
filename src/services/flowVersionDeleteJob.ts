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

import { setTimeout as delay } from 'node:timers/promises';
import type { Connection } from '@salesforce/core';
import {
  FlowVersionError,
  type FlowVersionDeletePlan,
  type FlowVersionDeleteResult,
  type FlowVersionJobStatus,
} from '@salesforce/flow-node';
import { parseFlowVersionJobResult, type FlowVersionJobVersionResult } from '../reporters/flowVersionJobReport.js';
import type { FlowVersionCommandVersionResult } from '../reporters/flowVersionPublicReport.js';
import {
  FlowVersionJobReportReadError,
  createFlowVersionJobReportLoader,
  type FlowVersionJobReportSnapshot,
} from './flowVersionJobReport.js';

export type FlowVersionDeleteJobWaitResult = {
  status: FlowVersionJobStatus;
  results: FlowVersionDeleteResult[];
  versions: FlowVersionCommandVersionResult[];
  jobError: string | null;
  warnings: string[];
  interrupted: boolean;
  timedOut: boolean;
};

type WaitOptions = {
  pollIntervalMs?: number;
  waitTimeoutMs?: number;
  expectedApiVersion?: string;
  read?: (connection: Connection, jobId: string) => Promise<FlowVersionJobReportSnapshot>;
};

const canonicalId = (value: unknown): string | null => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(value)) return null;
  const base = value.slice(0, 15);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  let suffix = '';
  for (let offset = 0; offset < 15; offset += 5) {
    let mask = 0;
    for (let bit = 0; bit < 5; bit++) if (/[A-Z]/.test(base[offset + bit])) mask |= 1 << bit;
    suffix += alphabet[mask];
  }
  return value.length === 18 && value.slice(15) !== suffix ? null : base + suffix;
};

const sameId = (selected: string | undefined, reported: string | undefined): boolean => {
  const normalized = canonicalId(selected);
  return normalized !== null && normalized === canonicalId(reported);
};

const abortable = async <T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const interrupt = (): void => reject(new Error('Stopped waiting.'));
    signal.addEventListener('abort', interrupt, { once: true });
    if (signal.aborted) interrupt();
    void pending.then(
      (value) => {
        signal.removeEventListener('abort', interrupt);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', interrupt);
        reject(error instanceof Error ? error : new Error('The deletion job status could not be read.'));
      }
    );
  });
};

const finalVersions = (rows: FlowVersionJobVersionResult[], warnings: string[]): FlowVersionCommandVersionResult[] => {
  const versions: FlowVersionCommandVersionResult[] = [];
  for (const row of rows) {
    if (row.outcome === 'NOT ASSESSED') {
      warnings.push(`Version ${row.versionId} was NOT ASSESSED. No final version outcome was inferred.`);
      continue;
    }
    versions.push({ versionId: row.versionId, outcome: row.outcome, reason: row.reason });
  }
  return versions;
};

/** Wait for stored Core facts. Completion alone never confirms a version deletion. */
export class FlowVersionDeleteJobWaitService {
  public constructor(private readonly connection: Connection, private readonly options: WaitOptions = {}) {}

  public async wait(
    plan: FlowVersionDeletePlan,
    jobId: string,
    signal?: AbortSignal
  ): Promise<FlowVersionDeleteJobWaitResult> {
    const started = Date.now();
    const apiVersion = this.options.expectedApiVersion ?? this.connection.getApiVersion();
    const budget = this.options.waitTimeoutMs ?? Number.POSITIVE_INFINITY;
    const interval = this.options.pollIntervalMs ?? 2_000;
    const loader = this.options.read ? undefined : createFlowVersionJobReportLoader(this.connection);
    const read =
      this.options.read ??
      ((_connection: Connection, id: string): Promise<FlowVersionJobReportSnapshot> => loader!(id));
    let status: FlowVersionJobStatus = 'Scheduled';
    let result: string | null = null;
    let jobError: string | null = null;
    let timedOut = false;
    let interrupted = false;
    const warnings: string[] = [];
    const assertContext = (): void => {
      if (!sameId(this.connection.getAuthInfoFields().orgId, plan.orgId))
        throw new FlowVersionError('ORG_MISMATCH', 'The authenticated org changed. No further job status was read.');
      if (this.connection.getApiVersion() !== apiVersion)
        throw new FlowVersionError(
          'FLOW_VERSION_JOB_API_VERSION_MISMATCH',
          'The API version changed. No further job status was read.'
        );
    };
    try {
      while (true) {
        if (signal?.aborted) {
          interrupted = true;
          break;
        }
        if (Date.now() - started >= budget) {
          timedOut = true;
          break;
        }
        assertContext();
        // Each poll must complete before the next status read can be scheduled.
        // eslint-disable-next-line no-await-in-loop
        const snapshot = await abortable(read(this.connection, jobId), signal);
        assertContext();
        status = snapshot.status;
        if (status === 'Complete' || status === 'Error') {
          result = snapshot.result;
          jobError = snapshot.error;
          break;
        }
        // eslint-disable-next-line no-await-in-loop
        await delay(Math.min(interval, Math.max(0, budget - (Date.now() - started))), undefined, { signal });
      }
    } catch (error) {
      if (signal?.aborted) interrupted = true;
      else if (error instanceof FlowVersionJobReportReadError) {
        status = error.snapshot.status;
        result = error.snapshot.result;
        jobError = error.snapshot.error ?? error.message;
      } else
        jobError = error instanceof FlowVersionError ? error.message : 'The deletion job status could not be read.';
    }
    if (timedOut) warnings.push('Stopped waiting. The deletion job continues on the server.');
    if (interrupted) warnings.push('Stopped waiting. The deletion job may continue on the server.');
    const parsed = parseFlowVersionJobResult(result, status);
    warnings.push(...parsed.warnings, ...parsed.notes);
    const versions = finalVersions(parsed.versions, warnings);
    const results = plan.versions.map((target): FlowVersionDeleteResult => {
      if (target.versionId === null)
        return { ...target, state: 'NOT_ATTEMPTED', targetDeleted: false, source: 'RESOLUTION', coreResult: null };
      const matches = parsed.versions.filter((row) => sameId(target.versionId!, row.versionId));
      const row = matches.length === 1 ? matches[0] : undefined;
      if (!row || row.outcome === 'NOT ASSESSED')
        return {
          ...target,
          state: 'UNKNOWN',
          targetDeleted: null,
          source: 'CORE',
          coreResult: null,
          error: {
            code: row?.reason ?? 'JOB_RESULT_UNCONFIRMED',
            message:
              jobError ??
              'The job did not provide one explicit final result for this version. Check the job report before another attempt.',
          },
        };
      const outcome = row.outcome === 'DELETED' ? 'DELETED' : row.outcome === 'BLOCKED' ? 'BLOCKED' : 'ERROR';
      const reasonCode = row.reason;
      return {
        ...target,
        state: outcome === 'DELETED' ? 'SUCCEEDED' : outcome === 'BLOCKED' ? 'BLOCKED' : 'FAILED',
        targetDeleted: outcome === 'DELETED',
        source: 'CORE',
        coreResult: { versionId: target.versionId, outcome, reasonCode, message: row.reason, evidence: [] },
        error:
          outcome === 'DELETED'
            ? null
            : {
                code: reasonCode ?? `JOB_VERSION_${row.outcome}`,
                message: row.reason ?? `The job reported ${row.outcome} without a reason.`,
              },
      };
    });
    return { status, results, versions, jobError, warnings, interrupted, timedOut };
  }
}
