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
import type { Connection } from '@salesforce/core';
import {
  ConnectFlowVersionPruneJobClient,
  FlowVersionError,
  FlowVersionPruneJobRequestError,
} from '@salesforce/flow-node';
import {
  FlowVersionJobReportReadError,
  createFlowVersionJobReportLoader,
  loadFlowVersionJobReport,
  loadFlowVersionJobStatus,
} from '../../src/services/flowVersionJobReport.js';

const jobId = '08P000000000001';
const resultText = 'DELETE 301000000000001 DELETED';

describe('Flow version operation snapshot loader', () => {
  const sandbox = sinon.createSandbox();
  let connection: Connection;
  let request: sinon.SinonStub;
  let getOperation: sinon.SinonStub;

  beforeEach(() => {
    request = sandbox.stub().rejects(new Error('No BackgroundOperation read is supported by this poll contract.'));
    connection = { request, getApiVersion: () => '69.0' } as unknown as Connection;
    getOperation = sandbox.stub(ConnectFlowVersionPruneJobClient.prototype, 'getOperation');
  });
  afterEach(() => {
    expect(request.called).to.equal(false);
    sandbox.restore();
  });

  for (const status of ['Scheduled', 'Running'] as const) {
    it(`preserves ${status} without exposing partial version results or an invented error`, async () => {
      getOperation.resolves({ jobId, status, result: resultText, error: 'Not part of this representation' });
      expect(await loadFlowVersionJobReport(connection, jobId)).to.deep.equal({
        jobId,
        status,
        result: null,
        error: null,
      });
    });
  }

  for (const status of ['Complete', 'Error'] as const) {
    it(`preserves the explicit ${status} result text exactly`, async () => {
      getOperation.resolves({ jobId, status, result: resultText, error: 'Not a supported job error field' });
      expect(await loadFlowVersionJobReport(connection, jobId)).to.deep.equal({
        jobId,
        status,
        result: resultText,
        error: null,
      });
    });
    it(`preserves the ${status} Connect result without interpreting it as an sObject field`, async () => {
      getOperation.resolves({ jobId, status, result: 'MASKED' });
      expect(await loadFlowVersionJobReport(connection, jobId)).to.deep.equal({
        jobId,
        status,
        result: 'MASKED',
        error: null,
      });
    });
  }

  for (const result of [undefined, null, '', '  \r\n ']) {
    it(`reports an Error job with empty result ${String(result)} without inventing its cause`, async () => {
      getOperation.resolves({ jobId, status: 'Error', ...(result === undefined ? {} : { result }) });
      expect(await loadFlowVersionJobReport(connection, jobId)).to.deep.equal({
        jobId,
        status: 'Error',
        result: result ?? null,
        error: null,
      });
    });
    it(`preserves Complete but does not invent per-version outcomes from ${String(result)}`, async () => {
      getOperation.resolves({ jobId, status: 'Complete', ...(result === undefined ? {} : { result }) });
      expect(await loadFlowVersionJobReport(connection, jobId)).to.deep.equal({
        jobId,
        status: 'Complete',
        result: result ?? null,
        error: null,
      });
    });
  }

  it('keeps one SDK client across repeated polls for authenticated context consistency', async () => {
    getOperation.onFirstCall().resolves({ jobId, status: 'Running' });
    getOperation.onSecondCall().resolves({ jobId, status: 'Complete', result: resultText });
    const read = createFlowVersionJobReportLoader(connection);
    expect((await read(jobId)).status).to.equal('Running');
    expect((await read(jobId)).result).to.equal(resultText);
    expect(getOperation.firstCall.thisValue).to.equal(getOperation.secondCall.thisValue);
    expect(getOperation.args).to.deep.equal([[jobId], [jobId]]);
  });

  it('does not transform an SDK read failure into a final job status', async () => {
    const failure = new FlowVersionPruneJobRequestError('NOT_FOUND', 'Missing', jobId, true, 404);
    getOperation.rejects(failure);
    let caught: unknown;
    try {
      await loadFlowVersionJobReport(connection, jobId);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.equal(failure);
  });

  it('preserves a supplied read error code and its known snapshot', () => {
    const snapshot = { jobId, status: 'Complete' as const, result: resultText, error: null };
    const error = new FlowVersionJobReportReadError(new FlowVersionError('RESULT_UNAVAILABLE', 'No details'), snapshot);
    expect(error.code).to.equal('RESULT_UNAVAILABLE');
    expect(error.snapshot).to.equal(snapshot);
  });
});

describe('Flow version job status-only loader', () => {
  const sandbox = sinon.createSandbox();
  let connection: Connection;
  let request: sinon.SinonStub;
  let statusLookup: sinon.SinonStub;
  let detailLookup: sinon.SinonStub;

  beforeEach(() => {
    request = sandbox.stub().rejects(new Error('Must not query BackgroundOperation or Tooling.'));
    connection = { request, getApiVersion: () => '69.0' } as unknown as Connection;
    statusLookup = sandbox.stub(ConnectFlowVersionPruneJobClient.prototype, 'getOperationStatus');
    detailLookup = sandbox
      .stub(ConnectFlowVersionPruneJobClient.prototype, 'getOperation')
      .rejects(new Error('Must not read the detail representation.'));
  });

  afterEach(() => {
    expect(request.called || detailLookup.called).to.equal(false);
    sandbox.restore();
  });

  for (const status of ['Scheduled', 'Running', 'Complete', 'Error'] as const) {
    it(`loads exactly the ${status} job identity and status`, async () => {
      statusLookup.resolves({ jobId, status });
      expect(await loadFlowVersionJobStatus(connection, jobId)).to.deep.equal({ jobId, status });
      expect(statusLookup.calledOnceWithExactly(jobId)).to.equal(true);
    });
  }

  it('ignores result and error properties entirely', async () => {
    statusLookup.resolves(
      Object.defineProperties(
        { jobId, status: 'Complete' },
        {
          result: {
            enumerable: true,
            get: () => {
              throw new Error('Must not read result.');
            },
          },
          error: {
            enumerable: true,
            get: () => {
              throw new Error('Must not read error.');
            },
          },
        }
      )
    );
    expect(await loadFlowVersionJobStatus(connection, jobId)).to.deep.equal({ jobId, status: 'Complete' });
  });

  it('propagates the status read failure without constructing a completed report', async () => {
    const failure = new FlowVersionPruneJobRequestError('NOT_FOUND', 'Missing', jobId, true, 404);
    statusLookup.rejects(failure);
    let caught: unknown;
    try {
      await loadFlowVersionJobStatus(connection, jobId);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.equal(failure);
    expect(statusLookup.calledOnceWithExactly(jobId)).to.equal(true);
  });
});
