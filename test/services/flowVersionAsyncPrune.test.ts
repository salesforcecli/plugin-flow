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
import { FlowVersionError, FlowVersionPruneJobRequestError } from '@salesforce/flow-node';
import {
  FlowVersionAsyncPruneService,
  type FlowVersionAsyncPruneReport,
} from '../../src/services/flowVersionAsyncPrune.js';

const jobId = '0Af000000000001CAA';
const job = { jobId, operation: 'PRUNE' as const, status: 'Scheduled' as const };
const report = (changes: Partial<FlowVersionAsyncPruneReport> = {}): FlowVersionAsyncPruneReport => ({
  contractVersion: '1',
  mode: 'ASYNC_PRUNE',
  targetOrg: 'async-unit@example.invalid',
  apiVersion: '67.0',
  flow: 'Invoice',
  rule: { keepLatest: null, olderThanDays: 90, ageBasis: 'CREATED_DATE' },
  dryRun: false,
  confirmed: true,
  submission: 'not_submitted',
  outcome: 'previewed',
  jobId: null,
  status: null,
  preview: {
    contractVersion: '3',
    mode: 'RETENTION',
    targetOrg: 'async-unit@example.invalid',
    apiVersion: '67.0',
    flow: 'Invoice',
    dryRun: true,
    confirmed: false,
    outcome: 'previewed',
    results: [],
    summary: { succeeded: 0, blocked: 0, failed: 0, unknown: 0, notAttempted: 0, kept: 0, wouldDelete: 0 },
    rule: { keepLatest: 5, olderThan: '90d' },
    impact: null,
    execution: null,
    warnings: [],
  },
  versions: null,
  error: null,
  warnings: [],
  ...changes,
});
describe('FlowVersionAsyncPruneService', () => {
  const sandbox = sinon.createSandbox();
  const setup = () => {
    const submitPrune = sandbox.stub().resolves(job);
    const getOperation = sandbox.stub().rejects(new Error('Submission must not poll.'));
    const jobs = { submitPrune, getOperation };
    const service = new FlowVersionAsyncPruneService(jobs);
    return { service, submitPrune, getOperation };
  };
  afterEach(() => sandbox.restore());

  it('retains the prepared CLI dry-run preview without queueing', async () => {
    const { service, submitPrune } = setup();
    const result = await service.run(report({ dryRun: true, confirmed: false }));
    expect(submitPrune.called).to.equal(false);
    expect(result).to.include({ submission: 'not_submitted', outcome: 'previewed', jobId: null, versions: null });
    expect(result.preview.outcome).to.equal('previewed');
  });

  it('rejects execution that has not been explicitly approved', async () => {
    const { service, submitPrune } = setup();
    let caught: unknown;
    try {
      await service.run(report({ confirmed: false }));
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(FlowVersionError);
    expect((caught as FlowVersionError).code).to.equal('PRUNE_JOB_NOT_APPROVED');
    expect(submitPrune.called).to.equal(false);
  });

  it('returns the acknowledged job immediately without polling, timers or a catalog read', async () => {
    const { service, submitPrune, getOperation } = setup();
    const clock = sandbox.useFakeTimers();
    const result = await service.run(report());
    expect(result).to.include({
      submission: 'acknowledged',
      outcome: 'queued',
      jobId,
      status: 'Scheduled',
      versions: null,
    });
    expect(submitPrune.calledOnceWithExactly({ flowApiName: 'Invoice', olderThanDays: 90 })).to.equal(true);
    expect(getOperation.called).to.equal(false);
    expect(clock.countTimers()).to.equal(0);
  });

  it('omits the Flow name for an org-wide job and preserves explicit retention values', async () => {
    const { service, submitPrune } = setup();
    await service.run(report({ flow: null, rule: { keepLatest: 2, olderThanDays: 0, ageBasis: 'CREATED_DATE' } }));
    expect(submitPrune.calledOnceWithExactly({ keepLatest: 2, olderThanDays: 0 })).to.equal(true);
  });

  it('does not queue when interrupted before submission', async () => {
    const { service, submitPrune } = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await service.run(report(), controller.signal);
    expect(result).to.include({ submission: 'not_submitted', outcome: 'interrupted', jobId: null });
    expect(submitPrune.called).to.equal(false);
  });

  it('retains an acknowledged job even if a signal arrives during the POST', async () => {
    const { service, submitPrune } = setup();
    const controller = new AbortController();
    submitPrune.callsFake(async () => {
      controller.abort();
      return job;
    });
    const result = await service.run(report(), controller.signal);
    expect(result).to.include({ submission: 'acknowledged', outcome: 'queued', jobId, status: 'Scheduled' });
    expect(submitPrune.calledOnce).to.equal(true);
  });

  it('distinguishes a preflight failure from an unconfirmed submission', async () => {
    const { service, submitPrune } = setup();
    submitPrune.rejects(
      new FlowVersionPruneJobRequestError(
        'PRUNE_JOB_API_VERSION_UNSUPPORTED',
        'Use API 67.0 or later.',
        null,
        false,
        null
      )
    );
    const result = await service.run(report());
    expect(result).to.include({ submission: 'not_submitted', outcome: 'error', jobId: null });
    expect(result.error?.code).to.equal('PRUNE_JOB_API_VERSION_UNSUPPORTED');
    expect(submitPrune.calledOnce).to.equal(true);
  });

  it('retains an unconfirmed submission and never retries after acknowledgement loss', async () => {
    const { service, submitPrune } = setup();
    submitPrune.rejects(
      new FlowVersionPruneJobRequestError(
        'PRUNE_JOB_OUTCOME_UNKNOWN',
        'The response was interrupted.',
        null,
        true,
        null
      )
    );
    const result = await service.run(report());
    expect(result).to.include({ submission: 'unconfirmed', outcome: 'error', jobId: null });
    expect(result.error?.code).to.equal('PRUNE_JOB_OUTCOME_UNKNOWN');
    expect(submitPrune.calledOnce).to.equal(true);
  });

  it('preserves a recoverable job id from an incomplete acknowledgement', async () => {
    const { service, submitPrune } = setup();
    submitPrune.rejects(
      new FlowVersionPruneJobRequestError('INVALID_PRUNE_JOB_RESPONSE', 'Incomplete acknowledgement.', jobId, true, 201)
    );
    const result = await service.run(report());
    expect(result).to.include({ submission: 'unconfirmed', outcome: 'error', jobId });
    expect(submitPrune.calledOnce).to.equal(true);
  });

  it('does not claim cancellation when a POST is interrupted without an acknowledgement', async () => {
    const { service, submitPrune } = setup();
    const controller = new AbortController();
    submitPrune.callsFake(async () => {
      controller.abort();
      throw new FlowVersionPruneJobRequestError('PRUNE_JOB_REQUEST_FAILED', 'Response lost.', null, true, null);
    });
    const result = await service.run(report(), controller.signal);
    expect(result).to.include({ submission: 'unconfirmed', outcome: 'interrupted', jobId: null });
    expect(submitPrune.calledOnce).to.equal(true);
  });
});
