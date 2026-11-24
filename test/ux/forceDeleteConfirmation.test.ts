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

import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfirmationTimeoutError } from '../../src/ux/confirmationTimeout.js';
import {
  ForceDeleteConfirmationPrompt,
  type ForceDeleteConfirmationOptions,
  type ForceDeleteInputPrompt,
} from '../../src/ux/forceDeleteConfirmation.js';

const options = (): ForceDeleteConfirmationOptions => ({
  flowApiName: 'Fixture_Flow',
  flowNameMessage: 'Type the Flow API name:',
});

type ChildResult = {
  confirmed: boolean;
  timedOut: boolean;
  exitCode: number;
  mutations: number;
  inputPaused: boolean;
  inputIsTTY: boolean;
  outputIsTTY: boolean;
  dataListenerDelta: number;
  keypressListenerDelta: number;
  rawModeRestored: boolean;
};

async function runRealPrompt(mode: string): Promise<ChildResult> {
  const child = spawn(
    'python3',
    [
      fileURLToPath(new URL('./fixtures/force-delete-confirmation-pty.py', import.meta.url)),
      process.execPath,
      fileURLToPath(new URL('./fixtures/force-delete-confirmation-child.mjs', import.meta.url)),
      mode,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );
  let output = '';
  let stderr = '';
  return new Promise((resolve, reject) => {
    const watchdog = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`The PTY confirmation child did not exit naturally. Output: ${output}\n${stderr}`));
    }, 6000);
    child.once('error', (error) => {
      clearTimeout(watchdog);
      reject(error);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once('close', (code, signal) => {
      clearTimeout(watchdog);
      try {
        expect(signal, stderr).to.equal(null);
        expect(child.stdin.writableEnded, 'the parent leaves the PTY runner input open').to.equal(false);
        const serialized = /FORCE_CONFIRMATION_RESULT:(\{[^\r\n]+\})/.exec(output)?.[1];
        if (!serialized) throw new Error(`Missing confirmation result: ${output}`);
        const result = JSON.parse(serialized) as Omit<ChildResult, 'exitCode'>;
        expect(code, stderr).to.equal(result.timedOut ? 69 : result.confirmed ? 0 : 1);
        resolve({ ...result, exitCode: code! });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

describe('ForceDeleteConfirmationPrompt', () => {
  const sandbox = sinon.createSandbox();
  let prompt: sinon.SinonStub<Parameters<ForceDeleteInputPrompt>, ReturnType<ForceDeleteInputPrompt>>;
  let descriptors: Array<[NodeJS.ReadStream | NodeJS.WriteStream, PropertyDescriptor | undefined]>;

  beforeEach(() => {
    descriptors = [process.stdin, process.stdout, process.stderr].map((stream) => [
      stream,
      Object.getOwnPropertyDescriptor(stream, 'isTTY'),
    ]);
    for (const [stream] of descriptors) Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    prompt = sandbox
      .stub<Parameters<ForceDeleteInputPrompt>, ReturnType<ForceDeleteInputPrompt>>()
      .resolves('Fixture_Flow');
  });
  afterEach(() => {
    sandbox.restore();
    for (const [stream, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
      else Reflect.deleteProperty(stream, 'isTTY');
    }
  });

  it('requires the exact Flow API name once, with no default or second version prompt', async () => {
    const clock = sandbox.useFakeTimers();
    expect(await new ForceDeleteConfirmationPrompt(prompt).confirm(options())).to.equal(true);
    expect(prompt.calledOnce).to.equal(true);
    expect(prompt.firstCall.args[0]).to.deep.equal({ message: 'Type the Flow API name:' });
    expect(prompt.firstCall.args[1]).to.include({ clearPromptOnDone: true, output: process.stdout });
    expect(prompt.firstCall.args[1].signal).to.be.instanceOf(AbortSignal);
    expect(clock.countTimers()).to.equal(0);
  });

  it('uses the selected interactive output stream', async () => {
    expect(await new ForceDeleteConfirmationPrompt(prompt).confirm({ ...options(), output: process.stderr })).to.equal(
      true
    );
    expect(prompt.firstCall.args[1].output).to.equal(process.stderr);
  });

  for (const streamName of ['stdin', 'stdout', 'stderr'] as const) {
    it(`rejects nonterminal ${streamName} before asking for confirmation`, async () => {
      Object.defineProperty(process[streamName], 'isTTY', { configurable: true, value: false });
      let error: unknown;
      try {
        await new ForceDeleteConfirmationPrompt(prompt).confirm({ ...options(), output: process.stderr });
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(TypeError);
      expect(prompt.called).to.equal(false);
    });
  }

  for (const answer of ['Other_Flow', 'fixture_Flow', 'Fixture_Flow ', ' Fixture_Flow', '', 'Fixture_Flow 12']) {
    it(`does not normalize or accept mismatched name ${JSON.stringify(answer)}`, async () => {
      prompt.resolves(answer);
      expect(await new ForceDeleteConfirmationPrompt(prompt).confirm(options())).to.equal(false);
      expect(prompt.calledOnce).to.equal(true);
    });
  }

  it('refuses the answer if the terminal context changes during the prompt', async () => {
    prompt.callsFake(async () => {
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
      return 'Fixture_Flow';
    });
    let error: unknown;
    try {
      await new ForceDeleteConfirmationPrompt(prompt).confirm(options());
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(TypeError);
  });

  it('aborts the real prompt at the two-minute deadline and clears its timer', async () => {
    const clock = sandbox.useFakeTimers();
    prompt.callsFake(
      (_config, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('deadline'), { name: 'AbortPromptError' }))
          );
        })
    );
    const confirmation = new ForceDeleteConfirmationPrompt(prompt).confirm(options()).catch((error: unknown) => error);
    await clock.tickAsync(119_999);
    expect(prompt.firstCall.args[1].signal.aborted).to.equal(false);
    await clock.tickAsync(1);
    expect(await confirmation).to.be.instanceOf(ConfirmationTimeoutError);
    expect(clock.countTimers()).to.equal(0);
  });

  it('does not accept a late matching answer from a prompt that ignores cancellation', async () => {
    const clock = sandbox.useFakeTimers();
    prompt.callsFake(async () => {
      await new Promise((resolve) => setTimeout(resolve, 51));
      return 'Fixture_Flow';
    });
    const confirmation = new ForceDeleteConfirmationPrompt(prompt)
      .confirm({ ...options(), ms: 50 })
      .catch((error: unknown) => error);
    await clock.tickAsync(51);
    expect(await confirmation).to.be.instanceOf(ConfirmationTimeoutError);
    expect(clock.countTimers()).to.equal(0);
  });

  it('clears its timer when the user cancels', async () => {
    const clock = sandbox.useFakeTimers();
    prompt.rejects(Object.assign(new Error('cancelled'), { name: 'ExitPromptError' }));
    expect(await new ForceDeleteConfirmationPrompt(prompt).confirm(options())).to.equal(false);
    expect(clock.countTimers()).to.equal(0);
  });

  it('preserves unrelated prompt errors', async () => {
    const expected = Object.assign(new Error('unrelated'), { name: 'AbortPromptError' });
    prompt.rejects(expected);
    let error: unknown;
    try {
      await new ForceDeleteConfirmationPrompt(prompt).confirm(options());
    } catch (caught) {
      error = caught;
    }
    expect(error).to.equal(expected);
  });

  for (const invalid of [
    { flowApiName: 'Flow\nInjected' },
    { flowNameMessage: '' },
    { ms: 0 },
    { ms: Number.NaN },
    { ms: 2_147_483_648 },
  ]) {
    it(`rejects invalid confirmation options ${JSON.stringify(invalid)} before prompting`, async () => {
      let error: unknown;
      try {
        await new ForceDeleteConfirmationPrompt(prompt).confirm({ ...options(), ...invalid });
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(TypeError);
      expect(prompt.called).to.equal(false);
    });
  }

  const hasPtyAndPython =
    process.platform !== 'win32' && spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0;
  const ptyTest = hasPtyAndPython ? it : it.skip;
  for (const mode of ['match', 'stderr-match', 'mismatch', 'cancel', 'timeout-flow']) {
    ptyTest(`releases the actual terminal after ${mode}`, async () => {
      const matched = mode === 'match' || mode === 'stderr-match';
      const timedOut = mode.startsWith('timeout');
      expect(await runRealPrompt(mode)).to.deep.equal({
        confirmed: matched,
        timedOut,
        exitCode: timedOut ? 69 : matched ? 0 : 1,
        mutations: matched ? 1 : 0,
        inputPaused: true,
        inputIsTTY: true,
        outputIsTTY: true,
        dataListenerDelta: 0,
        keypressListenerDelta: 0,
        rawModeRestored: true,
      });
    });
  }
});
