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
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '@oclif/core';
import { Org } from '@salesforce/core';
import { FlowRunError, FlowRunService, type FlowRunResult } from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { expect } from 'chai';
import sinon from 'sinon';
import Run from '../../../src/commands/flow/run.js';
import { ConfirmationPrompt } from '../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../src/ux/confirmationTimeout.js';

describe('flow run command', () => {
  const sandbox = sinon.createSandbox();
  const target = { flow: 'Price_Quote', versionNumber: 12 };
  const args = ['--target-org', 'qa', '--flow', target.flow];
  const success: FlowRunResult = {
    ...target,
    outcome: 'Succeeded',
    outputs: { net: 42.5, review: false },
    fault: null,
  };
  const fault: FlowRunResult = {
    ...target,
    outcome: 'Faulted',
    outputs: {},
    fault: {
      message: 'The flow interview failed. Check the failed interview in the target org before running the flow again.',
    },
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let listeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  let exitCode: typeof process.exitCode;
  let ux: ReturnType<typeof stubSfCommandUx>;
  let confirm: sinon.SinonStub;
  let getConnection: sinon.SinonStub;
  let run: sinon.SinonStub;
  let execute: sinon.SinonStub;
  const restoreTTY: Array<() => void> = [];

  const terminal = (enabled: boolean): void => {
    for (const stream of [process.stdin, process.stdout]) {
      const original = Object.getOwnPropertyDescriptor(stream, 'isTTY');
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: enabled });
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
    sandbox.stub(Org, 'create').resolves({ getConnection, getUsername: () => 'test@example.com' } as unknown as Org);
    execute = sandbox.stub().returns(success);
    run = sandbox.stub(FlowRunService.prototype, 'run').callsFake(async (_flow, _inputs, approve) => {
      if (!(await approve(target))) throw new FlowRunError('RUN_CANCELED', 'Canceled.');
      return execute() as FlowRunResult;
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

  it('registers the command alongside flow run test', async () => {
    const config = await Config.load(fileURLToPath(new URL('../../../package.json', import.meta.url)));
    expect(config.commandIDs).to.include.members(['flow:run', 'flow:run:test']);
  });

  it('preserves JSON types, the API override and a single standard result envelope', async () => {
    const inputs = { amount: 42.5, vip: false, note: null, lines: [1, 2], record: { attributes: { type: 'Account' } } };
    await Run.run([...args, '--input', JSON.stringify(inputs), '--api-version', '69.0', '-p', '--json']);
    expect(getConnection.calledWithExactly('69.0')).to.equal(true);
    expect(run.firstCall.args.slice(0, 2)).to.deep.equal([target.flow, inputs]);
    expect(execute.calledOnce).to.equal(true);
    expect(ux.logJson.calledOnceWithExactly({ status: 0, result: success, warnings: [] })).to.equal(true);
    expect(confirm.called || ux.log.called || ux.table.called || ux.logToStderr.called).to.equal(false);
  });

  it('accepts exact decimals, equivalent exponents, negative values, zero and numeric-looking strings', async () => {
    const input = '{"lines":[0.10,-42.50,1E-1,6.0200e+2,1e-7,1e21,0.000e99],"code":"155555555555555.01"}';
    await Run.run([...args, '--input', input, '--no-prompt', '--json']);
    expect(run.firstCall.args[1]).to.deep.equal({
      lines: [0.1, -42.5, 0.1, 602, 1e-7, 1e21, 0],
      code: '155555555555555.01',
    });
    expect(execute.calledOnce).to.equal(true);
  });

  it('rejects lossy inline currency before submission in JSON mode', async () => {
    const input = '{"orderAmount":1234567890123456.78,"note":"private value"}';
    await rejects(Run.run([...args, '--input', input, '--no-prompt', '--json']), { exitCode: 2 });
    expect(ux.logJson.firstCall.args[0]).to.include({ name: 'InexactNumberError', status: 2 });
    expect(JSON.stringify(ux.logJson.args)).not.to.include('private value').and.not.to.include('1234567890123456');
    expect(getConnection.called || run.called || confirm.called || execute.called).to.equal(false);
  });

  for (const [description, token] of Object.entries({
    'rounded currency': '155555555555555.01',
    'a rounded integer': '9007199254740993',
    'a rounded exponent': '-123456789012345678e-2',
    'a rounded fraction': '0.10000000000000001',
    overflow: '1e9999',
    underflow: '1e-9999',
  })) {
    it(`rejects ${description} inside a collection before connecting or prompting`, async () => {
      terminal(true);
      const raw = `{"items":[{"amount":${token},"note":"private value"}]}`;
      await rejects(Run.run([...args, '--input', raw]), { exitCode: 2, message: /preserve the exact value/ });
      expect(getConnection.called || run.called || confirm.called || execute.called).to.equal(false);
      expect(JSON.stringify(ux.logToStderr.args)).not.to.include('private value').and.not.to.include(token);
    });
  }

  for (const [description, bytes, errorName] of [
    ['a lossy number', Buffer.from('{"amount":155555555555555.01,"note":"private value"}'), 'InexactNumberError'],
    [
      'malformed UTF-8',
      Buffer.concat([
        Buffer.from('{"severity":"crit'),
        Buffer.from([0xff]),
        Buffer.from('ical","note":"private value"}'),
      ]),
      'InvalidEncodingError',
    ],
  ] as const) {
    it(`rejects a file containing ${description} without leaking its contents`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'flow-run-'));
      try {
        const file = join(dir, 'input.json');
        await writeFile(file, bytes);
        await rejects(Run.run([...args, '--input-file', file, '--no-prompt', '--json']), { exitCode: 2 });
        expect(ux.logJson.firstCall.args[0]).to.include({ name: errorName, status: 2 });
        expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
        expect(JSON.stringify(ux.logJson.args)).not.to.include('private value').and.not.to.include('155555555555555');
        expect(getConnection.called || run.called || confirm.called || execute.called).to.equal(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it('reads a JSON file and prompts for the inspected version before execution', async () => {
    terminal(true);
    confirm.resolves(true);
    const dir = await mkdtemp(join(tmpdir(), 'flow-run-'));
    try {
      const file = join(dir, 'input.json');
      await writeFile(file, '{"amount":25,"note":"café 東京"}');
      await Run.run([...args, '--input-file', file]);
      expect(run.firstCall.args.slice(0, 2)).to.deep.equal([target.flow, { amount: 25, note: 'café 東京' }]);
      expect(confirm.calledOnce).to.equal(true);
      expect(confirm.firstCall.args[0]).to.include({ ms: 60_000, defaultAnswer: false });
      expect(confirm.firstCall.args[0])
        .to.have.property('message')
        .that.matches(/Price_Quote.*12.*test@example.com/);
      sinon.assert.callOrder(confirm, execute);
      expect(ux.log.args.flat().join(' ')).to.include('last checked version 12').and.include('succeeded');
      expect(ux.table.firstCall.args[0].data).to.deep.include({ name: 'review', value: 'false' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('activation change before submission', () => {
    beforeEach(() => {
      terminal(true);
      confirm.onFirstCall().resolves(true);
      run.callsFake(async (_flow: string, _inputs: unknown, approve: (t: typeof target) => Promise<boolean>) => {
        const refreshed = { ...target, versionNumber: 13 };
        if (!(await approve(target)) || !(await approve(refreshed))) {
          throw new FlowRunError('RUN_CANCELED', 'Canceled.');
        }
        return execute() as FlowRunResult;
      });
      execute.returns({ ...success, versionNumber: 13 });
    });

    it('asks again for the refreshed version before submitting', async () => {
      confirm.onSecondCall().resolves(true);
      await Run.run(args);
      expect(confirm.calledTwice).to.equal(true);
      expect(confirm.firstCall.args[0]).to.have.property('message').that.includes('currently version 12');
      expect(confirm.secondCall.args[0]).to.include({ defaultAnswer: false, ms: 60_000 });
      expect(confirm.secondCall.args[0])
        .to.have.property('message')
        .that.matches(/active version changed.*Price_Quote version 13.*test@example.com/);
      expect(execute.calledOnce).to.equal(true);
      expect(ux.log.args.flat().join(' ')).to.include('last checked version 13');
    });

    it('lets the user decline the refreshed version', async () => {
      await rejects(Run.run(args), { exitCode: 1 });
      expect(confirm.calledTwice).to.equal(true);
      expect(execute.called).to.equal(false);
    });

    it('honors the second confirmation timeout', async () => {
      confirm.onSecondCall().rejects(new ConfirmationTimeoutError());
      await rejects(Run.run(args), { exitCode: 69 });
      expect(execute.called).to.equal(false);
    });

    it('keeps no-prompt JSON output clean after revalidation', async () => {
      await Run.run([...args, '--no-prompt', '--json']);
      expect(confirm.called || ux.log.called || ux.logToStderr.called).to.equal(false);
      expect(execute.calledOnce).to.equal(true);
      expect(ux.logJson.firstCall.args[0]).to.deep.equal({
        status: 0,
        result: { ...success, versionNumber: 13 },
        warnings: [],
      });
    });
  });

  for (const json of [true, false]) {
    it(`requires explicit approval ${json ? 'in JSON mode even with a terminal' : 'without a terminal'}`, async () => {
      terminal(json);
      await rejects(Run.run(json ? [...args, '--json'] : [...args]), { exitCode: 2, message: /ask for confirmation/ });
      expect(run.called || confirm.called).to.equal(false);
    });
  }

  for (const [description, flags] of Object.entries({
    'missing flow name': ['-o', 'qa'],
    'malformed JSON': [...args, '--input', '{"note": "private value" ..}'],
    'an input array': [...args, '--input', '[]'],
    'a null input object': [...args, '--input', 'null'],
    'an unreadable file': [...args, '--input-file', join(tmpdir(), 'nonexistent-flow-run-directory', 'missing.json')],
    'conflicting flags': [...args, '--input', '{"note":"private value"}', '--input-file', 'input.json'],
    'conflicting flags in reverse order': [
      ...args,
      '--input-file',
      'input.json',
      '--input',
      '{"note":"private value"}',
    ],
  })) {
    it(`rejects ${description} before invoking the SDK`, async () => {
      await rejects(Run.run([...flags, '--no-prompt', '--json']), { exitCode: 2 });
      expect(JSON.stringify(ux.logJson.args)).not.to.include('private value');
      expect(run.called || confirm.called).to.equal(false);
    });
  }

  for (const code of [1, 69]) {
    it(`stops before execution on a ${code === 1 ? 'declined prompt' : 'timeout'}`, async () => {
      terminal(true);
      if (code === 69) confirm.rejects(new ConfirmationTimeoutError());
      await rejects(Run.run([...args]), { exitCode: code });
      expect(confirm.calledOnce).to.equal(true);
      expect(execute.called).to.equal(false);
      expect(ux.logToStderr.args.flat().join(' ')).not.to.match(/delet/i);
    });
  }

  for (const [code, status] of [
    ['INVALID_FLOW_INPUT', 2],
    ['ACTIVE_VERSION_CHANGED', 1],
    ['RUN_REJECTED', 1],
    ['RUN_UNCONFIRMED', 1],
  ] as const) {
    it(`reports ${code} without a typed result or a retry`, async () => {
      run.rejects(new FlowRunError(code, 'Unable to run the flow.'));
      await rejects(Run.run([...args, '--no-prompt', '--json']), { exitCode: status });
      expect(run.calledOnce).to.equal(true);
      expect(ux.logJson.calledOnce).to.equal(true);
      expect(ux.logJson.firstCall.args[0]).to.include({ name: code, status });
      expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
    });
  }

  it('returns a fault as a typed JSON result and exits 1', async () => {
    execute.returns(fault);
    await Run.run([...args, '--no-prompt', '--json']);
    expect(run.firstCall.args[1]).to.deep.equal({});
    expect(ux.logJson.calledOnceWithExactly({ status: 1, result: fault, warnings: [] })).to.equal(true);
    expect(ux.logToStderr.called || ux.table.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it('keeps unexpected connection diagnostics out of the terminal', async () => {
    getConnection.throws(new Error('client_secret=private transport data'));
    await rejects(Run.run([...args, '--no-prompt']), { exitCode: 1, message: /confirm whether the flow ran/ });
    expect(run.called || execute.called).to.equal(false);
    expect(JSON.stringify(ux.logToStderr.args)).not.to.include('private transport data');
  });

  it('keeps unexpected SDK errors out of JSON and does not retry', async () => {
    run.rejects(new Error('client_secret=private transport data'));
    await rejects(Run.run([...args, '--no-prompt', '--json']), { exitCode: 1 });
    expect(run.calledOnce).to.equal(true);
    expect(ux.logJson.firstCall.args[0]).to.include({ status: 1, name: 'UnexpectedError' });
    expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
    expect(JSON.stringify(ux.logJson.args)).not.to.include('private transport data');
  });

  it('reports faults on stderr without printing a success table', async () => {
    execute.returns(fault);
    await Run.run([...args, '--no-prompt']);
    expect(ux.logToStderr.args.flat().join(' ')).to.include('last checked version 12').and.include(fault.fault.message);
    expect(ux.table.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it('keeps control characters from flow outputs out of terminal tables', async () => {
    execute.returns({ ...success, outputs: { label: 'Plan\u001b[2J\nNext', amounts: [10, 20] } });
    await Run.run([...args, '--no-prompt']);
    expect(ux.table.firstCall.args[0].data).to.deep.equal([
      { name: 'label', value: 'Plan Next' },
      { name: 'amounts', value: '[10,20]' },
    ]);
  });
});
