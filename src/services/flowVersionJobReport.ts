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

import type { Connection } from '@salesforce/core';
import {
  ConnectFlowVersionPruneJobClient,
  FlowVersionError,
  type FlowVersionPruneJobStatus,
} from '@salesforce/flow-node';

export type FlowVersionJobReportSnapshot = {
  jobId: string;
  status: FlowVersionPruneJobStatus;
  result: string | null;
  error: string | null;
};

/** The status report deliberately does not consume the REST-masked result or error fields. */
export const loadFlowVersionJobStatus = async (
  connection: Connection,
  jobId: string
): Promise<Pick<FlowVersionJobReportSnapshot, 'jobId' | 'status'>> => {
  const operation = await new ConnectFlowVersionPruneJobClient(connection).getOperationStatus(jobId);
  return { jobId: operation.jobId, status: operation.status };
};

/** A detail-read failure must not erase the status or result already returned by Connect. */
export class FlowVersionJobReportReadError extends FlowVersionError {
  public constructor(cause: unknown, public readonly snapshot: FlowVersionJobReportSnapshot) {
    const raw = cause !== null && typeof cause === 'object' ? (cause as { errorCode?: unknown }) : undefined;
    const code =
      cause instanceof FlowVersionError
        ? cause.code
        : typeof raw?.errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(raw.errorCode)
        ? raw.errorCode
        : 'FLOW_JOB_DETAILS_UNAVAILABLE';
    super(
      code,
      cause instanceof FlowVersionError
        ? cause.message
        : `Job details could not be read (${code}). The last reported job status is ${snapshot.status}.`
    );
  }
}

const readSnapshot = async (
  client: Pick<ConnectFlowVersionPruneJobClient, 'getOperation'>,
  jobId: string
): Promise<FlowVersionJobReportSnapshot> => {
  const operation = await client.getOperation(jobId);
  if (operation.status === 'Scheduled' || operation.status === 'Running')
    return { jobId: operation.jobId, status: operation.status, result: null, error: null };

  return {
    jobId: operation.jobId,
    status: operation.status,
    result: typeof operation.result === 'string' ? operation.result : null,
    // This operation representation has no separate job-error field.
    error: null,
  };
};

/** Keep the authenticated request context bound across a sequence of Connect polls. */
export const createFlowVersionJobReportLoader = (
  connection: Connection
): ((jobId: string) => Promise<FlowVersionJobReportSnapshot>) => {
  const client = new ConnectFlowVersionPruneJobClient(connection);
  return async (jobId) => readSnapshot(client, jobId);
};

/** Read one job snapshot. Reading a report never submits, resumes or deletes work. */
export const loadFlowVersionJobReport = async (
  connection: Connection,
  jobId: string
): Promise<FlowVersionJobReportSnapshot> => createFlowVersionJobReportLoader(connection)(jobId);
