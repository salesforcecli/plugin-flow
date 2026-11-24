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

import { getEventListeners } from 'node:events';
import { expect } from 'chai';
import sinon from 'sinon';
import { type Connection } from '@salesforce/core';
import { FlowVersionError, type FlowVersionDeletePlan } from '@salesforce/flow-node';
import { FlowVersionDeleteJobWaitService } from '../../src/services/flowVersionDeleteJob.js';
import {
  FlowVersionJobReportReadError,
  type FlowVersionJobReportSnapshot,
} from '../../src/services/flowVersionJobReport.js';

const jobId = '0Af000000000001CAA';
const ids = ['301000000000001AAA', '301000000000002AAA', '301000000000003AAA'];
const connection = {
  getAuthInfoFields: () => ({ orgId: '00D000000000001EAA' }),
  getApiVersion: () => '69.0',
} as unknown as Connection;
const plan = (): FlowVersionDeletePlan => ({
  contractVersion: '2',
  orgId: '00D000000000001EAA',
  definitionId: '300000000000001AAA',
  flowName: 'Invoice',
  namespace: null,
  requestedVersions: [1, 2, 3],
  availableVersionCount: 4,
  warnings: [],
  versions: ids.map((versionId, index) => ({
    definitionId: '300000000000001AAA',
    versionId,
    flowName: 'Invoice',
    namespace: null,
    versionNumber: index + 1,
    status: 'Draft',
    assessment: null,
    error: null,
  })),
});
const snapshot = (changes: Partial<FlowVersionJobReportSnapshot> = {}): FlowVersionJobReportSnapshot => ({
  jobId,
  status: 'Complete',
  result: null,
  error: null,
  ...changes,
});
const resultLines = (...rows: Array<[string, string]>): string =>
  rows.map(([id, result]) => `DELETE ${id} ${result}`).join('\n');

describe('FlowVersionDeleteJobWaitService', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const setup = (value: FlowVersionJobReportSnapshot = snapshot()) => {
    const read = sandbox.stub().resolves(value);
    const service = new FlowVersionDeleteJobWaitService(connection, { read, pollIntervalMs: 0 });
    return { read, service };
  };

  it('maps only explicit final results to the selected version IDs and preserves each outcome', async () => {
    const { read, service } = setup(
      snapshot({
        result: resultLines([ids[2], 'FAILED DELETE_ERROR'], [ids[0], 'DELETED'], [ids[1], 'BLOCKED HAS_INTERVIEWS']),
      })
    );
    const result = await service.wait(plan(), jobId);
    expect(read.calledOnceWithExactly(connection, jobId)).to.equal(true);
    expect(result).to.include({ status: 'Complete', jobError: null, interrupted: false, timedOut: false });
    expect(result.results.map((row) => row.state)).to.deep.equal(['SUCCEEDED', 'BLOCKED', 'FAILED']);
    expect(result.results.map((row) => row.targetDeleted)).to.deep.equal([true, false, false]);
    expect(result.results[1].coreResult?.reasonCode).to.equal('HAS_INTERVIEWS');
    expect(result.results[2].error).to.deep.equal({ code: 'DELETE_ERROR', message: 'DELETE_ERROR' });
  });

  it('keeps raw job status separate from failed per-version results with the full server reason', async () => {
    const reason = 'This version could not be deleted because of a server validation failure.';
    const { service } = setup(snapshot({ result: `DELETE ${ids[0]} FAILED ${reason}` }));
    const result = await service.wait(plan(), jobId);
    expect(result.status).to.equal('Complete');
    expect(result.versions).to.deep.equal([{ versionId: ids[0], outcome: 'FAILED', reason }]);
    expect(result.results[0].state).to.equal('FAILED');
    expect(result.results[0].error?.message).to.equal(reason);
  });

  it('preserves an absent FAILED reason without inventing a backend cause', async () => {
    const { service } = setup(snapshot({ result: `DELETE ${ids[0]} FAILED` }));
    const result = await service.wait(plan(), jobId);
    expect(result.versions).to.deep.equal([{ versionId: ids[0], outcome: 'FAILED', reason: null }]);
    expect(result.results[0].coreResult?.reasonCode).to.equal(null);
    expect(result.results[0].error).to.deep.equal({
      code: 'JOB_VERSION_FAILED',
      message: 'The job reported FAILED without a reason.',
    });
    expect(JSON.stringify(result)).not.to.include('DELETE_ERROR');
  });

  it('keeps every explicit parsed version even when its ID was not in the client selection', async () => {
    const extra = '301000000000009AAA';
    const { service } = setup(snapshot({ result: `DELETE ${extra} DELETED` }));
    const result = await service.wait(plan(), jobId);
    expect(result.versions).to.deep.equal([{ versionId: extra, outcome: 'DELETED', reason: null }]);
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
  });

  it('keeps Error with an empty result as a failed job without inventing a reason or version verdict', async () => {
    const { service } = setup(snapshot({ status: 'Error', result: '', error: null }));
    const result = await service.wait(plan(), jobId);
    expect(result).to.include({ status: 'Error', jobError: null });
    expect(result.versions).to.deep.equal([]);
    expect(result.warnings).to.include('The job stored no per-version lines.');
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
  });

  it('does not infer deletion from Complete without explicit per-version result text', async () => {
    const { service } = setup();
    const result = await service.wait(plan(), jobId);
    expect(result.jobError).to.equal(null);
    expect(result.warnings).to.include('The job stored no per-version lines.');
    expect(result.results.map((row) => row.state)).to.deep.equal(['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
    expect(result.results.every((row) => row.targetDeleted === null && row.coreResult === null)).to.equal(true);
    expect(result.results.every((row) => row.error?.code === 'JOB_RESULT_UNCONFIRMED')).to.equal(true);
  });

  it('matches an exact 15-character job ID to its selected 18-character Flow version ID', async () => {
    const { service } = setup(snapshot({ result: resultLines([ids[0].slice(0, 15), 'DELETED']) }));
    const result = await service.wait(plan(), jobId);
    expect(result.results[0].state).to.equal('SUCCEEDED');
    expect(result.results[0].coreResult?.versionId).to.equal(ids[0]);
    expect(result.results[1].state).to.equal('UNKNOWN');
  });

  it('matches an exact 18-character job ID to its selected 15-character Flow version ID', async () => {
    const selected = plan();
    selected.versions[0].versionId = ids[0].slice(0, 15);
    const { service } = setup(snapshot({ result: resultLines([ids[0], 'DELETED']) }));
    const result = await service.wait(selected, jobId);
    expect(result.results[0].state).to.equal('SUCCEEDED');
    expect(result.results[0].coreResult?.versionId).to.equal(ids[0].slice(0, 15));
  });

  it('rejects a different 18-character identity even when its first 15 characters match', async () => {
    const wrongChecksum = `${ids[0].slice(0, 15)}BBB`;
    const { service } = setup(snapshot({ result: resultLines([wrongChecksum, 'DELETED']) }));
    const result = await service.wait(plan(), jobId);
    expect(result.results[0].state).to.equal('UNKNOWN');
    expect(result.results[0].targetDeleted).to.equal(null);
  });

  it('rejects an invalid 18-character job identity against a selected 15-character ID', async () => {
    const selected = plan();
    selected.versions[0].versionId = ids[0].slice(0, 15);
    const { service } = setup(snapshot({ result: resultLines([`${ids[0].slice(0, 15)}BBB`, 'DELETED']) }));
    const result = await service.wait(selected, jobId);
    expect(result.results[0].state).to.equal('UNKNOWN');
    expect(result.results[0].targetDeleted).to.equal(null);
  });

  it('does not accept a case-changed 15-character identity', async () => {
    const selected = plan();
    selected.versions[0].versionId = '301xx000003Ga19';
    const { service } = setup(snapshot({ result: resultLines(['301xx000003ga19', 'DELETED']) }));
    const result = await service.wait(selected, jobId);
    expect(result.results[0].state).to.equal('UNKNOWN');
  });

  it('keeps missing, truncated and unrecognized result lines unconfirmed while preserving explicit rows', async () => {
    const text = `${resultLines([ids[0], 'DELETED'])}\nBULK_DELETE ${ids[1].slice(0, 12)}\nresult truncated`;
    const { service } = setup(snapshot({ result: text }));
    const result = await service.wait(plan(), jobId);
    expect(result.results.map((row) => row.state)).to.deep.equal(['SUCCEEDED', 'UNKNOWN', 'UNKNOWN']);
    expect(result.warnings.join('\n')).to.include('result truncated');
    expect(result.warnings.some((warning) => warning.includes(ids[1].slice(0, 12)))).to.equal(true);
  });

  it('never turns duplicate or conflicting rows for one selected ID into a confirmed success', async () => {
    const { service } = setup(
      snapshot({
        result: resultLines(
          [ids[0], 'DELETED'],
          [ids[0], 'DELETED'],
          [ids[1], 'DELETED'],
          [ids[1], 'FAILED DELETE_ERROR']
        ),
      })
    );
    const result = await service.wait(plan(), jobId);
    expect(result.results.map((row) => row.state)).to.deep.equal(['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
    expect(result.results.every((row) => row.coreResult === null)).to.equal(true);
  });

  it('retains NOT ASSESSED as unconfirmed with its explicit reason', async () => {
    const { service } = setup(snapshot({ result: `Invoice ${ids[0]} NOT ASSESSED OPERATIONAL` }));
    const result = await service.wait(plan(), jobId);
    expect(result.results[0]).to.include({ state: 'UNKNOWN', targetDeleted: null, coreResult: null });
    expect(result.results[0].error?.code).to.equal('OPERATIONAL');
    expect(result.versions).to.deep.equal([]);
    expect(result.warnings.join(' ')).to.include('NOT ASSESSED');
  });

  it('keeps unresolved selection numbers visible without assigning them a job result', async () => {
    const selected = plan();
    selected.versions[1].versionId = null;
    selected.versions[1].error = { code: 'VERSION_NOT_FOUND', message: 'Version 2 does not exist.' };
    const { service } = setup(snapshot({ result: resultLines([ids[0], 'DELETED'], [ids[1], 'DELETED']) }));
    const result = await service.wait(selected, jobId);
    expect(result.results[1]).to.include({
      versionNumber: 2,
      versionId: null,
      state: 'NOT_ATTEMPTED',
      targetDeleted: false,
    });
    expect(result.results[1].error?.code).to.equal('VERSION_NOT_FOUND');
    expect(result.results[1].coreResult).to.equal(null);
  });

  it('preserves a job Error and explicit per-version failure rather than replacing it with aggregate success', async () => {
    const { service } = setup(
      snapshot({
        status: 'Error',
        error: 'The server job failed.',
        result: resultLines([ids[0], 'DELETED'], [ids[1], 'FAILED DELETE_ERROR']),
      })
    );
    const result = await service.wait(plan(), jobId);
    expect(result).to.include({ status: 'Error', jobError: 'The server job failed.' });
    expect(result.results.map((row) => row.state)).to.deep.equal(['SUCCEEDED', 'FAILED', 'UNKNOWN']);
    expect(result.results[1].error?.message).to.equal('DELETE_ERROR');
    expect(result.results[2].error?.message).to.equal('The server job failed.');
  });

  for (const status of ['Complete', 'Error'] as const) {
    it(`retains the known ${status} snapshot and explicit outcomes after a detail-read failure`, async () => {
      const known = snapshot({
        status,
        result: resultLines([ids[0], 'DELETED'], [ids[1], 'FAILED DELETE_ERROR']),
        error: status === 'Error' ? 'Stored server exception.' : null,
      });
      const { read, service } = setup();
      read.rejects(
        new FlowVersionJobReportReadError(
          new FlowVersionError('FLOW_JOB_DETAILS_UNAVAILABLE', 'The remaining job details are unavailable.'),
          known
        )
      );
      const result = await service.wait(plan(), jobId);
      expect(read.calledOnce).to.equal(true);
      expect(result.status).to.equal(status);
      expect(result.jobError).to.equal(
        status === 'Error' ? 'Stored server exception.' : 'The remaining job details are unavailable.'
      );
      expect(result.results.map((row) => row.state)).to.deep.equal(['SUCCEEDED', 'FAILED', 'UNKNOWN']);
      expect(result.results[0].coreResult?.outcome).to.equal('DELETED');
      expect(result.results[1].error?.code).to.equal('DELETE_ERROR');
      expect(result.results[2].error?.message).to.equal(result.jobError);
    });
  }

  it('polls Scheduled and Running snapshots until Complete using the original job ID', async () => {
    const { read, service } = setup();
    read.onFirstCall().resolves(snapshot({ status: 'Scheduled' }));
    read.onSecondCall().resolves(snapshot({ status: 'Running' }));
    read.onThirdCall().resolves(snapshot({ result: resultLines([ids[0], 'DELETED']) }));
    const result = await service.wait(plan(), jobId);
    expect(read.callCount).to.equal(3);
    for (const call of read.getCalls()) expect(call.args).to.deep.equal([connection, jobId]);
    expect(result.status).to.equal('Complete');
    expect(result.results[0].state).to.equal('SUCCEEDED');
  });

  it('stops on a read failure, preserves the last status and never submits or retries work', async () => {
    const { read, service } = setup();
    read.onFirstCall().resolves(snapshot({ status: 'Running' }));
    read.onSecondCall().rejects(new FlowVersionError('JOB_READ_FAILED', 'Cannot read the stored job.'));
    const result = await service.wait(plan(), jobId);
    expect(read.callCount).to.equal(2);
    expect(result).to.include({ status: 'Running', jobError: 'Cannot read the stored job.' });
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
  });

  it('accepts the same authenticated org in its exact 15-character representation', async () => {
    const shortOrgConnection = {
      getAuthInfoFields: () => ({ orgId: plan().orgId.slice(0, 15) }),
      getApiVersion: () => '69.0',
    } as unknown as Connection;
    const read = sandbox.stub().resolves(snapshot({ result: resultLines([ids[0], 'DELETED']) }));
    const service = new FlowVersionDeleteJobWaitService(shortOrgConnection, { read });
    const result = await service.wait(plan(), jobId);
    expect(read.calledOnce).to.equal(true);
    expect(result.results[0].state).to.equal('SUCCEEDED');
  });

  for (const [name, orgId] of [
    ['a different org', '00D000000000002EAA'],
    ['an org with an invalid 18-character checksum', '00D000000000001AAA'],
  ]) {
    it(`refuses ${name} before reading the job`, async () => {
      const wrongOrgConnection = {
        getAuthInfoFields: () => ({ orgId }),
        getApiVersion: () => '69.0',
      } as unknown as Connection;
      const read = sandbox.stub().rejects(new Error('No cross-org read.'));
      const service = new FlowVersionDeleteJobWaitService(wrongOrgConnection, { read });
      const result = await service.wait(plan(), jobId);
      expect(read.called).to.equal(false);
      expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
      expect(result.jobError).to.include('org changed');
    });
  }

  for (const field of ['org', 'api'] as const) {
    it(`rejects a ${field} change during a terminal read before accepting its deletion result`, async () => {
      let currentOrg = '00D000000000001EAA';
      let currentApi = '69.0';
      const mutableConnection = {
        getAuthInfoFields: () => ({ orgId: currentOrg }),
        getApiVersion: () => currentApi,
      } as unknown as Connection;
      const read = sandbox.stub().callsFake(async () => {
        if (field === 'org') currentOrg = '00D000000000002EAA';
        else currentApi = '70.0';
        return snapshot({ result: resultLines([ids[0], 'DELETED']) });
      });
      const service = new FlowVersionDeleteJobWaitService(mutableConnection, { read });
      const result = await service.wait(plan(), jobId);
      expect(read.calledOnce).to.equal(true);
      expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
      expect(result.jobError).to.include(field === 'org' ? 'org changed' : 'API version changed');
    });
  }

  it('honors a test-only wait budget without claiming the server job was cancelled', async () => {
    const read = sandbox.stub().rejects(new Error('No read after timeout.'));
    const service = new FlowVersionDeleteJobWaitService(connection, { read, waitTimeoutMs: 0 });
    const result = await service.wait(plan(), jobId);
    expect(result).to.include({ status: 'Scheduled', timedOut: true, interrupted: false });
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
    expect(read.called).to.equal(false);
    expect(result.warnings.join(' ')).to.include('server');
  });

  it('sends no read when interrupted before polling', async () => {
    const { read, service } = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await service.wait(plan(), jobId, controller.signal);
    expect(result).to.include({ status: 'Scheduled', interrupted: true, timedOut: false });
    expect(read.called).to.equal(false);
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
  });

  it('returns promptly when interrupted during an unresolved read without awaiting network completion', async () => {
    const controller = new AbortController();
    const read = sandbox.stub().callsFake(() => {
      setImmediate(() => controller.abort());
      return new Promise<FlowVersionJobReportSnapshot>(() => undefined);
    });
    const service = new FlowVersionDeleteJobWaitService(connection, { read });
    const result = await service.wait(plan(), jobId, controller.signal);
    expect(result).to.include({ status: 'Scheduled', interrupted: true, timedOut: false });
    expect(read.calledOnce).to.equal(true);
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
    expect(getEventListeners(controller.signal, 'abort')).to.have.lengthOf(0);
  });

  it('interrupts an active poll interval and removes the delay abort listener', async () => {
    const controller = new AbortController();
    const read = sandbox.stub().callsFake(async () => {
      setImmediate(() => controller.abort());
      return snapshot({ status: 'Running' });
    });
    const service = new FlowVersionDeleteJobWaitService(connection, { read, pollIntervalMs: 10_000 });
    expect(getEventListeners(controller.signal, 'abort')).to.have.lengthOf(0);
    const result = await service.wait(plan(), jobId, controller.signal);
    expect(result).to.include({ status: 'Running', interrupted: true, timedOut: false });
    expect(read.calledOnce).to.equal(true);
    expect(result.results.every((row) => row.state === 'UNKNOWN')).to.equal(true);
    expect(getEventListeners(controller.signal, 'abort')).to.have.lengthOf(0);
  });
});
