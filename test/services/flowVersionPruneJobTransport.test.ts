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

import { PassThrough } from 'node:stream';
import { expect } from 'chai';
import sinon from 'sinon';
import { Connection, type AuthInfo } from '@salesforce/core';
import { ConnectFlowVersionPruneJobClient, FlowVersionPruneJobRequestError } from '@salesforce/flow-node';

const jobId = '00000000-0000-4000-8000-000000000001';
const acknowledgement = { jobId, operation: 'PRUNE', status: 'Scheduled' };
type Reply = { statusCode: number; body: unknown };
type Request = { method: string; url: string; body?: string; headers?: Record<string, string> };

describe('async prune through the installed authenticated Connection', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const setup = async (replies: Reply[]) => {
    const connection = new Connection({
      authInfo: {
        getUsername: () => 'async-prune-unit@example.invalid',
        getFields: () => ({ orgId: '00D000000000001EAA' }),
      } as AuthInfo,
      connectionOptions: {
        instanceUrl: 'https://async-prune-unit.invalid',
        accessToken: 'unit-test-only-not-a-credential',
        version: '67.0',
      },
    });
    await connection.init();
    // eslint-disable-next-line no-underscore-dangle
    const request = sandbox.stub(connection._transport, 'httpRequest').callsFake(() => {
      const reply = replies.shift();
      if (!reply) throw new Error('Unexpected extra request');
      return Object.assign(
        Promise.resolve({
          statusCode: reply.statusCode,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(reply.body),
        }),
        { stream: () => new PassThrough() }
      );
    });
    return { client: new ConnectFlowVersionPruneJobClient(connection), request };
  };

  it('submits once using normal authentication and reads Connect status and explicit results', async () => {
    const result = 'DELETE 301000000000001 DELETED';
    const { client, request } = await setup([
      { statusCode: 201, body: acknowledgement },
      { statusCode: 200, body: { status: 'Scheduled', result: null } },
      { statusCode: 200, body: { status: 'Complete', result } },
    ]);
    expect(await client.submitPrune({ flowApiName: 'Invoice', keepLatest: 5, olderThanDays: 90 })).to.deep.equal(
      acknowledgement
    );
    expect((await client.getOperation(jobId)).status).to.equal('Scheduled');
    expect(await client.getOperation(jobId)).to.deep.equal({ jobId, status: 'Complete', result });
    const requests = request.getCalls().map((call) => call.args[0] as Request);
    expect(requests.map((item) => item.method)).to.deep.equal(['POST', 'GET', 'GET']);
    expect(requests[0].url).to.equal(
      'https://async-prune-unit.invalid/services/data/v67.0/connect/interaction/flow-versions/jobs'
    );
    expect(JSON.parse(requests[0].body!)).to.deep.equal({
      operation: 'PRUNE',
      flowApiName: 'Invoice',
      keepLatest: 5,
      olderThanDays: 90,
    });
    for (const item of requests.slice(1)) {
      expect(item.url).to.equal(`https://async-prune-unit.invalid/services/data/v67.0/xds/operation/${jobId}`);
      expect(
        Object.entries(item.headers ?? {}).find(([key]) => key.toLowerCase() === 'x-connect-filter-group')?.[1]
      ).to.equal('Big');
    }
    for (const call of request.getCalls()) {
      expect((call.args[0] as Request).headers?.Authorization).to.equal('Bearer unit-test-only-not-a-credential');
      expect(call.args[1]).to.include({ followRedirect: false });
      expect((call.args[1] as { retry: unknown }).retry).to.deep.equal({ methods: [], maxRetries: 0 });
    }
  });

  for (const failure of [
    {
      statusCode: 400,
      errorCode: 'JSON_PARSER_ERROR',
      message: 'Unrecognized field "flowVersionJob" at [line:1, column:20]',
    },
    {
      statusCode: 500,
      errorCode: 'UNKNOWN_EXCEPTION',
      message:
        'An unexpected error occurred. Please include this ErrorId if you contact support: 111111111-1 (222222222)',
    },
  ]) {
    it(`preserves a POST HTTP ${failure.statusCode} error-array response without retrying`, async () => {
      const { client, request } = await setup([
        { statusCode: failure.statusCode, body: [{ errorCode: failure.errorCode, message: failure.message }] },
      ]);
      let error: unknown;
      try {
        await client.submitPrune({ olderThanDays: 90 });
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(FlowVersionPruneJobRequestError);
      expect(error).to.include({
        requestSent: true,
        jobId: null,
        statusCode: failure.statusCode,
        code: failure.errorCode,
      });
      expect(request.calledOnce).to.equal(true);
      expect(JSON.parse((request.firstCall.args[0] as Request).body!)).to.deep.equal({
        operation: 'PRUNE',
        olderThanDays: 90,
      });
    });
  }

  it('preserves the acknowledged job ID after a status read fails without resubmitting', async () => {
    const { client, request } = await setup([
      { statusCode: 201, body: acknowledgement },
      { statusCode: 500, body: [{ errorCode: 'UNKNOWN_EXCEPTION', message: 'Request failed.' }] },
    ]);
    await client.submitPrune({ olderThanDays: 90 });
    let error: unknown;
    try {
      await client.getOperation(jobId);
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(FlowVersionPruneJobRequestError);
    expect(error).to.include({ jobId, requestSent: true, statusCode: 500 });
    expect(request.getCalls().map((call) => (call.args[0] as Request).method)).to.deep.equal(['POST', 'GET']);
  });

  it('treats a GET 404 error array as a failed status read and retains the known job ID', async () => {
    const { client, request } = await setup([
      { statusCode: 201, body: acknowledgement },
      { statusCode: 404, body: [{ errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' }] },
    ]);
    await client.submitPrune({ olderThanDays: 90 });
    let error: unknown;
    try {
      await client.getOperation(jobId);
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(FlowVersionPruneJobRequestError);
    expect(error).to.include({ jobId, requestSent: true, statusCode: 404, code: 'NOT_FOUND' });
    expect(request.getCalls().map((call) => (call.args[0] as Request).method)).to.deep.equal(['POST', 'GET']);
  });
});
