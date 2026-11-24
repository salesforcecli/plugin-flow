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
import { Connection, Org, type AuthInfo, type SfError } from '@salesforce/core';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import FlowVersionDelete from '../../../../src/commands/flow/version/delete.js';
import { ConfirmationPrompt } from '../../../../src/ux/confirmation.js';

const jobId = '00000000-0000-4000-8000-000000000001';
const ids = ['301000000000001AAA', '301000000000002AAA'];
const instance = 'https://normal-delete-unit.invalid';
const acknowledgement = { jobId, operation: 'BULK_DELETE', status: 'Scheduled' };
type NativeRequest = { method: string; url: string; body?: string };
type Reply = { statusCode: number; body: unknown };
const listPage = {
  contractVersion: '1',
  versionLimit: 200,
  returnedVersionCount: 2,
  candidateVersionCount: 2,
  listTruncated: false,
  nextOffset: null,
  flows: [
    {
      definitionId: '300000000000001',
      apiName: 'Invoice',
      label: 'Invoice',
      versionCount: 2,
      limitPercent: 1,
      versions: ids.map((versionId, index) => ({
        versionId: versionId.slice(0, 15),
        versionNumber: index + 1,
        versionName: 'A Flow version',
        status: 'Draft',
        createdDate: '2026-01-01T00:00:00Z',
        lastModifiedDate: '2026-02-01T00:00:00Z',
        ageDays: 300,
        createdById: '005000000000001',
        createdByName: 'Author',
        referenceCount: null,
        pausedInterviewCount: 0,
        failedInterviewCount: 0,
        savedInterviewCount: index === 0 ? 0 : 7,
        deletable: index === 0,
        outcome: index === 0 ? 'PASS' : 'BLOCKED',
        reasonCode: index === 0 ? null : 'HAS_INTERVIEWS',
        message: index === 0 ? null : 'Saved interviews remain.',
      })),
    },
  ],
};

// Exercise the CLI and installed native transport, without org access.
describe('normal delete CLI through separate synchronous and asynchronous transports', () => {
  const sandbox = sinon.createSandbox();
  const args = ['--target-org', 'source', '--api-version', '69.0', '--flow', 'Invoice', '--versions', '1-2'];
  let originalExitCode: typeof process.exitCode;
  let originalInputTTY: PropertyDescriptor | undefined;
  let originalOutputTTY: PropertyDescriptor | undefined;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let originalSignalListeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    originalInputTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    originalOutputTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    originalSignalListeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
    stubSfCommandUx(sandbox);
  });
  afterEach(() => {
    sandbox.restore();
    process.exitCode = originalExitCode;
    if (originalInputTTY) Object.defineProperty(process.stdin, 'isTTY', originalInputTTY);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (originalOutputTTY) Object.defineProperty(process.stdout, 'isTTY', originalOutputTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!originalSignalListeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
  });
  const setup = async (following: Reply[], apiVersion = '69.0', mode: 'sync' | 'async' = 'sync') => {
    const connection = new Connection({
      authInfo: {
        getUsername: () => 'normal-unit@example.invalid',
        getFields: () => ({ orgId: '00D000000000001EAA' }),
      } as AuthInfo,
      connectionOptions: { instanceUrl: instance, accessToken: 'unit-only-not-a-credential', version: apiVersion },
    });
    await connection.init();
    const replies: Reply[] = [{ statusCode: 201, body: listPage }, ...following];
    // eslint-disable-next-line no-underscore-dangle
    const request = sandbox.stub(connection._transport, 'httpRequest').callsFake((native) => {
      const supplied = native as NativeRequest;
      if (supplied.url.includes('/deletion-assessment')) throw new Error('Dry run uses C1 list only.');
      if (mode === 'sync' && /\/(?:jobs|operation)(?:\/|$|\?)/.test(supplied.url))
        throw new Error('Synchronous deletion must not submit or poll a job.');
      if (mode === 'async' && /\/flow-versions\/delete(?:$|\?)/.test(supplied.url))
        throw new Error('Asynchronous deletion must not call the synchronous endpoint.');
      const reply = replies.shift();
      if (!reply) throw new Error('Unexpected extra HTTP request.');
      return Object.assign(
        Promise.resolve({
          statusCode: reply.statusCode,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(reply.body),
        }),
        { stream: () => new PassThrough() }
      );
    });
    const tooling = sandbox.stub(connection.tooling, 'query').rejects(new Error('No Tooling API.'));
    sandbox.stub(Org, 'create').resolves({
      getConnection: () => connection,
      getUsername: () => 'normal-unit@example.invalid',
    } as unknown as Org);
    return { request, tooling };
  };
  const requests = (request: sinon.SinonStub): NativeRequest[] =>
    request.getCalls().map((call) => call.args[0] as NativeRequest);

  const deleted = (versionId: string) => ({
    versionId,
    status: 'DELETED',
    reason: null,
    message: null,
  });
  const response = (results: unknown[] = ids.map(deleted)) => ({ results });

  it('requires API 69 for --async before reading the list', async () => {
    const { request, tooling } = await setup([], '68.0', 'async');
    let failure: unknown;
    try {
      await FlowVersionDelete.run([...args, '--async', '--dry-run', '--json']);
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as SfError).exitCode).to.equal(2);
    expect((failure as Error).message).to.include('69.0');
    expect(request.called || tooling.called).to.equal(false);
  });

  it('does not impose the jobs API floor on a supported synchronous list preview', async () => {
    const { request, tooling } = await setup([], '68.0');
    const report = await FlowVersionDelete.run([...args, '--dry-run', '--json']);
    expect(report.dryRun).to.equal(true);
    expect(request.calledOnce).to.equal(true);
    expect(requests(request)[0].url).to.equal(`${instance}/services/data/v68.0/connect/interaction/flow-versions/list`);
    expect(tooling.called).to.equal(false);
  });

  for (const statusCode of [200, 201]) {
    it(`lists and directly posts every matched ID once on HTTP ${statusCode} without submitting or polling a job`, async () => {
      const { request, tooling } = await setup([{ statusCode, body: response() }]);
      const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
      if ('mode' in report) throw new Error('Expected a synchronous normal result.');
      expect(report).not.to.have.any.keys('jobId', 'jobStatus', 'status', 'jobError', 'versions');
      expect(report.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'succeeded']);
      expect(report.summary.succeeded).to.equal(2);
      const calls = requests(request);
      expect(calls.map((call) => call.method)).to.deep.equal(['POST', 'POST']);
      expect(calls[0].url).to.equal(`${instance}/services/data/v69.0/connect/interaction/flow-versions/list`);
      expect(calls[1].url).to.equal(`${instance}/services/data/v69.0/connect/interaction/flow-versions/delete`);
      // Include the second version even though the preceding list marked it blocked.
      expect(JSON.parse(calls[1].body!)).to.deep.equal({ versionIds: ids });
      expect(tooling.called).to.equal(false);
      expect(process.exitCode).to.equal(0);
    });
  }

  it('returns --async acknowledgement after one list and one jobs POST without polling or synchronous deletion', async () => {
    const { request, tooling } = await setup([{ statusCode: 201, body: acknowledgement }], '69.0', 'async');
    const report = await FlowVersionDelete.run([...args, '--async', '--no-prompt', '--json']);
    expect(report).to.include({ mode: 'ASYNC_DELETE', jobId, status: 'Scheduled', outcome: 'queued' });
    const calls = requests(request);
    expect(calls.map((call) => call.method)).to.deep.equal(['POST', 'POST']);
    expect(calls[1].url).to.equal(`${instance}/services/data/v69.0/connect/interaction/flow-versions/jobs`);
    expect(JSON.parse(calls[1].body!)).to.deep.equal({ operation: 'BULK_DELETE', versionIds: ids });
    expect(tooling.called).to.equal(false);
  });

  for (const mode of [[], ['--async']]) {
    it(`uses only C1 list for dry run ${mode.join(' ')}`, async () => {
      const { request, tooling } = await setup([]);
      const report = await FlowVersionDelete.run([...args, ...mode, '--dry-run', '--no-prompt', '--json']);
      expect(report.dryRun).to.equal(true);
      expect(request.calledOnce).to.equal(true);
      expect(tooling.called).to.equal(false);
      const preview = 'preview' in report ? report.preview : report;
      expect(preview.results[1]).to.include({ deletable: false, reasonCode: 'HAS_INTERVIEWS', savedInterviewCount: 7 });
      expect(preview.results[1].blockingReasons?.[0]).to.include({ code: 'INTERVIEWS', count: 7 });
    });
  }

  it('preserves the synchronous blocked reason beside a deleted version', async () => {
    const blocked = {
      versionId: ids[1],
      status: 'BLOCKED',
      reason: 'HAS_INTERVIEWS',
      message: 'Saved interviews remain.',
    };
    const { request } = await setup([{ statusCode: 201, body: response([deleted(ids[0]), blocked]) }]);
    const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'blocked']);
    expect(report.results[1].blockingReasons?.[0]).to.include({
      code: 'INTERVIEWS',
      message: 'Saved interviews remain.',
    });
    expect(request.callCount).to.equal(2);
    expect(process.exitCode).to.equal(68);
  });

  it('keeps synchronous platform errors and their full messages visible', async () => {
    const reason = 'The selected version could not be deleted because a platform validation failed.';
    const failed = { versionId: ids[1], status: 'FAILED', reason: 'DELETE_ERROR', message: reason };
    const { request } = await setup([{ statusCode: 201, body: response([deleted(ids[0]), failed]) }]);
    const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results[1]).to.include({ outcome: 'failed', error: reason });
    expect(report.summary).to.include({ succeeded: 1, failed: 1 });
    expect(request.callCount).to.equal(2);
    expect(process.exitCode).to.equal(68);
  });

  it('reports a synchronous NOT_FOUND failure independently from a deleted sibling', async () => {
    const failed = { versionId: ids[1], status: 'FAILED', reason: 'NOT_FOUND', message: null };
    const { request } = await setup([{ statusCode: 201, body: response([deleted(ids[0]), failed]) }]);
    const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'failed']);
    expect(report.results[1].error).to.equal('NOT_FOUND');
    expect(report.summary).to.include({ succeeded: 1, failed: 1 });
    expect(request.callCount).to.equal(2);
    expect(process.exitCode).to.equal(68);
  });

  it('retains missing version numbers without substituting another ID or queueing a job', async () => {
    const { request } = await setup([{ statusCode: 201, body: response() }]);
    const selection = args.slice(0, -1).concat('1-3');
    const report = await FlowVersionDelete.run([...selection, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'succeeded', 'failed']);
    expect(report.results[2].error).to.include('does not exist');
    const body = JSON.parse(requests(request)[1].body!) as { versionIds: string[] };
    expect(body.versionIds).to.deep.equal(ids);
    expect(request.callCount).to.equal(2);
    expect(process.exitCode).to.equal(68);
  });

  it('does not send a mutation or prompt when every selected version is missing', async () => {
    const { request, tooling } = await setup([]);
    const confirm = sandbox
      .stub(ConfirmationPrompt.prototype, 'confirm')
      .rejects(new Error('A wholly missing selection must stop before confirmation.'));
    const selection = args.slice(0, -1).concat('3');
    const report = await FlowVersionDelete.run([...selection, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results).to.deep.equal([
      { versionNumber: 3, error: 'Version 3 does not exist in the selected Flow definition.' },
    ]);
    expect(report.results[0]).not.to.have.property('outcome');
    expect(report.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 1, unconfirmed: 0 });
    expect(request.calledOnce).to.equal(true);
    expect(requests(request)[0]).to.include({
      method: 'POST',
      url: `${instance}/services/data/v69.0/connect/interaction/flow-versions/list`,
    });
    expect(confirm.called || tooling.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  for (const statusCode of [400, 403, 404, 503]) {
    it(`never queues a fallback job or retries when the synchronous endpoint returns HTTP ${statusCode}`, async () => {
      const { request } = await setup([
        {
          statusCode,
          body: [
            { errorCode: statusCode === 400 ? 'BAD_REQUEST' : 'REQUEST_FAILED', message: 'Deletion request rejected.' },
          ],
        },
      ]);
      const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
      if ('mode' in report) throw new Error('Expected synchronous results.');
      expect(report.summary.succeeded).to.equal(0);
      expect(requests(request).map((call) => call.method)).to.deep.equal(['POST', 'POST']);
      expect(report).not.to.have.property('jobId');
      expect(process.exitCode).to.equal(1);
    });
  }

  it('keeps malformed synchronous acknowledgements unconfirmed without a retry or job fallback', async () => {
    const { request } = await setup([{ statusCode: 201, body: response([deleted(ids[0])]) }]);
    const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results.map((row) => row.outcome)).to.deep.equal(['unconfirmed', 'unconfirmed']);
    expect(request.callCount).to.equal(2);
    expect(report).not.to.have.property('jobId');
    expect(process.exitCode).to.equal(1);
  });

  it('does not treat an HTTP 202 acknowledgement as completed synchronous deletion', async () => {
    const { request } = await setup([{ statusCode: 202, body: response() }]);
    const report = await FlowVersionDelete.run([...args, '--no-prompt', '--json']);
    if ('mode' in report) throw new Error('Expected synchronous results.');
    expect(report.results.map((row) => row.outcome)).to.deep.equal(['unconfirmed', 'unconfirmed']);
    expect(request.callCount).to.equal(2);
    expect(report).not.to.have.property('jobId');
    expect(process.exitCode).to.equal(1);
  });
});
