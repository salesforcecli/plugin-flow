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

import { rejects } from 'node:assert/strict';
import { Org } from '@salesforce/core';
import { FlowDeleteError, FlowDeleteService, type FlowDeleteResult } from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { expect } from 'chai';
import sinon from 'sinon';
import FlowDelete from '../../../src/commands/flow/delete.js';
import { ConfirmationPrompt } from '../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../src/ux/confirmationTimeout.js';

describe('flow delete command', () => {
  const sandbox = sinon.createSandbox();
  const flow = 'Old_Lead_Router';
  const args = ['--target-org', 'qa', '--flow', flow];
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  const restoreTTY: Array<() => void> = [];
  let listeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  let exitCode: typeof process.exitCode;
  let ux: ReturnType<typeof stubSfCommandUx>;
  let confirm: sinon.SinonStub;
  let createOrg: sinon.SinonStub;
  let getConnection: sinon.SinonStub;
  let remove: sinon.SinonStub;
  let submit: sinon.SinonStub;
  let versionCount: number;

  const terminal = (stdin: boolean, stdout: boolean): void => {
    for (const [stream, value] of [
      [process.stdin, stdin],
      [process.stdout, stdout],
    ] as const) {
      const original = Object.getOwnPropertyDescriptor(stream, 'isTTY');
      Object.defineProperty(stream, 'isTTY', { configurable: true, value });
      restoreTTY.push(() => {
        if (original) Object.defineProperty(stream, 'isTTY', original);
        else Reflect.deleteProperty(stream, 'isTTY');
      });
    }
  };

  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    listeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    ux = stubSfCommandUx(sandbox);
    confirm = sandbox.stub(ConfirmationPrompt.prototype, 'confirm').resolves(false);
    getConnection = sandbox.stub().returns({ getApiVersion: () => '69.0' });
    createOrg = sandbox.stub(Org, 'create');
    createOrg.resolves({ getConnection, getUsername: () => 'test@example.com' });
    versionCount = 3;
    submit = sandbox.stub().callsFake((): FlowDeleteResult => ({ flow, versionsDeleted: versionCount }));
    remove = sandbox.stub(FlowDeleteService.prototype, 'delete').callsFake(async (_name, approve) => {
      if (!(await approve({ flow, versionCount }))) throw new FlowDeleteError('DELETE_CANCELED', 'Canceled.');
      return submit() as FlowDeleteResult;
    });
  });

  afterEach(() => {
    sandbox.restore();
    process.exitCode = exitCode;
    for (const restore of restoreTTY.splice(0)) restore();
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!listeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
  });

  for (const [count, label] of [
    [1, '1 version'],
    [3, '3 versions'],
  ] as const) {
    it(`confirms the exact flow, org and ${label} before deleting`, async () => {
      terminal(true, true);
      versionCount = count;
      confirm.resolves(true);
      await FlowDelete.run([...args]);
      expect(confirm.calledOnce).to.equal(true);
      expect(confirm.firstCall.args[0]).to.include({ defaultAnswer: false, ms: 60_000 });
      const scope = new RegExp(`${flow}.*${label}\\b.*test@example\\.com`);
      expect(confirm.firstCall.args[0])
        .to.have.property('message')
        .that.matches(scope)
        .and.matches(/can't be undone/i);
      sinon.assert.callOrder(confirm, submit);
      expect(ux.log.args.flat().join(' ')).to.match(scope);
    });
  }

  it('identifies the org by ID when there is no username for the prompt', async () => {
    terminal(true, true);
    const orgId = '00D000000000001EAA';
    const org = { getConnection, getUsername: () => undefined, getOrgId: () => orgId };
    createOrg.resolves(org);
    await rejects(FlowDelete.run([...args]), { exitCode: 1 });
    expect(confirm.firstCall.args[0]).to.have.property('message').that.includes(orgId);
    expect(submit.called).to.equal(false);
  });

  it('uses the requested API version and emits only the committed result in JSON mode', async () => {
    terminal(false, false);
    await FlowDelete.run([...args, '--api-version', '69.0', '-p', '--json']);
    expect(getConnection.calledWithExactly('69.0')).to.equal(true);
    expect(remove.calledOnceWithExactly(flow, sinon.match.func)).to.equal(true);
    expect(submit.calledOnce).to.equal(true);
    expect(
      ux.logJson.calledOnceWithExactly({ status: 0, result: { flow, versionsDeleted: 3 }, warnings: [] })
    ).to.equal(true);
    expect(confirm.called || ux.log.called || ux.table.called || ux.logToStderr.called).to.equal(false);
  });

  for (const [mode, stdin, stdout] of [
    ['JSON', true, true],
    ['redirected input', false, true],
    ['redirected output', true, false],
  ] as const) {
    it(`requires --no-prompt with ${mode} before invoking the SDK`, async () => {
      terminal(stdin, stdout);
      await rejects(FlowDelete.run(mode === 'JSON' ? [...args, '--json'] : [...args]), {
        exitCode: 2,
        message: /ask for confirmation/,
      });
      expect(remove.called || confirm.called).to.equal(false);
    });
  }

  for (const [reason, flags] of Object.entries({
    'a missing flow name': ['-o', 'qa'],
    'a version selector': [...args, '--version-number', '2'],
    'forced deletion': [...args, '--force'],
  })) {
    it(`rejects ${reason} before calling the SDK`, async () => {
      await rejects(FlowDelete.run([...flags, '--no-prompt', '--json']), { exitCode: 2 });
      expect(remove.called || confirm.called).to.equal(false);
    });
  }

  for (const code of [1, 69]) {
    it(`makes no submission when confirmation ${code === 1 ? 'is declined or canceled' : 'times out'}`, async () => {
      terminal(true, true);
      if (code === 69) confirm.rejects(new ConfirmationTimeoutError());
      await rejects(FlowDelete.run([...args]), { exitCode: code });
      expect(confirm.calledOnce).to.equal(true);
      expect(submit.called || ux.log.called).to.equal(false);
    });
  }

  for (const [code, status, hint] of [
    ['FLOW_ACTIVE', 1, /Deactivate.*12/i],
    ['FLOW_NOT_FOUND', 1, /sf flow list/],
    ['DELETE_UNCONFIRMED', 1, /sf flow display.*--flow Old_Lead_Router/],
    ['INVALID_FLOW_NAME', 2, undefined],
    ['UNSUPPORTED_API_VERSION', 2, undefined],
    ['DELETE_REJECTED', 1, undefined],
  ] as const) {
    it(`reports ${code} without a result or retry`, async () => {
      remove.rejects(new FlowDeleteError(code, 'Unable to delete.', code === 'FLOW_ACTIVE' ? 12 : undefined));
      await rejects(FlowDelete.run([...args, '--no-prompt', '--json']), { exitCode: status });
      expect(remove.calledOnce).to.equal(true);
      expect(ux.logJson.calledOnce).to.equal(true);
      const error = ux.logJson.firstCall.args[0];
      expect(error).to.include({ name: code, status });
      expect((error as { result?: unknown }).result).to.equal(undefined);
      if (hint) expect(JSON.stringify(error)).to.match(hint);
      if (code === 'FLOW_ACTIVE') expect(error).to.have.property('message').that.includes('test@example.com');
    });
  }

  it('keeps terminal control sequences out of a deletion refusal', async () => {
    remove.rejects(new FlowDeleteError('DELETE_REJECTED', 'In use\u001b[2J\nby a subflow.'));
    await rejects(FlowDelete.run([...args, '--no-prompt']), { exitCode: 1, message: 'In use by a subflow.' });
    expect(ux.log.called).to.equal(false);
  });

  it('identifies the target on an uncertain outcome without echoing server diagnostics', async () => {
    remove.rejects(new FlowDeleteError('DELETE_UNCONFIRMED', 'private server details'));
    await rejects(FlowDelete.run([...args, '--no-prompt', '--json']), { exitCode: 1 });
    const output = JSON.stringify(ux.logJson.args);
    expect(output).to.include(flow).and.include('test@example.com').and.include("didn't retry");
    expect(output).not.to.include('private server details');
  });

  it('keeps connection diagnostics private and never starts a delete when setup fails', async () => {
    getConnection.throws(new Error('private connection details'));
    await rejects(FlowDelete.run([...args, '--no-prompt', '--json']), { exitCode: 1 });
    expect(remove.called).to.equal(false);
    expect(JSON.stringify(ux.logJson.args)).not.to.include('private connection');
  });

  it('does not echo sensitive transport details', async () => {
    remove.rejects(new Error('request with private data'));
    await rejects(FlowDelete.run([...args, '--no-prompt', '--json']), { exitCode: 1 });
    expect(JSON.stringify(ux.logJson.args)).not.to.include('private data');
  });
});
