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

import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { expect } from 'chai';
import sinon from 'sinon';
import { Org } from '@salesforce/core';
import {
  ConnectFlowVersionDeleteClient,
  ConnectFlowVersionJobClient,
  ConnectFlowVersionListClient,
  FlowVersionDeleteService,
  FlowVersionError,
  FlowVersionJobRequestError,
  type FlowVersionDeletePlan,
} from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import FlowVersionDelete from '../../../../src/commands/flow/version/delete.js';
import { ConfirmationPrompt } from '../../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../../src/ux/confirmationTimeout.js';

const jobId = '0Af000000000001CAA';
const scheduled = { jobId, operation: 'BULK_DELETE' as const, status: 'Scheduled' as const };
const planFixture = (numbers = [1, 2, 3]): FlowVersionDeletePlan => ({
  contractVersion: '2',
  orgId: '00D000000000001EAA',
  flowName: 'Invoice',
  namespace: null,
  definitionId: '300000000000001AAA',
  requestedVersions: numbers,
  versions: numbers.map((versionNumber) => {
    const versionId = `301${String(versionNumber).padStart(12, '0')}AAA`;
    return {
      versionNumber,
      versionId,
      definitionId: '300000000000001AAA',
      flowName: 'Invoice',
      namespace: null,
      status: versionNumber === 2 ? 'Active' : 'Draft',
      assessment: {
        versionId,
        outcome: versionNumber === 1 ? 'PASS' : 'BLOCKED',
        reasonCode: versionNumber === 1 ? null : versionNumber === 2 ? 'ACTIVE_VERSION' : 'HAS_INTERVIEWS',
        message: versionNumber === 1 ? null : 'Server eligibility will be checked again.',
        evidence: [],
      },
      error: null,
    };
  }),
  availableVersionCount: 7,
  warnings: [],
});
const validateReport = new Ajv({ allErrors: true }).compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-delete.json', import.meta.url), 'utf8')) as object
);
const runAsync = async (args: string[]) => {
  const report = await FlowVersionDelete.run(args);
  if (!('mode' in report) || report.mode !== 'ASYNC_DELETE') throw new Error('Expected an async-delete report.');
  return report;
};

describe('flow version delete --async command', () => {
  const sandbox = sinon.createSandbox();
  const args = ['--target-org', 'source', '--api-version', '69.0', '--flow', 'Invoice', '--versions', '1-3', '--async'];
  let plan: FlowVersionDeletePlan;
  let prepare: sinon.SinonStub;
  let submit: sinon.SinonStub;
  let operation: sinon.SinonStub;
  let list: sinon.SinonStub;
  let execute: sinon.SinonStub;
  let deleteVersions: sinon.SinonStub;
  let confirm: sinon.SinonStub;
  let getConnection: sinon.SinonStub;
  let log: sinon.SinonStub;
  let logJson: sinon.SinonStub;
  let stderrWrite: sinon.SinonStub;
  let warn: sinon.SinonStub;
  let originalExitCode: typeof process.exitCode;
  let originalInputTTY: PropertyDescriptor | undefined;
  let originalOutputTTY: PropertyDescriptor | undefined;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let originalSignalListeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  const interactive = (input: boolean, output = input): void => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: input });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: output });
  };
  const allMissing = (): void => {
    for (const version of plan.versions) {
      version.versionId = null;
      version.assessment = null;
      version.error = { code: 'VERSION_NOT_FOUND', message: `Version ${version.versionNumber} does not exist.` };
    }
  };
  type CliFailure = Error & { exitCode?: number; oclif?: { exit: number } };
  const caughtRun = async (commandArgs: string[]): Promise<CliFailure> => {
    let caught: unknown;
    try {
      await FlowVersionDelete.run(commandArgs);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(Error);
    return caught as CliFailure;
  };

  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    originalInputTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    originalOutputTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    originalSignalListeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    interactive(false);
    ({ log, logJson, warn } = stubSfCommandUx(sandbox));
    stderrWrite = sandbox.stub(process.stderr, 'write').returns(true);
    getConnection = sandbox.stub().returns({
      getApiVersion: () => '69.0',
      getAuthInfoFields: () => ({ orgId: '00D000000000001EAA' }),
    });
    sandbox.stub(Org, 'create').resolves({
      getConnection,
      getUsername: () => 'async-unit@example.invalid',
    } as unknown as Org);
    plan = planFixture();
    prepare = sandbox.stub(FlowVersionDeleteService.prototype, 'plan').callsFake(async () => plan);
    submit = sandbox.stub(ConnectFlowVersionJobClient.prototype, 'submitBulkDelete').resolves(scheduled);
    operation = sandbox.stub(ConnectFlowVersionJobClient.prototype, 'getOperation').rejects(new Error('No polling.'));
    list = sandbox.stub(ConnectFlowVersionListClient.prototype, 'list').rejects(new Error('No post-submit inventory.'));
    execute = sandbox.stub(FlowVersionDeleteService.prototype, 'execute').rejects(new Error('No sync deletion.'));
    deleteVersions = sandbox
      .stub(ConnectFlowVersionDeleteClient.prototype, 'deleteVersions')
      .rejects(new Error('No sync deletion.'));
    confirm = sandbox.stub(ConfirmationPrompt.prototype, 'confirm').resolves(false);
  });
  afterEach(() => {
    sandbox.restore();
    process.exitCode = originalExitCode;
    if (originalInputTTY) Object.defineProperty(process.stdin, 'isTTY', originalInputTTY);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (originalOutputTTY) Object.defineProperty(process.stdout, 'isTTY', originalOutputTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    for (const signal of signals) {
      for (const listener of process.listeners(signal)) {
        if (!originalSignalListeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
      }
    }
  });

  for (const approval of [[], ['--no-prompt']]) {
    it(`never queues an explicit dry run ${approval.join(' ')}`, async () => {
      const report = await runAsync([...args, ...approval, '--dry-run', '--json']);
      expect(report).to.include({ dryRun: true, confirmed: false, outcome: 'previewed', jobId: null, status: null });
      expect(report.queuedVersions).to.deep.equal([]);
      expect(report).to.include({ flow: 'Invoice', dryRun: true });
      expect(report).not.to.have.property('preview');
      expect(report.results.map((row) => row.action)).to.deep.equal(['delete', 'blocked', 'blocked']);
      expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
      expect(submit.called || operation.called || list.called || execute.called || confirm.called).to.equal(false);
      expect(log.called).to.equal(false);
      expect(logJson.calledOnce).to.equal(true);
      expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
      expect(process.exitCode).to.equal(0);
    });
  }

  for (const [input, output] of [
    [false, false],
    [false, true],
    [true, false],
  ]) {
    it(`previews without approval when stdin/stdout terminal state is ${input}/${output}`, async () => {
      interactive(input, output);
      const report = await runAsync(args);
      expect(report.dryRun).to.equal(true);
      expect(prepare.calledOnce).to.equal(true);
      expect(submit.called || operation.called || confirm.called).to.equal(false);
      expect(log.getCalls().some((call) => String(call.args[0]).includes('No job was submitted.'))).to.equal(true);
    });
  }

  it('previews JSON without --no-prompt even in a terminal', async () => {
    interactive(true);
    const report = await runAsync([...args, '--json']);
    expect(report.dryRun).to.equal(true);
    expect(submit.called || confirm.called || log.called).to.equal(false);
  });

  it('shows normal preview and requires one default-no, one-minute approval before queueing', async () => {
    interactive(true);
    confirm.resolves(true);
    const report = await runAsync(args);
    expect(
      prepare.calledOnceWithExactly({ flowName: 'Invoice', versions: '1-3', namespace: undefined }, { preview: false })
    ).to.equal(true);
    expect(prepare.calledBefore(confirm)).to.equal(true);
    expect(confirm.firstCall.args[0]).to.include({ ms: 60_000, defaultAnswer: false });
    expect((confirm.firstCall.args[0] as { message: string }).message).to.include('3 resolved versions');
    const preview = log.getCalls().find((call) => String(call.args[0]).includes('Preview deletion of 3 versions'));
    expect(preview).not.to.equal(undefined);
    expect(preview!.calledBefore(confirm.firstCall)).to.equal(true);
    expect(confirm.calledBefore(submit)).to.equal(true);
    expect(report).to.include({ dryRun: false, confirmed: true, outcome: 'queued', jobId, status: 'Scheduled' });
    expect(report).not.to.have.property('preview');
    expect(report.results.some((row) => row.outcome !== undefined)).to.equal(false);
  });

  it('preserves normal preview and sends no job when approval is declined', async () => {
    interactive(true);
    const report = await runAsync(args);
    expect(report).to.include({ confirmed: false, outcome: 'cancelled', submission: 'not_submitted', jobId: null });
    expect(report.queuedVersions).to.deep.equal([]);
    expect(submit.called || operation.called || list.called || execute.called || deleteVersions.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it('returns timeout 69 without submitting', async () => {
    interactive(true);
    confirm.rejects(new ConfirmationTimeoutError());
    const report = await runAsync(args);
    expect(report).to.include({ confirmed: false, outcome: 'timed_out', submission: 'not_submitted', jobId: null });
    expect(submit.called || operation.called || list.called || execute.called).to.equal(false);
    expect(process.exitCode).to.equal(69);
  });

  it('queues every resolved ID including preview blockers exactly once, then immediately prints the job command', async () => {
    const report = await runAsync([...args, '--no-prompt']);
    expect(
      submit.calledOnceWithExactly(
        plan.versions.map((version) => version.versionId),
        { expectedOrgId: plan.orgId }
      )
    ).to.equal(true);
    expect(report).to.include({ outcome: 'queued', submission: 'acknowledged', jobId, status: 'Scheduled' });
    expect(report.queuedVersions).to.deep.equal([1, 2, 3]);
    expect(report.versions).to.deep.equal([]);
    expect(report.notQueued).to.deep.equal([]);
    expect(operation.called || list.called || execute.called || deleteVersions.called || confirm.called).to.equal(
      false
    );
    expect(prepare.calledOnce).to.equal(true);
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output.match(/Deletion job queued\./g)).to.have.lengthOf(1);
    expect(output).to.include(`Job ID: ${jobId}`);
    expect(output).to.include(`flow version job report --target-org async-unit@example.invalid --job-id ${jobId}`);
    expect(output).not.to.include('--api-version');
    expect(output).not.to.include('Dry run.');
    expect(output).not.to.include('Succeeded');
    expect(output).not.to.include('succeeded,');
    expect(output).not.to.include('Status: Complete');
    expect(process.exitCode).to.equal(0);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('warns for an all-eligible complete selection but queues every exact requested ID for Core batch validation', async () => {
    plan = planFixture([1, 2, 3, 4, 5, 6]);
    plan.availableVersionCount = 6;
    for (const version of plan.versions) {
      version.status = 'Draft';
      version.deletable = true;
      version.assessment = {
        versionId: version.versionId!,
        outcome: 'PASS',
        reasonCode: null,
        message: null,
        evidence: [],
      };
    }
    const report = await runAsync([
      '--target-org',
      'source',
      '--flow',
      'Invoice',
      '--versions',
      '1-6',
      '--async',
      '--no-prompt',
      '--json',
    ]);
    expect(warn.calledOnce).to.equal(true);
    expect(String(warn.firstCall.args[0]))
      .to.include('all 6 existing versions')
      .and.include('At least one version must remain');
    expect(
      submit.calledOnceWithExactly(
        plan.versions.map((version) => version.versionId),
        { expectedOrgId: plan.orgId }
      )
    ).to.equal(true);
    expect(report.queuedVersions).to.deep.equal([1, 2, 3, 4, 5, 6]);
    expect(report).to.include({ outcome: 'queued', jobId, status: 'Scheduled' });
    expect(JSON.stringify(report)).not.to.include('LAST_VERSION');
    expect(operation.called || list.called || execute.called || deleteVersions.called || confirm.called).to.equal(
      false
    );
  });

  it('queues the resolved selection even when every preview assessment is blocked', async () => {
    for (const version of plan.versions)
      version.assessment = {
        versionId: version.versionId!,
        outcome: 'BLOCKED',
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews remain.',
        evidence: [],
      };
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report.summary.blocked).to.equal(3);
    expect(report.queuedVersions).to.deep.equal([1, 2, 3]);
    expect(
      submit.calledOnceWithExactly(
        plan.versions.map((version) => version.versionId),
        { expectedOrgId: plan.orgId }
      )
    ).to.equal(true);
    expect(execute.called || deleteVersions.called || operation.called || list.called).to.equal(false);
  });

  it('retains the synchronous preview contract when --async is absent', async () => {
    const report = await FlowVersionDelete.run(args.filter((argument) => argument !== '--async'));
    expect(report).not.to.have.property('mode');
    expect(report).to.have.all.keys('flow', 'dryRun', 'results', 'summary');
    expect(report.dryRun).to.equal(true);
    expect(prepare.calledOnce).to.equal(true);
    expect(submit.called || operation.called || list.called || execute.called || deleteVersions.called).to.equal(false);
  });

  it('uses the same public preview fields when execution mode changes', async () => {
    const sync = await FlowVersionDelete.run([
      ...args.filter((argument) => argument !== '--async'),
      '--dry-run',
      '--json',
    ]);
    const async = await runAsync([...args, '--dry-run', '--json']);
    expect({ flow: async.flow, dryRun: async.dryRun, results: async.results, summary: async.summary }).to.deep.equal({
      flow: sync.flow,
      dryRun: sync.dryRun,
      results: sync.results,
      summary: sync.summary,
    });
    expect(sync).not.to.have.property('preview');
    expect(async).not.to.have.property('preview');
    expect(prepare.calledTwice).to.equal(true);
    expect(submit.called || execute.called || operation.called || confirm.called).to.equal(false);
  });

  it('supports repeated mixed ranges and bare option names through the existing normal selector', async () => {
    plan = planFixture([1, 2, 3, 4, 7]);
    plan.namespace = 'billing';
    const report = await runAsync([
      'target-org',
      'source',
      'api-version',
      '69.0',
      'flow',
      'Invoice',
      'namespace',
      'billing',
      'versions',
      '1-3',
      '--versions',
      '2,7',
      '--versions',
      '3-4',
      '--async',
      '--no-prompt',
      '--json',
    ]);
    expect(
      prepare.calledOnceWithExactly(
        { flowName: 'Invoice', namespace: 'billing', versions: '1-3,2,7,3-4' },
        { preview: false }
      )
    ).to.equal(true);
    expect(report.flow).to.equal('billing__Invoice');
    expect(
      submit.calledOnceWithExactly(
        plan.versions.map((version) => version.versionId),
        { expectedOrgId: plan.orgId }
      )
    ).to.equal(true);
    expect(report.queuedVersions).to.deep.equal([1, 2, 3, 4, 7]);
    expect(getConnection.calledOnceWithExactly('69.0')).to.equal(true);
    expect(log.called).to.equal(false);
  });

  it('keeps missing selections explicit and exits 68 after acknowledging only the resolved IDs', async () => {
    const missing = plan.versions[1];
    missing.versionId = null;
    missing.assessment = null;
    missing.error = { code: 'VERSION_NOT_FOUND', message: 'Version 2 does not exist.' };
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report.queuedVersions).to.deep.equal([1, 3]);
    expect(report.notQueued).to.deep.equal([
      { versionNumber: 2, reasonCode: 'VERSION_NOT_FOUND', message: 'Version 2 does not exist.' },
    ]);
    expect(report.results[1]).to.include({ versionNumber: 2, error: 'Version 2 does not exist.' });
    expect(
      submit.calledOnceWithExactly([plan.versions[0].versionId, plan.versions[2].versionId], {
        expectedOrgId: plan.orgId,
      })
    ).to.equal(true);
    expect(report).to.include({ outcome: 'queued', status: 'Scheduled' });
    expect(process.exitCode).to.equal(68);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('shows missing versions and errors without confirmation when execution resolves no IDs', async () => {
    interactive(true);
    allMissing();
    const report = await runAsync(args);
    expect(report).to.include({ outcome: 'error', confirmed: false, jobId: null, submission: 'not_submitted' });
    expect(report.error?.code).to.equal('ASYNC_DELETE_NO_RESOLVED_VERSIONS');
    expect(report.results.map((row) => row.error)).to.deep.equal([
      'Version 1 does not exist.',
      'Version 2 does not exist.',
      'Version 3 does not exist.',
    ]);
    expect(report.summary).to.include({ succeeded: 0, failed: 3 });
    expect(report).not.to.have.property('preview');
    expect(report.notQueued.map((version) => version.versionNumber)).to.deep.equal([1, 2, 3]);
    expect(report.queuedVersions).to.deep.equal([]);
    expect(submit.called || confirm.called || execute.called || list.called || operation.called).to.equal(false);
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output).to.include('Version 2 not queued: VERSION_NOT_FOUND: Version 2 does not exist.');
    expect(process.exitCode).to.equal(1);
  });

  it('still returns a dry-run preview when all selections are missing', async () => {
    allMissing();
    const report = await runAsync([...args, '--dry-run', '--no-prompt', '--json']);
    expect(report).to.include({ outcome: 'previewed', dryRun: true, error: null });
    expect(report.notQueued).to.have.lengthOf(3);
    expect(submit.called || confirm.called).to.equal(false);
    expect(process.exitCode).to.equal(0);
  });

  it('returns acknowledged JSON with no plans, IDs or invented final deletion outcomes', async () => {
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report).not.to.have.any.keys('plan', 'deletion', 'preview');
    expect(report).to.include.all.keys('results', 'summary');
    expect(report.summary).to.include({ succeeded: 0, failed: 0, unconfirmed: 0 });
    expect(JSON.stringify(report)).not.to.include(plan.versions[0].versionId!);
    expect(JSON.stringify(report)).not.to.include(plan.orgId);
    expect(log.called || stderrWrite.called).to.equal(false);
    expect(logJson.calledOnce).to.equal(true);
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called).to.equal(false);
  });

  it('does not retry or fall back after the POST acknowledgement is lost', async () => {
    submit.rejects(
      new FlowVersionJobRequestError('JOB_OUTCOME_UNKNOWN', 'Acknowledgement was lost.', jobId, true, 201)
    );
    const report = await runAsync([...args, '--no-prompt']);
    expect(report).to.include({ outcome: 'error', submission: 'unconfirmed', jobId, status: null });
    expect(report.queuedVersions).to.deep.equal([]);
    expect(report.error).to.deep.equal({ code: 'JOB_OUTCOME_UNKNOWN', message: 'Acknowledgement was lost.' });
    expect(report.results).to.have.lengthOf(3);
    expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
    expect(report.summary.succeeded).to.equal(0);
    expect(report).not.to.have.property('preview');
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called || deleteVersions.called).to.equal(false);
    expect(warn.calledOnce).to.equal(true);
    expect(String(warn.firstCall.args[0])).to.include('Check the server before submitting again.');
    expect(
      log
        .getCalls()
        .map((call) => String(call.args[0]))
        .join('\n')
    ).to.include(`Possible job ID: ${jobId}`);
    expect(process.exitCode).to.equal(1);
  });

  it('shows a definitive HTTP400 gate rejection as no queued job without an uncertain warning or retry', async () => {
    submit.rejects(
      new FlowVersionJobRequestError('BAD_REQUEST', 'FlowVersionManagement is not enabled.', null, true, 400)
    );
    const report = await runAsync([...args, '--no-prompt']);
    expect(report).to.include({ outcome: 'error', submission: 'not_submitted', jobId: null, status: null });
    expect(report.queuedVersions).to.deep.equal([]);
    expect(report.error?.code).to.equal('BAD_REQUEST');
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called || deleteVersions.called || warn.called).to.equal(false);
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output).to.include('No job was queued.');
    expect(output).to.include('BAD_REQUEST: FlowVersionManagement is not enabled.');
    expect(output).not.to.include('unconfirmed');
    expect(process.exitCode).to.equal(1);
  });

  it('keeps a preflight failure not submitted', async () => {
    submit.rejects(
      new FlowVersionJobRequestError('FLOW_VERSION_JOB_API_VERSION_UNSUPPORTED', 'Use API 69.0.', null, false, null)
    );
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report).to.include({ outcome: 'error', submission: 'not_submitted', jobId: null });
    expect(report.queuedVersions).to.deep.equal([]);
    expect(submit.calledOnce).to.equal(true);
    expect(execute.called || operation.called || list.called).to.equal(false);
  });

  it('does not queue when the normal preview fails', async () => {
    prepare.rejects(new FlowVersionError('DELETE_PREVIEW_FAILED', 'The preview is unavailable.'));
    expect((await caughtRun([...args, '--no-prompt', '--json'])).message).to.include('preview is unavailable');
    expect(submit.called || confirm.called || execute.called || deleteVersions.called).to.equal(false);
  });

  it('rejects --force --async as usage before planning or submission', async () => {
    const error = await caughtRun([...args, '--force', '--no-prompt', '--json']);
    expect(error.oclif?.exit ?? error.exitCode).to.equal(2);
    expect(submit.called || prepare.called || confirm.called || execute.called || getConnection.called).to.equal(false);
  });

  it('continues to require --flow instead of accepting a positional Flow name', async () => {
    const error = await caughtRun(['--target-org', 'source', 'Invoice', '--versions', '1-3', '--async', '--no-prompt']);
    expect(error.oclif?.exit ?? error.exitCode).to.equal(2);
    expect(submit.called || prepare.called || getConnection.called).to.equal(false);
  });
});
