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

import { expect } from 'chai';
import sinon from 'sinon';
import { FlowVersionError, FlowVersionJobRequestError, type FlowVersionDeletePlan } from '@salesforce/flow-node';
import {
  FlowVersionAsyncDeleteService,
  type FlowVersionAsyncDeleteReport,
} from '../../src/services/flowVersionAsyncDelete.js';

const jobId = '0Af000000000001CAA';
const job = { jobId, operation: 'BULK_DELETE' as const, status: 'Scheduled' as const };
const orgId = '00D000000000001EAA';
const versionIds = ['301000000000001AAA', '301000000000002AAA'];
const missing = {
  versionNumber: 3,
  reasonCode: 'VERSION_NOT_FOUND',
  message: 'Version 3 was not found.',
};
const plan = (): FlowVersionDeletePlan => ({
  contractVersion: '2',
  orgId,
  definitionId: '300000000000001AAA',
  flowName: 'Invoice',
  namespace: null,
  requestedVersions: [1, 2, 3],
  availableVersionCount: 2,
  warnings: [],
  versions: [1, 2, 3].map((versionNumber) => ({
    definitionId: '300000000000001AAA',
    versionId: versionIds[versionNumber - 1] ?? null,
    versionNumber,
    flowName: 'Invoice',
    namespace: null,
    status: versionNumber === 3 ? null : 'Draft',
    assessment:
      versionNumber === 3
        ? null
        : {
            versionId: versionIds[versionNumber - 1],
            outcome: versionNumber === 2 ? 'BLOCKED' : 'PASS',
            reasonCode: versionNumber === 2 ? 'HAS_INTERVIEWS' : null,
            message: versionNumber === 2 ? 'Saved interviews remain.' : null,
            evidence: [],
          },
    error: versionNumber === 3 ? { code: missing.reasonCode, message: missing.message } : null,
  })),
});
const report = (changes: Partial<FlowVersionAsyncDeleteReport> = {}): FlowVersionAsyncDeleteReport => ({
  contractVersion: '1',
  mode: 'ASYNC_DELETE',
  targetOrg: 'async-unit@example.invalid',
  apiVersion: '67.0',
  flow: 'Invoice',
  dryRun: false,
  confirmed: true,
  outcome: 'previewed',
  jobId: null,
  submission: 'not_submitted',
  status: null,
  queuedVersions: [],
  versions: [],
  notQueued: [{ ...missing }],
  preview: {
    flow: 'Invoice',
    dryRun: true,
    results: [
      { versionNumber: 1, action: 'delete' },
      { versionNumber: 2, action: 'blocked', blockingReasons: [{ code: 'INTERVIEWS', count: null }] },
      { versionNumber: 3, action: 'delete', error: missing.message },
    ],
    summary: { succeeded: 0, blocked: 1, failed: 1, unconfirmed: 0 },
  },
  error: null,
  ...changes,
});

describe('FlowVersionAsyncDeleteService', () => {
  const sandbox = sinon.createSandbox();
  const setup = () => {
    const submitBulkDelete = sandbox.stub().resolves(job);
    const getOperation = sandbox.stub().rejects(new Error('Submission must not poll.'));
    const list = sandbox.stub().rejects(new Error('Submission must not read the catalog.'));
    const jobs = { submitBulkDelete, getOperation, list };
    const service = new FlowVersionAsyncDeleteService(jobs);
    return { service, submitBulkDelete, getOperation, list };
  };
  afterEach(() => sandbox.restore());

  it('preserves the prepared preview and unresolved selection without queueing an explicit dry run', async () => {
    const { service, submitBulkDelete } = setup();
    const preview = report({ dryRun: true, confirmed: false });
    const before = structuredClone(preview);
    expect(await service.run(preview, plan())).to.equal(preview);
    expect(preview).to.deep.equal(before);
    expect(submitBulkDelete.called).to.equal(false);
  });

  it('rejects unapproved execution before sending a job request', async () => {
    const { service, submitBulkDelete } = setup();
    let caught: unknown;
    try {
      await service.run(report({ confirmed: false }), plan());
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(FlowVersionError);
    expect((caught as FlowVersionError).code).to.equal('DELETE_JOB_NOT_APPROVED');
    expect(submitBulkDelete.called).to.equal(false);
  });

  it('rejects an entirely unresolved execution without requiring approval or sending a job request', async () => {
    const { service, submitBulkDelete } = setup();
    const unresolvedPlan = plan();
    unresolvedPlan.versions = unresolvedPlan.versions.filter((version) => version.versionId === null);
    const result = await service.run(report({ confirmed: false }), unresolvedPlan);
    expect(result).to.include({ outcome: 'error', submission: 'not_submitted', jobId: null, confirmed: false });
    expect(result.error?.code).to.equal('ASYNC_DELETE_NO_RESOLVED_VERSIONS');
    expect(result.queuedVersions).to.deep.equal([]);
    expect(result.notQueued).to.deep.equal([missing]);
    expect(submitBulkDelete.called).to.equal(false);
  });

  it('submits every resolved ID including preview blockers and binds the job to the preview org', async () => {
    const { service, submitBulkDelete, getOperation, list } = setup();
    const prepared = report();
    const originalPreview = structuredClone(prepared.preview);
    const clock = sandbox.useFakeTimers();
    const result = await service.run(prepared, plan());
    expect(submitBulkDelete.calledOnceWithExactly(versionIds, { expectedOrgId: orgId })).to.equal(true);
    expect(result).to.include({ outcome: 'queued', submission: 'acknowledged', jobId, status: 'Scheduled' });
    expect(result.queuedVersions).to.deep.equal([1, 2]);
    expect(result.notQueued).to.deep.equal([missing]);
    expect(result.preview).to.deep.equal(originalPreview);
    expect(result.preview.results.every((row) => row.outcome === undefined)).to.equal(true);
    expect(getOperation.called || list.called).to.equal(false);
    expect(clock.countTimers()).to.equal(0);
  });

  it('keeps queuedVersions empty until the server acknowledges submission', async () => {
    const { service, submitBulkDelete } = setup();
    const prepared = report();
    let acknowledge: ((value: typeof job) => void) | undefined;
    submitBulkDelete.returns(
      new Promise<typeof job>((resolve) => {
        acknowledge = resolve;
      })
    );
    const pending = service.run(prepared, plan());
    expect(prepared).to.include({ outcome: 'previewed', submission: 'unconfirmed', jobId: null, status: null });
    expect(prepared.queuedVersions).to.deep.equal([]);
    acknowledge!(job);
    const result = await pending;
    expect(result.queuedVersions).to.deep.equal([1, 2]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });

  it('distinguishes a known preflight failure from an uncertain request and does not retry', async () => {
    const { service, submitBulkDelete } = setup();
    submitBulkDelete.rejects(
      new FlowVersionJobRequestError('JOB_API_VERSION_UNSUPPORTED', 'Use API 67.0 or later.', null, false, null)
    );
    const result = await service.run(report(), plan());
    expect(result).to.include({ outcome: 'error', submission: 'not_submitted', jobId: null });
    expect(result.error).to.deep.equal({ code: 'JOB_API_VERSION_UNSUPPORTED', message: 'Use API 67.0 or later.' });
    expect(result.queuedVersions).to.deep.equal([]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });

  it('preserves an uncertain POST without claiming selected versions were queued or retrying', async () => {
    const { service, submitBulkDelete, getOperation, list } = setup();
    submitBulkDelete.rejects(
      new FlowVersionJobRequestError('JOB_OUTCOME_UNKNOWN', 'The response was interrupted.', null, true, null)
    );
    const result = await service.run(report(), plan());
    expect(result).to.include({ outcome: 'error', submission: 'unconfirmed', jobId: null, status: null });
    expect(result.error?.code).to.equal('JOB_OUTCOME_UNKNOWN');
    expect(result.queuedVersions).to.deep.equal([]);
    expect(result.notQueued).to.deep.equal([missing]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
    expect(getOperation.called || list.called).to.equal(false);
  });

  it('records a definitive HTTP 400 BAD_REQUEST validation rejection as no job submitted', async () => {
    const { service, submitBulkDelete, getOperation, list } = setup();
    submitBulkDelete.rejects(
      new FlowVersionJobRequestError('BAD_REQUEST', 'FlowVersionManagement is not enabled.', null, true, 400)
    );
    const result = await service.run(report(), plan());
    expect(result).to.include({ outcome: 'error', submission: 'not_submitted', jobId: null, status: null });
    expect(result.queuedVersions).to.deep.equal([]);
    expect(result.error).to.deep.equal({ code: 'BAD_REQUEST', message: 'FlowVersionManagement is not enabled.' });
    expect(submitBulkDelete.calledOnce).to.equal(true);
    expect(getOperation.called || list.called).to.equal(false);
  });

  for (const [statusCode, possibleJobId] of [
    [500, null],
    [400, jobId],
  ] as const) {
    it(`keeps BAD_REQUEST uncertain for HTTP ${statusCode} with possible job ${possibleJobId}`, async () => {
      const { service, submitBulkDelete } = setup();
      submitBulkDelete.rejects(
        new FlowVersionJobRequestError('BAD_REQUEST', 'Request failed.', possibleJobId, true, statusCode)
      );
      const result = await service.run(report(), plan());
      expect(result).to.include({ submission: 'unconfirmed', jobId: possibleJobId });
      expect(result.queuedVersions).to.deep.equal([]);
      expect(submitBulkDelete.calledOnce).to.equal(true);
    });
  }

  it('retains a possible job ID from a malformed acknowledgement without inferring a scheduled job', async () => {
    const { service, submitBulkDelete } = setup();
    submitBulkDelete.rejects(
      new FlowVersionJobRequestError('INVALID_JOB_RESPONSE', 'Incomplete acknowledgement.', jobId, true, 201)
    );
    const result = await service.run(report(), plan());
    expect(result).to.include({ outcome: 'error', submission: 'unconfirmed', jobId, status: null });
    expect(result.queuedVersions).to.deep.equal([]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });

  it('treats an unexpected submission failure as uncertain without exposing its raw response', async () => {
    const { service, submitBulkDelete } = setup();
    submitBulkDelete.rejects(new Error('Authorization Bearer private-response'));
    const result = await service.run(report(), plan());
    expect(result).to.include({ outcome: 'error', submission: 'unconfirmed', jobId: null });
    expect(result.error?.code).to.equal('DELETE_JOB_REQUEST_FAILED');
    expect(result.error?.message).to.include('Check the server before submitting again.');
    expect(result.error?.message).not.to.include('private-response');
    expect(result.queuedVersions).to.deep.equal([]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });

  it('does not submit after a signal arrives before submission', async () => {
    const { service, submitBulkDelete } = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await service.run(report(), plan(), controller.signal);
    expect(result).to.include({ outcome: 'interrupted', submission: 'not_submitted', jobId: null });
    expect(result.queuedVersions).to.deep.equal([]);
    expect(submitBulkDelete.called).to.equal(false);
  });

  it('retains the acknowledged job when a signal arrives during submission', async () => {
    const { service, submitBulkDelete } = setup();
    const controller = new AbortController();
    submitBulkDelete.callsFake(async () => {
      controller.abort();
      return job;
    });
    const result = await service.run(report(), plan(), controller.signal);
    expect(result).to.include({ outcome: 'queued', submission: 'acknowledged', jobId, status: 'Scheduled' });
    expect(result.queuedVersions).to.deep.equal([1, 2]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });

  it('keeps an interrupted POST uncertain when its acknowledgement is lost', async () => {
    const { service, submitBulkDelete } = setup();
    const controller = new AbortController();
    submitBulkDelete.callsFake(async () => {
      controller.abort();
      throw new FlowVersionJobRequestError('JOB_REQUEST_FAILED', 'Response lost.', null, true, null);
    });
    const result = await service.run(report(), plan(), controller.signal);
    expect(result).to.include({ outcome: 'interrupted', submission: 'unconfirmed', jobId: null });
    expect(result.queuedVersions).to.deep.equal([]);
    expect(submitBulkDelete.calledOnce).to.equal(true);
  });
});
