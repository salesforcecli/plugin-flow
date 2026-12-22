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
import {
  ConnectFlowVersionForceDeleteClient,
  FlowVersionForceDeleteRequestError,
  FlowVersionForceDeleteService,
} from '@salesforce/flow-node';

const privateDetail = 'unit-only-private-response-details';
const versionId = '301000000000001AAA';
const definitionId = '300000000000001AAA';
const operation = {
  flowVersionId: versionId,
  versionNumber: 1,
  dryRun: false,
  outcome: 'SUCCESS',
  blockers: [],
  interviewCount: 1,
  interviewCountsByStatus: [{ status: 'Paused', count: 1 }],
  runningInterviewCount: 0,
  orchestrationInterviewCount: 0,
  autosavedInterviewCount: 0,
  autosaveStatusRecordCount: 0,
  jobId: '08P000000000001',
  status: 'QUEUED',
};
const preview = { ...operation, dryRun: true, jobId: null, status: null };
const orgId = '00D000000000001EAA';
type Reply = { statusCode: number; body: string } | Error | undefined;
type NativeRequest = { method: string; url: string; body?: string; headers?: Record<string, string> };
type LoggerShape = { getRawLogger(): { debug(...values: unknown[]): unknown } };

// Native SDK parsing, request logging and session refresh; all HTTP responses are in-memory fixtures.
describe('C6 force deletion through the installed authenticated Connection', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const setup = async (
    replies: Reply[],
    apiVersion = '69.0'
  ): Promise<{
    connection: Connection;
    adapter: ConnectFlowVersionForceDeleteClient;
    request: sinon.SinonStub;
    originalLogger: LoggerShape;
    originalTransport: Connection['_transport'];
    debug: sinon.SinonSpy;
  }> => {
    const connection = new Connection({
      authInfo: {
        getUsername: () => 'c6-unit-only@example.invalid',
        getFields: () => ({ orgId }),
      } as AuthInfo,
      connectionOptions: {
        instanceUrl: 'https://flow-c6-unit-test.invalid',
        accessToken: 'unit-only-not-a-credential',
        version: apiVersion,
      },
    });
    await connection.init();
    const originalLogger = (connection as unknown as { logger: LoggerShape }).logger;
    const debug = sandbox.spy(originalLogger.getRawLogger(), 'debug');
    Object.assign(connection, { _logLevel: 'DEBUG' });
    // eslint-disable-next-line no-underscore-dangle
    const originalTransport = connection._transport;
    const request = sandbox.stub(originalTransport, 'httpRequest').callsFake(() => {
      if (replies.length === 0) throw new Error('Unexpected native HTTP request');
      const reply = replies.shift();
      const promise =
        reply instanceof Error
          ? Promise.reject(reply)
          : Promise.resolve(
              reply === undefined
                ? undefined
                : { statusCode: reply.statusCode, body: reply.body, headers: { 'content-type': 'application/json' } }
            );
      return Object.assign(promise, { stream: () => new PassThrough() }) as unknown as ReturnType<
        typeof originalTransport.httpRequest
      >;
    });
    return {
      connection,
      originalLogger,
      originalTransport,
      request,
      debug,
      adapter: new ConnectFlowVersionForceDeleteClient(connection),
    };
  };

  const caught = async (requestPromise: Promise<unknown>): Promise<FlowVersionForceDeleteRequestError> => {
    let failure: unknown;
    try {
      await requestPromise;
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FlowVersionForceDeleteRequestError);
    return failure as FlowVersionForceDeleteRequestError;
  };

  it('uses native HTTP 201 and the exact queue request body without logging or mutating shared state', async () => {
    const f = await setup([{ statusCode: 201, body: JSON.stringify(operation) }]);
    const result = await f.adapter.executeVersion({ versionId });
    expect(result).to.deep.equal(operation);
    expect(f.request.calledOnce).to.equal(true);
    const native = f.request.firstCall.args[0] as NativeRequest;
    expect(native.method).to.equal('POST');
    expect(native.url).to.equal(
      'https://flow-c6-unit-test.invalid/services/data/v69.0/connect/interaction/flow-versions/force-delete'
    );
    expect(JSON.parse(native.body ?? '') as object).to.deep.equal({ flowVersionId: versionId, dryRun: false });
    expect(native.headers?.Authorization).to.equal('Bearer unit-only-not-a-credential');
    expect(native.headers?.['user-agent']).to.include('sfdx toolbelt');
    expect(native.headers?.['content-type']).to.equal('application/json');
    const options = f.request.firstCall.args[1] as { retry: unknown; followRedirect: boolean };
    expect(options.retry).to.deep.equal({ methods: [], maxRetries: 0 });
    expect(options.followRedirect).to.equal(false);
    expect(f.debug.called).to.equal(false);
    expect((f.connection as unknown as { logger: LoggerShape }).logger).to.equal(f.originalLogger);
    // eslint-disable-next-line no-underscore-dangle
    expect(f.connection._transport).to.equal(f.originalTransport);
    // eslint-disable-next-line no-underscore-dangle
    expect((f.connection as unknown as { _logLevel: string })._logLevel).to.equal('DEBUG');
  });

  it('uses the same endpoint with dryRun true and keeps preview counts out of raw SDK logging', async () => {
    const f = await setup([{ statusCode: 201, body: JSON.stringify(preview) }]);
    const response = await f.adapter.previewVersion({ versionId });
    expect(response).to.deep.equal(preview);
    expect(f.debug.called).to.equal(false);
    const body = JSON.parse((f.request.firstCall.args[0] as NativeRequest).body ?? '') as object;
    expect(body).to.deep.equal({
      flowVersionId: versionId,
      dryRun: true,
    });
  });

  it('does not expose private details echoed by native HTTP 400 in message, stack, cause or serialized error', async () => {
    const f = await setup([
      { statusCode: 400, body: JSON.stringify([{ errorCode: 'BAD_REQUEST', message: privateDetail }]) },
    ]);
    const error = await caught(f.adapter.executeVersion({ versionId }));
    expect(error.statusCode).to.equal(400);
    expect(error.outcomeConfirmed).to.equal(true);
    expect(error.requestSent).to.equal(true);
    expect(error.message).not.to.include(privateDetail);
    expect(error.stack).not.to.include(privateDetail);
    expect(JSON.stringify(error)).not.to.include(privateDetail);
    expect(Object.hasOwn(error, 'cause')).to.equal(false);
    expect(f.debug.called).to.equal(false);
    expect(f.request.calledOnce).to.equal(true);
  });

  for (const statusCode of [408, 429, 503]) {
    it(`keeps native HTTP ${statusCode} uncertain and does not retry the mutation`, async () => {
      const f = await setup([
        { statusCode, body: JSON.stringify([{ errorCode: 'BAD_REQUEST', message: privateDetail }]) },
      ]);
      const error = await caught(f.adapter.executeVersion({ versionId }));
      expect(error.outcomeConfirmed).to.equal(false);
      expect(error.statusCode).to.equal(statusCode);
      expect(error.message).not.to.include(privateDetail);
      expect(f.request.calledOnce).to.equal(true);
    });
  }

  it('preserves native 401 refresh for read-only preview and the original authenticated state', async () => {
    const f = await setup([
      { statusCode: 401, body: JSON.stringify([{ errorCode: 'INVALID_SESSION_ID', message: 'Expired.' }]) },
      { statusCode: 201, body: JSON.stringify(preview) },
    ]);
    const refresh = sandbox.stub().callsFake(async (): Promise<void> => {
      f.connection.accessToken = 'unit-only-refreshed-session';
    });
    Object.assign(f.connection, {
      _refreshDelegate: { isRefreshing: () => false, refresh, waitRefresh: async () => undefined },
    });
    expect(await f.adapter.previewVersion({ versionId })).to.deep.equal(preview);
    expect(refresh.calledOnce).to.equal(true);
    expect(f.request.callCount).to.equal(2);
    expect((f.request.secondCall.args[0] as NativeRequest).headers?.Authorization).to.equal(
      'Bearer unit-only-refreshed-session'
    );
    expect(f.connection.accessToken).to.equal('unit-only-refreshed-session');
    expect(f.debug.called).to.equal(false);
    for (const call of f.request.getCalls())
      expect((call.args[1] as { retry: unknown }).retry).to.deep.equal({ methods: [], maxRetries: 0 });
  });

  it('blocks native force-delete resubmission after session refresh and preserves the first status', async () => {
    const f = await setup([
      { statusCode: 401, body: JSON.stringify([{ errorCode: 'INVALID_SESSION_ID', message: 'Expired.' }]) },
      new Error(`Connection lost ${privateDetail}`),
    ]);
    Object.assign(f.connection, {
      _refreshDelegate: {
        isRefreshing: () => false,
        refresh: async () => undefined,
        waitRefresh: async () => undefined,
      },
    });
    const error = await caught(f.adapter.executeVersion({ versionId }));
    expect(error.code).to.equal('FORCE_DELETE_RESUBMISSION_BLOCKED');
    expect(error.statusCode).to.equal(401);
    expect(error.outcomeConfirmed).to.equal(false);
    expect(error.requestSent).to.equal(true);
    expect(error.message).not.to.include(privateDetail);
    expect(f.request.calledOnce).to.equal(true);
    expect(JSON.parse((f.request.firstCall.args[0] as NativeRequest).body ?? '')).to.deep.equal({
      flowVersionId: versionId,
      dryRun: false,
    });
    expect(f.debug.called).to.equal(false);
  });

  it('does not leak raw HTML or network messages through native logger output', async () => {
    const log = sandbox.spy(console, 'log');
    const warn = sandbox.spy(console, 'warn');
    const errorLog = sandbox.spy(console, 'error');
    const f = await setup([{ statusCode: 502, body: `<html>${privateDetail}</html>` }]);
    const error = await caught(f.adapter.executeVersion({ versionId }));
    expect(error.outcomeConfirmed).to.equal(false);
    for (const spy of [log, warn, errorLog, f.debug]) expect(JSON.stringify(spy.args)).not.to.include(privateDetail);
    expect(error.message).not.to.include(privateDetail);
  });

  it('requires an observed native HTTP 201, not only a plausible acknowledgement body', async () => {
    const f = await setup([{ statusCode: 200, body: JSON.stringify(operation) }]);
    const error = await caught(f.adapter.executeVersion({ versionId }));
    expect(error.outcomeConfirmed).to.equal(false);
    expect(error.statusCode).to.equal(200);
  });

  it('handles an absent native response without a detached unhandled rejection', async () => {
    const f = await setup([undefined]);
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      const error = await caught(f.adapter.executeVersion({ versionId }));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(error.outcomeConfirmed).to.equal(false);
      expect(error.statusCode).to.equal(null);
      expect(unhandled).to.deep.equal([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });
  const prepareService = async (
    replies: Reply[]
  ): Promise<{
    service: FlowVersionForceDeleteService;
    request: sinon.SinonStub;
  }> => {
    const f = await setup(replies);
    sandbox.stub(f.adapter, 'inventory').resolves({
      definitionId,
      flowName: 'Unit_Flow',
      namespace: null,
      versions: [
        { definitionId, versionId, flowName: 'Unit_Flow', namespace: null, versionNumber: 1, status: 'Draft' },
        {
          definitionId,
          versionId: '301xx000003Ga9DAAS',
          flowName: 'Unit_Flow',
          namespace: null,
          versionNumber: 2,
          status: 'Draft',
        },
      ],
    });
    return { service: new FlowVersionForceDeleteService(f.adapter), request: f.request };
  };

  for (const status of ['QUEUED', 'IN_PROGRESS']) {
    it(`returns the ${status} job after one execution POST without a continuation or poll`, async () => {
      const acknowledged = { ...operation, status };
      const f = await prepareService([
        { statusCode: 201, body: JSON.stringify(preview) },
        { statusCode: 201, body: JSON.stringify(acknowledged) },
      ]);
      const plan = await f.service.preview({ flowName: 'Unit_Flow', versionNumber: 1 });
      const result = await f.service.execute(plan);
      expect(result.state).to.equal(status);
      expect(result.status).to.equal(status);
      expect(result.jobId).to.equal(operation.jobId);
      expect(result.targetDeleted).to.equal(null);
      expect(result.response).to.deep.equal(acknowledged);
      expect(f.request.callCount).to.equal(2);
      const requests = f.request.getCalls().map((call) => call.args[0] as NativeRequest);
      expect(requests.map((request) => request.url)).to.deep.equal([
        'https://flow-c6-unit-test.invalid/services/data/v69.0/connect/interaction/flow-versions/force-delete',
        'https://flow-c6-unit-test.invalid/services/data/v69.0/connect/interaction/flow-versions/force-delete',
      ]);
      expect(requests.map((request) => JSON.parse(request.body ?? '') as unknown)).to.deep.equal([
        { flowVersionId: versionId, dryRun: true },
        { flowVersionId: versionId, dryRun: false },
      ]);
    });
  }

  it('stops after an execution HTTP error without retrying, polling or changing version', async () => {
    const f = await prepareService([
      { statusCode: 201, body: JSON.stringify(preview) },
      { statusCode: 503, body: JSON.stringify([{ errorCode: 'SERVER_UNAVAILABLE', message: privateDetail }]) },
    ]);
    const plan = await f.service.preview({ flowName: 'Unit_Flow', versionNumber: 1 });
    const result = await f.service.execute(plan);
    expect(result.state).to.equal('UNKNOWN');
    expect(result.targetDeleted).to.equal(null);
    expect(result.jobId).to.equal(null);
    expect(result.error?.message).to.include('503').and.not.to.include(privateDetail);
    expect(f.request.callCount).to.equal(2);
  });

  it('preserves blockers returned after preview and queues no replacement request', async () => {
    const blocked = {
      ...operation,
      outcome: 'BLOCKED',
      blockers: [
        { code: 'INTERVIEW_RUNNING', message: 'An interview started running.' },
        { code: 'ORCHESTRATION_IN_PROGRESS', message: 'An orchestration is still in progress.' },
      ],
      interviewCount: 2,
      interviewCountsByStatus: [
        { status: 'Paused', count: 1 },
        { status: 'Running', count: 1 },
      ],
      runningInterviewCount: 1,
      orchestrationInterviewCount: 1,
      jobId: null,
      status: null,
    };
    const f = await prepareService([
      { statusCode: 201, body: JSON.stringify(preview) },
      { statusCode: 201, body: JSON.stringify(blocked) },
    ]);
    const plan = await f.service.preview({ flowName: 'Unit_Flow', versionNumber: 1 });
    const result = await f.service.execute(plan);
    expect(result.state).to.equal('BLOCKED');
    expect(result.response?.blockers).to.deep.equal(blocked.blockers);
    expect(result.jobId).to.equal(null);
    expect(f.request.callCount).to.equal(2);
  });

  it('requires permission on preview and does not attempt execution after HTTP 403', async () => {
    const f = await prepareService([
      {
        statusCode: 403,
        body: JSON.stringify([
          {
            errorCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
            message: 'Force Delete Flow Versions permission is required.',
          },
        ]),
      },
    ]);
    let failure: unknown;
    try {
      await f.service.preview({ flowName: 'Unit_Flow', versionNumber: 1 });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('403');
    expect(f.request.calledOnce).to.equal(true);
    expect(JSON.parse((f.request.firstCall.args[0] as NativeRequest).body ?? '')).to.deep.equal({
      flowVersionId: versionId,
      dryRun: true,
    });
  });

  it('rejects an older selected API version without making an HTTP request', async () => {
    const f = await setup([], '68.0');
    let failure: unknown;
    try {
      await f.adapter.previewVersion({ versionId });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('69.0 or later');
    expect(f.request.called).to.equal(false);
  });
});
