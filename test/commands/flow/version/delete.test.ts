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

import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { expect } from 'chai';
import sinon from 'sinon';
import { run as runCli } from '@oclif/core';
import { Org, SfError } from '@salesforce/core';
import {
  ConnectFlowVersionDeleteClient,
  ConnectFlowVersionJobClient,
  FlowVersionDeleteService,
  FlowVersionError,
  type FlowVersionDeleteExecutionReport,
  type FlowVersionDeletePlan,
  type FlowVersionDeleteTarget,
} from '@salesforce/flow-node';
import { stubSfCommandUx, stubSpinner } from '@salesforce/sf-plugins-core';
import FlowVersionDelete, {
  formatVersionDeleteReport,
  type FlowVersionDeleteCommandReport,
} from '../../../../src/commands/flow/version/delete.js';
import { FlowVersionDeleteJobWaitService } from '../../../../src/services/flowVersionDeleteJob.js';
import { ConfirmationPrompt } from '../../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../../src/ux/confirmationTimeout.js';
import { type FlowVersionCommandResult } from '../../../../src/reporters/flowVersionPublicReport.js';

const runNormal = async (args: string[]): Promise<FlowVersionCommandResult> => {
  const result = await FlowVersionDelete.run(args);
  if ('mode' in result) throw new Error('Expected a synchronous normal-delete report.');
  return result;
};
const validateReport = new Ajv({ allErrors: true }).compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-delete.json', import.meta.url), 'utf8')) as object
);
const targetFixture = (versionNumber: number): FlowVersionDeleteTarget => {
  const versionId = `301${String(versionNumber).padStart(12, '0')}AAA`;
  return {
    definitionId: '300000000000001AAA',
    versionId,
    flowName: 'Invoice_Approval',
    namespace: null,
    versionNumber,
    status: 'Draft',
    deletable: true,
    savedInterviewCount: 0,
    assessment: { versionId, outcome: 'PASS', reasonCode: null, message: null, evidence: [] },
    error: null,
  };
};
const planFixture = (): FlowVersionDeletePlan => ({
  contractVersion: '2',
  orgId: '00D000000000001EAA',
  flowName: 'Invoice_Approval',
  namespace: null,
  definitionId: '300000000000001AAA',
  requestedVersions: [2],
  versions: [targetFixture(2)],
  availableVersionCount: 3,
  warnings: [],
});
const deletionFixture = (plan: FlowVersionDeletePlan): FlowVersionDeleteExecutionReport => ({
  contractVersion: '2',
  mode: 'NORMAL',
  orgId: plan.orgId,
  flowName: plan.flowName,
  namespace: plan.namespace,
  definitionId: plan.definitionId,
  outcome: 'SUCCEEDED',
  warnings: [],
  results: plan.versions.map((version) => ({
    ...version,
    state: 'SUCCEEDED',
    targetDeleted: true,
    source: 'CORE',
    error: null,
    coreResult:
      version.versionId === null
        ? null
        : {
            versionId: version.versionId,
            outcome: 'DELETED',
            reasonCode: null,
            message: null,
            evidence: [],
          },
  })),
});
const commandReportFixture = (plan = planFixture()): FlowVersionDeleteCommandReport => ({
  contractVersion: '2',
  mode: 'NORMAL',
  targetOrg: 'poc@example.com',
  apiVersion: '69.0',
  dryRun: true,
  confirmed: false,
  outcome: 'PREVIEWED',
  plan,
  deletion: null,
});
const blockTarget = (target: FlowVersionDeleteTarget, reasonCode: string, message = reasonCode): void => {
  target.deletable = false;
  target.assessment = { versionId: target.versionId!, outcome: 'BLOCKED', reasonCode, message, evidence: [] };
};

describe('flow version delete command', () => {
  const sandbox = sinon.createSandbox();
  const args = ['--target-org', 'source', '--flow', 'Invoice_Approval', '--versions', '2'];
  let plan: FlowVersionDeletePlan;
  let deletion: FlowVersionDeleteExecutionReport;
  let planStub: sinon.SinonStub;
  let execute: sinon.SinonStub;
  let submit: sinon.SinonStub;
  let wait: sinon.SinonStub;
  let log: sinon.SinonStub;
  let logJson: sinon.SinonStub;
  let logToStderr: sinon.SinonStub;
  let warn: sinon.SinonStub;
  let confirm: sinon.SinonStub;
  let createOrg: sinon.SinonStub;
  let getConnection: sinon.SinonStub;
  let spinner: ReturnType<typeof stubSpinner>;
  let originalExitCode: typeof process.exitCode;
  let originalIsTTY: PropertyDescriptor | undefined;
  let originalOutputTTY: PropertyDescriptor | undefined;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let originalSignalListeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  const setInteractive = (interactive: boolean): void => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: interactive });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: interactive });
  };
  const expectError = async (commandArgs: string[], fragment?: string): Promise<Error> => {
    let caught: unknown;
    try {
      await runNormal(commandArgs);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(Error);
    if (fragment) expect((caught as Error).message).to.include(fragment);
    return caught as Error;
  };
  beforeEach(() => {
    originalExitCode = process.exitCode;
    originalIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    originalOutputTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    originalSignalListeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    process.exitCode = undefined;
    setInteractive(false);
    plan = planFixture();
    deletion = deletionFixture(plan);
    ({ log, logJson, logToStderr, warn } = stubSfCommandUx(sandbox));
    spinner = stubSpinner(sandbox);
    confirm = sandbox.stub(ConfirmationPrompt.prototype, 'confirm').resolves(false);
    getConnection = sandbox.stub().returns({
      getApiVersion: () => '69.0',
      getAuthInfoFields: () => ({ orgId: plan.orgId }),
      tooling: { query: sandbox.stub().rejects(new Error('No Tooling API.')) },
      request: sandbox.stub().rejects(new Error('Unexpected direct request.')),
    });
    createOrg = sandbox
      .stub(Org, 'create')
      .resolves({ getConnection, getUsername: () => 'poc@example.com' } as unknown as Org);
    planStub = sandbox.stub(FlowVersionDeleteService.prototype, 'plan').callsFake(async () => plan);
    execute = sandbox.stub(FlowVersionDeleteService.prototype, 'execute').callsFake(async () => deletion);
    sandbox
      .stub(ConnectFlowVersionDeleteClient.prototype, 'assessVersions')
      .rejects(new Error('No deletion-assessment route.'));
    sandbox
      .stub(ConnectFlowVersionDeleteClient.prototype, 'deleteVersions')
      .rejects(new Error('No normal /delete route.'));
    submit = sandbox
      .stub(ConnectFlowVersionJobClient.prototype, 'submitBulkDelete')
      .rejects(new Error('Synchronous deletion must not submit a job.'));
    wait = sandbox
      .stub(FlowVersionDeleteJobWaitService.prototype, 'wait')
      .rejects(new Error('Synchronous deletion must not wait for a job.'));
  });
  afterEach(() => {
    expect(submit.called || wait.called, 'default normal deletion must not submit or poll jobs').to.equal(false);
    sandbox.restore();
    process.exitCode = originalExitCode;
    if (originalIsTTY) Object.defineProperty(process.stdin, 'isTTY', originalIsTTY);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (originalOutputTTY) Object.defineProperty(process.stdout, 'isTTY', originalOutputTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!originalSignalListeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
  });

  it('shows progress before connecting and stops before displaying the list preview', async () => {
    createOrg.callsFake(async () => {
      expect(spinner.start.calledOnceWithExactly('Preparing Flow version preview')).to.equal(true);
      expect(spinner.stop.called).to.equal(false);
      return { getConnection, getUsername: () => 'poc@example.com' };
    });
    planStub.callsFake(async () => {
      expect(spinner.stop.called).to.equal(false);
      return plan;
    });
    await runNormal([...args, '--dry-run']);
    expect(spinner.stop.calledBefore(log)).to.equal(true);
    expect(execute.called || submit.called || confirm.called).to.equal(false);
  });

  it('stops progress and reports connection errors without preparing or deleting versions', async () => {
    createOrg.rejects(new SfError('The target org could not be reached.', 'ORG_CONNECTION_FAILED'));
    await expectError([...args, '--dry-run'], 'could not be reached');
    expect(spinner.stop.calledWithExactly('Failed')).to.equal(true);
    expect(planStub.called || getConnection.called || execute.called || submit.called || log.called).to.equal(false);
  });

  it('stops progress after a failed list read without rendering a preview or deleting', async () => {
    planStub.rejects(new FlowVersionError('ERROR_HTTP_503', 'The target org service is unavailable.'));
    await expectError([...args, '--dry-run'], 'service is unavailable');
    expect(spinner.stop.calledWithExactly('Failed')).to.equal(true);
    expect(execute.called || submit.called || confirm.called || log.called).to.equal(false);
  });

  it('reports failed org discovery instead of treating the fallback API as unsupported', async () => {
    const discovery = sandbox.stub().rejects({ statusCode: 503, message: 'Service unavailable.' });
    getConnection.returns({ getApiVersion: () => '50.0', retrieveMaxApiVersion: discovery });
    const error = await expectError([...args, '--dry-run'], 'Could not connect to the target org');
    expect((error as SfError).name).to.equal('FLOW_ORG_CONNECTION_FAILED');
    expect(discovery.calledOnce).to.equal(true);
    expect(spinner.stop.calledWithExactly('Failed')).to.equal(true);
    expect(planStub.called || execute.called || submit.called || log.called).to.equal(false);
  });

  it('forwards Flow, namespace, repeated selection and API values to a list-only plan', async () => {
    plan.flowName = 'Receipt_Reconciliation';
    plan.namespace = 'billing';
    const result = await runNormal([
      '-o',
      'source',
      '-f',
      'Receipt_Reconciliation',
      '--namespace',
      'billing',
      '--versions',
      '2,4-6',
      '--api-version',
      '69.0',
      '--dry-run',
    ]);
    expect(
      planStub.calledOnceWithExactly(
        { flowName: 'Receipt_Reconciliation', namespace: 'billing', versions: '2,4-6' },
        { preview: false }
      )
    ).to.equal(true);
    expect(getConnection.calledOnceWithExactly('69.0')).to.equal(true);
    expect(result).not.to.have.property('plan');
    expect(String(log.firstCall.args[0])).to.include('billing__Receipt_Reconciliation');
    expect(submit.called || wait.called).to.equal(false);
  });

  for (const values of [[], ['--json'], ['--dry-run'], ['--dry-run', '--no-prompt', '--json']]) {
    it(`returns only a list preview without a job for ${values.join(' ') || 'headless execution'}`, async () => {
      const result = await runNormal([...args, ...values]);
      expect(result.dryRun).to.equal(true);
      expect(result.results.every((row) => row.outcome === undefined)).to.equal(true);
      expect(planStub.firstCall.args[1]).to.deep.equal({ preview: false });
      expect(submit.called || wait.called || confirm.called).to.equal(false);
      expect(result).not.to.have.any.keys('plan', 'deletion', 'jobId');
      expect(process.exitCode).to.equal(0);
    });
  }

  it('previews JSON even in a terminal unless noninteractive approval was explicit', async () => {
    setInteractive(true);
    await runNormal([...args, '--json']);
    expect(submit.called || wait.called || confirm.called || log.called || logToStderr.called).to.equal(false);
    expect(logJson.calledOnce).to.equal(true);
  });

  describe('selection of every existing version', () => {
    const allArgs = ['--target-org', 'source', '--flow', 'Invoice_Approval', '--versions', '1-6'];
    const selectAllVersions = (): void => {
      plan.requestedVersions = [1, 2, 3, 4, 5, 6];
      plan.versions = plan.requestedVersions.map(targetFixture);
      plan.availableVersionCount = 6;
      deletion = deletionFixture(plan);
    };

    it('warns about the keep-one batch check without presenting every eligible version as a promised deletion', async () => {
      selectAllVersions();
      const before = structuredClone(plan);
      const result = await runNormal([...allArgs, '--dry-run']);
      expect(warn.calledOnce).to.equal(true);
      expect(String(warn.firstCall.args[0]))
        .to.include('all 6 existing versions')
        .and.include('At least one version must remain')
        .and.include('not the batch outcome');
      const output = log
        .getCalls()
        .map((call) => String(call.args[0]))
        .join('\n');
      expect(output).to.include('Eligible').and.not.include('Would delete').and.not.include('LAST_VERSION');
      expect(result.results.every((row) => row.action === 'delete' && row.deletable === true)).to.equal(true);
      expect(result.results.every((row) => row.reasonCode === null && !row.blockingReasons)).to.equal(true);
      expect(result.summary.blocked).to.equal(0);
      expect(plan).to.deep.equal(before);
      expect(execute.called || submit.called || confirm.called).to.equal(false);
    });

    it('includes the notice in the standard JSON warnings envelope while preserving Core list facts', async () => {
      selectAllVersions();
      warn.restore();
      const result = await runNormal([...allArgs, '--dry-run', '--json']);
      const envelope = logJson.firstCall.args[0] as { warnings: string[]; result: FlowVersionCommandResult };
      expect(envelope.warnings).to.have.length(1);
      expect(envelope.warnings[0])
        .to.include('all 6 existing versions')
        .and.include('At least one version must remain');
      expect(envelope.result).to.deep.equal(result);
      expect(result.results.every((row) => row.action === 'delete' && row.deletable === true)).to.equal(true);
      expect(JSON.stringify(result)).not.to.include('LAST_VERSION');
      expect(result.summary.blocked).to.equal(0);
      expect(log.called || execute.called || submit.called || confirm.called).to.equal(false);
      expect(validateReport(result), JSON.stringify(validateReport.errors)).to.equal(true);
    });

    it('does not warn when eligible requested versions are only a subset of the Flow', async () => {
      await runNormal([...args, '--dry-run']);
      expect(warn.called).to.equal(false);
      expect(String(log.firstCall.args[0])).to.include('Would delete');
    });

    for (const outcome of ['BLOCKED', 'ERROR'] as const) {
      it(`does not imply that the all-pass keep-one rule applies when an existing version is ${outcome}`, async () => {
        selectAllVersions();
        const selected = plan.versions[0];
        selected.deletable = false;
        selected.assessment = {
          versionId: selected.versionId!,
          outcome,
          reasonCode: outcome === 'BLOCKED' ? 'ACTIVE_VERSION' : 'OPERATIONAL',
          message: outcome === 'BLOCKED' ? 'The active version cannot be deleted.' : null,
          evidence: [],
        };
        await runNormal([...allArgs, '--dry-run']);
        expect(warn.called).to.equal(false);
        expect(String(log.firstCall.args[0])).to.include('Would delete').and.not.include('LAST_VERSION');
        expect(execute.called || submit.called || confirm.called).to.equal(false);
      });
    }

    it('still identifies the complete resolved selection when an extra requested number is missing', async () => {
      selectAllVersions();
      const missing = targetFixture(9);
      missing.versionId = null;
      missing.assessment = null;
      missing.error = { code: 'VERSION_NOT_FOUND', message: 'Version 9 does not exist.' };
      plan.requestedVersions.push(9);
      plan.versions.push(missing);
      const result = await runNormal([...allArgs, '--versions', '9', '--dry-run']);
      expect(warn.calledOnce).to.equal(true);
      expect(String(warn.firstCall.args[0])).to.include('all 6 existing versions');
      expect(String(log.firstCall.args[0])).to.include('Eligible').and.include('Version 9 does not exist.');
      expect(result.results.at(-1)?.error).to.equal('Version 9 does not exist.');
      expect(result.summary.failed).to.equal(1);
      expect(JSON.stringify(result)).not.to.include('LAST_VERSION');
      expect(execute.called || submit.called || confirm.called).to.equal(false);
    });

    it('submits the complete approved selection and displays the actual Core LAST_VERSION result', async () => {
      selectAllVersions();
      deletion.outcome = 'PARTIAL';
      Object.assign(deletion.results[5], {
        state: 'BLOCKED',
        targetDeleted: false,
        coreResult: {
          versionId: plan.versions[5].versionId,
          outcome: 'BLOCKED',
          reasonCode: 'LAST_VERSION',
          message: 'The Flow must retain at least one version.',
          evidence: [],
        },
      });
      const result = await runNormal([...allArgs, '--no-prompt', '--json']);
      expect(warn.calledOnce).to.equal(true);
      expect(execute.calledOnceWithExactly(plan)).to.equal(true);
      expect(plan.versions).to.have.length(6);
      expect(plan.versions.every((row) => row.deletable === true && row.assessment?.outcome === 'PASS')).to.equal(true);
      expect(result.summary).to.include({ succeeded: 5, blocked: 1 });
      expect(result.results[5].blockingReasons?.[0].code).to.equal('LAST_VERSION');
      expect(process.exitCode).to.equal(68);
    });
  });

  it('shows the list preview before its one-minute default-no prompt, then cancels without submitting', async () => {
    setInteractive(true);
    const result = await runNormal(args);
    expect(log.calledBefore(confirm)).to.equal(true);
    expect(confirm.firstCall.args[0]).to.include({ ms: 60_000, defaultAnswer: false });
    expect(submit.called || wait.called).to.equal(false);
    expect(result).not.to.have.property('jobId');
    expect(process.exitCode).to.equal(1);
  });

  it('returns confirmation timeout 69 without creating a job', async () => {
    setInteractive(true);
    confirm.rejects(new ConfirmationTimeoutError());
    await runNormal(args);
    expect(submit.called || wait.called).to.equal(false);
    expect(process.exitCode).to.equal(69);
  });

  it('executes one synchronous bulk deletion after interactive confirmation', async () => {
    setInteractive(true);
    confirm.resolves(true);
    const result = await runNormal(args);
    expect(confirm.calledBefore(execute)).to.equal(true);
    expect(execute.calledOnceWithExactly(plan)).to.equal(true);
    const prompt = confirm.firstCall.args[0] as { message: string };
    expect(prompt.message).to.match(/delet/i).and.not.to.include('Queue');
    expect(result).to.include({ dryRun: false });
    expect(result).not.to.have.any.keys('jobId', 'jobStatus', 'status', 'jobError', 'versions');
    expect(result.results[0].outcome).to.equal('succeeded');
    expect(result.summary.succeeded).to.equal(1);
    expect(process.exitCode).to.equal(0);
    expect(validateReport(result), JSON.stringify(validateReport.errors)).to.equal(true);
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output).to.include('DELETED').and.not.to.include('Job ID:').and.not.to.include('MASKED');
  });

  for (const approval of ['--no-prompt', '-p', '--yes', '-y']) {
    it(`approval ${approval} authorizes one synchronous bulk deletion without prompting`, async () => {
      const result = await runNormal([...args, approval, '--json']);
      expect(execute.calledOnceWithExactly(plan)).to.equal(true);
      expect(confirm.called || log.called || logToStderr.called).to.equal(false);
      expect(logJson.calledOnce).to.equal(true);
      expect(result.summary.succeeded).to.equal(1);
      expect(result).not.to.have.property('jobId');
    });
  }

  it('passes the complete unchanged plan, including list blockers, to synchronous execution', async () => {
    plan.requestedVersions = [1, 2, 3];
    plan.versions = [1, 2, 3].map(targetFixture);
    blockTarget(plan.versions[0], 'HAS_INTERVIEWS', 'Saved interviews remain.');
    blockTarget(plan.versions[1], 'ACTIVE_VERSION', 'The active version cannot be deleted.');
    deletion = deletionFixture(plan);
    const result = await runNormal([
      '-o',
      'source',
      '-f',
      'Invoice_Approval',
      '--versions',
      '1-3',
      '--no-prompt',
      '--json',
    ]);
    expect(execute.calledOnceWithExactly(plan)).to.equal(true);
    expect(plan.versions).to.have.length(3);
    expect(result.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'succeeded', 'succeeded']);
    expect(result.summary.succeeded).to.equal(3);
  });

  it('preserves a missing selection beside a successful version and returns partial exit 68', async () => {
    const missing = targetFixture(9);
    missing.versionId = null;
    missing.assessment = null;
    missing.error = { code: 'VERSION_NOT_FOUND', message: 'Version 9 does not exist.' };
    plan.requestedVersions = [2, 9];
    plan.versions.push(missing);
    deletion = deletionFixture(plan);
    Object.assign(deletion.results[1], {
      state: 'FAILED',
      targetDeleted: false,
      source: 'RESOLUTION',
      coreResult: null,
      error: missing.error,
    });
    const result = await runNormal([...args, '--no-prompt', '--json']);
    expect(execute.calledOnceWithExactly(plan)).to.equal(true);
    expect(result.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'failed']);
    expect(result.results[1].error).to.equal('Version 9 does not exist.');
    expect(process.exitCode).to.equal(68);
  });

  it('stops at the failed preview when every selected version is missing', async () => {
    setInteractive(true);
    plan.versions[0].versionId = null;
    plan.versions[0].assessment = null;
    plan.versions[0].error = { code: 'VERSION_NOT_FOUND', message: 'Version 2 does not exist.' };
    execute.rejects(new Error('An unresolved selection must not enter SDK execution.'));
    const result = await runNormal(args);
    expect(confirm.called || execute.called || submit.called || wait.called).to.equal(false);
    expect(result.results[0].error).to.equal('Version 2 does not exist.');
    expect(result.results[0]).not.to.have.property('outcome');
    expect(result.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 1, unconfirmed: 0 });
    expect(result).not.to.have.property('jobId');
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output).to.include('Preview deletion of 1 versions').and.include('Would fail');
    expect(output).to.include('Version 2 does not exist.');
    expect(output).to.include(
      'Preview failed: none of the requested version numbers exist in the selected Flow. No deletion requests were sent.'
    );
    expect(output).not.to.include('Deleting 1 versions').and.not.to.include('0 succeeded');
    expect(validateReport(result), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('cannot bypass a wholly missing selection with JSON approval or invent execution outcomes', async () => {
    plan.requestedVersions = [2, 9];
    plan.versions = plan.requestedVersions.map((number) => {
      const target = targetFixture(number);
      target.versionId = null;
      target.assessment = null;
      target.error = { code: 'VERSION_NOT_FOUND', message: `Version ${number} does not exist.` };
      return target;
    });
    execute.rejects(new Error('An unresolved selection must not enter SDK execution.'));
    const result = await runNormal([...args, '--versions', '9', '--no-prompt', '--json']);
    expect(confirm.called || execute.called || submit.called || wait.called).to.equal(false);
    expect(result.dryRun).to.equal(false);
    expect(result.results).to.deep.equal([
      { versionNumber: 2, error: 'Version 2 does not exist.' },
      { versionNumber: 9, error: 'Version 9 does not exist.' },
    ]);
    expect(result.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 2, unconfirmed: 0 });
    expect(result).not.to.have.any.keys('jobId', 'jobStatus', 'status', 'versions');
    expect(log.called || logToStderr.called).to.equal(false);
    expect(logJson.calledOnce).to.equal(true);
    expect(validateReport(result), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  for (const previewFlags of [['--dry-run'], ['--json'], ['--dry-run', '--no-prompt', '--json']]) {
    it(`preserves preview-only behavior for missing versions with ${previewFlags.join(' ')}`, async () => {
      plan.versions[0].versionId = null;
      plan.versions[0].assessment = null;
      plan.versions[0].error = { code: 'VERSION_NOT_FOUND', message: 'Version 2 does not exist.' };
      const result = await runNormal([...args, ...previewFlags]);
      expect(result.dryRun).to.equal(true);
      expect(result.results[0]).to.include({ versionNumber: 2, error: 'Version 2 does not exist.' });
      expect(result.results[0]).not.to.have.property('outcome');
      expect(result.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 1, unconfirmed: 0 });
      expect(confirm.called || execute.called || submit.called || wait.called).to.equal(false);
      expect(validateReport(result), JSON.stringify(validateReport.errors)).to.equal(true);
      expect(process.exitCode).to.equal(0);
    });
  }

  it('uses synchronous per-version blockers and their reasons without inventing deletion success', async () => {
    Object.assign(deletion.results[0], {
      state: 'BLOCKED',
      targetDeleted: false,
      coreResult: {
        versionId: plan.versions[0].versionId!,
        outcome: 'BLOCKED',
        reasonCode: 'HAS_INTERVIEWS',
        message: 'HAS_INTERVIEWS',
        evidence: [],
      },
      error: { code: 'HAS_INTERVIEWS', message: 'HAS_INTERVIEWS' },
    });
    const result = await runNormal([...args, '--no-prompt', '--json']);
    expect(result.summary).to.include({ succeeded: 0, blocked: 1 });
    expect(result.results[0].outcome).to.equal('blocked');
    expect(result.results[0].blockingReasons?.[0]?.code).to.equal('INTERVIEWS');
    expect(process.exitCode).to.equal(1);
  });

  for (const json of [false, true]) {
    it(`keeps a lost synchronous acknowledgement unconfirmed without a job in ${
      json ? 'JSON' : 'console'
    }`, async () => {
      Object.assign(deletion.results[0], {
        state: 'UNKNOWN',
        targetDeleted: null,
        coreResult: null,
        error: { code: 'UNKNOWN_DELETE_OUTCOME', message: 'No confirmed response for this version.' },
      });
      const result = await runNormal([...args, '--no-prompt', ...(json ? ['--json'] : [])]);
      expect(result).not.to.have.any.keys('jobId', 'jobStatus', 'status', 'jobError', 'versions');
      expect(result.results[0].outcome).to.equal('unconfirmed');
      expect(result.summary.succeeded).to.equal(0);
      expect(execute.calledOnce).to.equal(true);
      expect(process.exitCode).to.equal(1);
      if (!json) {
        const output = log
          .getCalls()
          .map((call) => String(call.args[0]))
          .join('\n');
        expect(output).to.include('Reconcile the exact selected versions with flow version list or Setup');
        expect(output).not.to.include('Check the job report').and.not.to.include('flow version job report');
      }
    });
  }

  it('reports the synchronous platform failure reason in JSON and console', async () => {
    const reason = 'This version was rejected because a saved interview still references it.';
    Object.assign(deletion.results[0], {
      state: 'FAILED',
      targetDeleted: false,
      coreResult: {
        versionId: plan.versions[0].versionId!,
        outcome: 'ERROR',
        reasonCode: 'DELETE_ERROR',
        message: reason,
        evidence: [],
      },
      error: { code: 'DELETE_ERROR', message: reason },
    });
    const result = await runNormal([...args, '--no-prompt']);
    expect(result.results[0]).to.include({ outcome: 'failed', error: reason });
    expect(result).not.to.have.any.keys('jobId', 'jobStatus', 'status', 'jobError', 'versions');
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output).to.include('FAILED').and.include(reason).and.not.to.include('Job status:');
    expect(process.exitCode).to.equal(1);
  });

  it('does not retry a synchronous execution failure or silently queue a job', async () => {
    execute.rejects(new FlowVersionError('DELETE_REQUEST_FAILED', 'Synchronous deletion failed.'));
    const error = await expectError([...args, '--no-prompt', '--json']);
    expect(error.message).to.equal('Synchronous deletion failed.');
    expect(execute.calledOnce).to.equal(true);
    expect(process.exitCode).not.to.equal(0);
  });

  it('never submits after list resolution fails', async () => {
    planStub.rejects(new SfError('Unable to list the selected Flow.', 'LIST_REQUEST_FAILED'));
    await expectError([...args, '--no-prompt'], 'Unable to list');
    expect(submit.called || wait.called || confirm.called).to.equal(false);
  });

  for (const executionFlags of [[], ['--async']]) {
    it(`reports list-service unavailability before ${
      executionFlags.length ? 'async' : 'synchronous'
    } deletion`, async () => {
      planStub.restore();
      const request = sandbox.stub().rejects(
        Object.assign(new Error('<html>https://private.invalid/?sid=private-response-value</html>'), {
          errorCode: 'ERROR_HTTP_503',
        })
      );
      getConnection.returns({
        getApiVersion: () => '69.0',
        getAuthInfoFields: () => ({ orgId: plan.orgId }),
        request,
      });

      const error = await expectError([...args, ...executionFlags, '--no-prompt']);
      expect((error as SfError).code).to.equal('ERROR_HTTP_503');
      expect((error as SfError).exitCode).to.equal(1);
      expect(error.message).to.equal(
        "The target org's Flow version service is unavailable (HTTP 503). Check the selected org and server availability, then try again."
      );
      expect(error.message).not.to.match(/<html>|private\.invalid|private-response-value|sid=/i);
      expect(request.calledOnce).to.equal(true);
      expect(request.firstCall.args[0]).to.include({
        method: 'POST',
        url: '/connect/interaction/flow-versions/list',
      });
      expect(confirm.called || execute.called || submit.called || wait.called).to.equal(false);
      expect(log.called || logJson.called).to.equal(false);
    });
  }

  for (const code of ['INVALID_IDENTIFIER', 'INVALID_SELECTION', 'SELECTION_TOO_LARGE']) {
    it(`maps SDK input validation ${code} to usage exit 2`, async () => {
      planStub.rejects(new FlowVersionError(code, 'Invalid selection.'));
      const error = await expectError([...args, '--no-prompt']);
      expect((error as SfError).exitCode).to.equal(2);
      expect(submit.called || wait.called).to.equal(false);
    });
  }

  for (const selection of [['1-201'], ['1-200', '201']]) {
    it(`rejects more than 200 joined versions before reading or submitting: ${selection.join(',')}`, async () => {
      const commandArgs = ['--target-org', 'source', '--flow', 'Invoice_Approval'];
      for (const versions of selection) commandArgs.push('--versions', versions);
      const error = await expectError([...commandArgs, '--async', '--no-prompt', '--json']);
      expect((error as SfError).name).to.equal('SELECTION_TOO_LARGE');
      expect((error as SfError).exitCode).to.equal(2);
      expect(getConnection.called || planStub.called || confirm.called || execute.called || submit.called).to.equal(
        false
      );
    });
  }

  it('maps a malformed list response to runtime error 1', async () => {
    planStub.rejects(new FlowVersionError('INVALID_INVENTORY', 'Malformed catalog.'));
    const error = await expectError([...args, '--no-prompt']);
    expect((error as SfError).exitCode).to.equal(1);
  });

  describe('bare named arguments', () => {
    const bareArgs = ['target-org', 'source', 'flow', 'Invoice_Approval', 'versions', '2'];
    it('passes the same list-only selection and approval into the actual CLI parser', async () => {
      await runCli(
        ['flow', 'version', 'delete', ...bareArgs, '--dry-run'],
        fileURLToPath(new URL('../../../../package.json', import.meta.url))
      );
      expect(
        planStub.calledOnceWithExactly(
          { flowName: 'Invoice_Approval', versions: '2', namespace: undefined },
          { preview: false }
        )
      ).to.equal(true);
      expect(submit.called || wait.called).to.equal(false);
    });
    it('supports bare namespace and API-version pairs', async () => {
      await runNormal([...bareArgs, 'namespace', 'billing', 'api-version', '69.0', '--dry-run']);
      expect(
        planStub.calledOnceWithExactly(
          { flowName: 'Invoice_Approval', versions: '2', namespace: 'billing' },
          { preview: false }
        )
      ).to.equal(true);
      expect(getConnection.calledOnceWithExactly('69.0')).to.equal(true);
    });
    for (const commandArgs of [
      ['--target-org', 'source', 'flow', 'Invoice_Approval', '--versions', '2'],
      ['target-org', 'source', '-f', 'Invoice_Approval', 'versions', '2'],
      ['versions', '2', '--flow=Invoice_Approval', 'target-org', 'source'],
    ]) {
      it(`accepts mixed standard flags and bare pairs: ${commandArgs.join(' ')}`, async () => {
        const result = await runNormal([...commandArgs, '--yes']);

        expect(planStub.calledOnceWith({ flowName: 'Invoice_Approval', versions: '2', namespace: undefined })).to.equal(
          true
        );
        expect(createOrg.calledWithExactly({ aliasOrUsername: 'source' })).to.equal(true);
        expect(execute.calledOnce).to.equal(true);
        expect(wait.called).to.equal(false);
        expect(result.summary.succeeded).to.be.greaterThan(0);
      });
    }

    for (const value of ['flow', 'versions', 'target-org']) {
      it(`preserves ${value} as a value in bare pairs`, async () => {
        const error = await expectError(['target-org', value, 'flow', value, 'versions', value, '--dry-run']);

        expect(createOrg.calledWithExactly({ aliasOrUsername: value })).to.equal(true);
        expect((error as SfError).name).to.equal('INVALID_SELECTION');
        expect((error as SfError).exitCode).to.equal(2);
        expect(planStub.called || getConnection.called).to.equal(false);
        expect(submit.called || wait.called || execute.called).to.equal(false);
      });

      it(`preserves ${value} as a standard flag value beside bare pairs`, async () => {
        const error = await expectError(['--target-org', value, '--flow', value, 'versions', value, '--dry-run']);

        expect(createOrg.calledWithExactly({ aliasOrUsername: value })).to.equal(true);
        expect((error as SfError).name).to.equal('INVALID_SELECTION');
        expect((error as SfError).exitCode).to.equal(2);
        expect(planStub.called || getConnection.called).to.equal(false);
        expect(submit.called || wait.called || execute.called).to.equal(false);
      });
    }

    for (const commandArgs of [
      ['-o', 'source', '-f', 'Invoice_Approval', '--versions=2'],
      ['--target-org=source', '--flow=Invoice_Approval', '--versions=2'],
      ['-osource', '-fInvoice_Approval', '--versions', '2'],
    ]) {
      it(`preserves standard shorthand and equals flags: ${commandArgs.join(' ')}`, async () => {
        await runNormal([...commandArgs, '-y']);

        expect(createOrg.calledWithExactly({ aliasOrUsername: 'source' })).to.equal(true);
        expect(planStub.calledOnceWith({ flowName: 'Invoice_Approval', versions: '2', namespace: undefined })).to.equal(
          true
        );
        expect(execute.calledOnce).to.equal(true);
        expect(wait.called).to.equal(false);
        expect(confirm.called).to.equal(false);
        expect(execute.called).to.equal(true);
      });
    }

    it('preserves key-like values consumed by short flags and the standard versions flag', async () => {
      const error = await expectError(['-o', 'flow', '-f', 'versions', '--versions', 'target-org', '--dry-run']);

      expect(createOrg.calledWithExactly({ aliasOrUsername: 'flow' })).to.equal(true);
      expect((error as SfError).name).to.equal('INVALID_SELECTION');
      expect((error as SfError).exitCode).to.equal(2);
      expect(planStub.called || getConnection.called).to.equal(false);
      expect(submit.called || wait.called || execute.called).to.equal(false);
    });

    const malformedCases = [
      { name: 'a missing bare value', commandArgs: ['target-org', 'source', 'flow', 'Invoice_Approval', 'versions'] },
      {
        name: 'a standard flag in place of a bare value',
        commandArgs: ['target-org', 'source', 'flow', '--versions', '2'],
      },
      {
        name: 'a boolean flag in place of a bare value',
        commandArgs: ['target-org', 'source', 'flow', 'Invoice_Approval', 'versions', '--dry-run'],
      },
      { name: 'an unknown bare pair', commandArgs: [...bareArgs, 'unexpected', 'value'] },
      { name: 'unlabelled positional values', commandArgs: ['source', 'Invoice_Approval', '2'] },
      {
        name: 'a bare equals expression',
        commandArgs: ['target-org', 'source', 'flow', 'Invoice_Approval', 'versions=2'],
      },
      { name: 'bare pairs after the end-of-options separator', commandArgs: ['--', ...bareArgs] },
    ];

    for (const { name, commandArgs } of malformedCases) {
      it(`rejects ${name} without executing`, async () => {
        await expectError(['--yes', ...commandArgs]);

        expect(submit.called || wait.called || execute.called).to.equal(false);
        expect(confirm.called).to.equal(false);
      });
    }

    for (const token of ['yes', 'dry-run', 'json', 'help']) {
      it(`does not treat bare ${token} as a boolean flag alias`, async () => {
        await expectError([...bareArgs, '--yes', token]);

        expect(planStub.called).to.equal(false);
        expect(submit.called || wait.called || execute.called).to.equal(false);
        expect(confirm.called).to.equal(false);
      });
    }

    const duplicateCases = [
      { name: 'bare Flow pairs', commandArgs: [...bareArgs, 'flow', 'Another_Flow'] },
      { name: 'bare target-org pairs', commandArgs: [...bareArgs, 'target-org', 'other'] },
      { name: 'a bare Flow pair and --flow', commandArgs: [...bareArgs, '--flow', 'Another_Flow'] },
      { name: '--flow and a bare Flow pair', commandArgs: [...args, 'flow', 'Another_Flow'] },
      { name: 'a bare Flow pair and -f', commandArgs: [...bareArgs, '-f', 'Another_Flow'] },
      { name: 'a bare Flow pair and --flow=', commandArgs: [...bareArgs, '--flow=Another_Flow'] },
      { name: 'a bare target-org pair and -o', commandArgs: [...bareArgs, '-o', 'other'] },
      { name: 'standard --flow flags', commandArgs: [...args, '--flow', 'Another_Flow'] },
      { name: '--flow and -f', commandArgs: [...args, '-f', 'Another_Flow'] },
      { name: 'standard --target-org flags', commandArgs: [...args, '--target-org=other'] },
      { name: 'standard namespace flags', commandArgs: [...args, '--namespace', 'billing', '--namespace=other'] },
      { name: 'standard API-version flags', commandArgs: [...args, '--api-version', '67.0', '--api-version=66.0'] },
    ];

    for (const { name, commandArgs } of duplicateCases) {
      it(`rejects duplicate singleton options expressed as ${name} before planning or execution`, async () => {
        await expectError([...commandArgs, '--yes']);

        expect(planStub.called).to.equal(false);
        expect(submit.called || wait.called || execute.called).to.equal(false);
        expect(confirm.called).to.equal(false);
      });
    }
  });

  for (const values of [
    ['--versions', '3', '--versions', '4', '--versions', '7-12'],
    ['versions', '3,4', '--versions', '7-12'],
  ]) {
    it(`accepts repeated version values without absorbing following bare pairs: ${values.join(' ')}`, async () => {
      await runNormal([...values, 'flow', 'Invoice_Approval', 'target-org', 'source', '--dry-run']);
      expect(planStub.firstCall.args[0]).to.include({ versions: '3,4,7-12', flowName: 'Invoice_Approval' });
      expect(submit.called || wait.called).to.equal(false);
    });
  }

  it('preserves key-like values after combined compatibility short flags', async () => {
    await runNormal(['-yo', 'flow', 'flow', 'Invoice_Approval', 'versions', '2']);
    expect(createOrg.calledWithExactly({ aliasOrUsername: 'flow' })).to.equal(true);
    expect(planStub.firstCall.args[0]).to.include({ flowName: 'Invoice_Approval', versions: '2' });
    expect(execute.calledOnce).to.equal(true);
  });

  it('shows raw C1 eligibility and reasons while retaining server saved-interview count zero', () => {
    blockTarget(plan.versions[0], 'HAS_INTERVIEWS', 'Saved interview list reason.');
    plan.versions[0].savedInterviewCount = 0;
    const output = formatVersionDeleteReport(commandReportFixture(plan));
    expect(output).to.include('INTERVIEWS (0)');
    expect(output).to.include('Saved interview list reason.');
    expect(output).to.include('false');
    expect(plan.versions[0].savedInterviewCount).to.equal(0);
  });

  it('does not calculate an interview count when C1 savedInterviewCount is null', () => {
    blockTarget(plan.versions[0], 'HAS_INTERVIEWS', 'Saved interviews remain.');
    plan.versions[0].savedInterviewCount = null;
    plan.versions[0].assessment!.evidence = [
      {
        sourceId: '0Fo000000000001CAA',
        sourceType: 'FlowInterview',
        sourceName: 'Hidden interview',
        targetKind: 'VERSION',
        targetId: plan.versions[0].versionId!,
        targetName: null,
        channels: ['SETUP_RESTRICT'],
        interviewRoles: ['PERSISTED_REFERENCE'],
        detailsRedacted: true,
      },
    ];
    const output = formatVersionDeleteReport(commandReportFixture(plan));
    expect(output).to.include('INTERVIEWS');
    expect(output).not.to.include('INTERVIEWS (1)');
    expect(output).not.to.include('Hidden interview');
    expect(plan.versions[0].savedInterviewCount).to.equal(null);
  });

  for (const code of ['ACTIVE_VERSION', 'LAST_VERSION']) {
    for (const count of [0, 7]) {
      it(`does not display interview total ${count} beside ${code}`, () => {
        blockTarget(plan.versions[0], code, 'This version cannot be deleted.');
        plan.versions[0].savedInterviewCount = count;
        const output = formatVersionDeleteReport(commandReportFixture(plan));
        expect(output).to.include(`${code}: This version cannot be deleted.`);
        expect(output).not.to.include(`${code} (${count})`);
        expect(plan.versions[0].savedInterviewCount).to.equal(count);
      });
    }
  }

  it('decodes preview messages once without changing identities or JSON facts', () => {
    const report = commandReportFixture(plan);
    report.targetOrg = 'unit&amp;test@example.invalid';
    const message = 'This version can&#39;t delete &lt;items&gt; &amp; keeps &amp;lt;literal&amp;gt;.';
    blockTarget(plan.versions[0], 'ACTIVE_VERSION', message);
    const before = structuredClone(report);
    const output = formatVersionDeleteReport(report);
    expect(output).to.include("This version can't delete <items> & keeps &lt;literal&gt;.");
    expect(output).to.include(report.targetOrg);
    expect(report).to.deep.equal(before);
  });

  for (const outcome of ['BLOCKED', 'ERROR'] as const) {
    it(`decodes ${outcome} execution messages without changing the Core result`, () => {
      const report = commandReportFixture(plan);
      report.dryRun = false;
      report.confirmed = true;
      report.outcome = 'FAILED';
      report.deletion = deletionFixture(plan);
      const result = report.deletion.results[0];
      result.state = outcome === 'BLOCKED' ? 'BLOCKED' : 'FAILED';
      result.targetDeleted = false;
      result.coreResult = {
        versionId: result.versionId!,
        outcome,
        reasonCode: outcome === 'BLOCKED' ? 'ACTIVE_VERSION' : 'DELETE_ERROR',
        message: 'This version can&#39;t be deleted.',
        evidence: [],
      };
      const before = structuredClone(report);
      expect(formatVersionDeleteReport(report)).to.include("This version can't be deleted.");
      expect(report).to.deep.equal(before);
    });
  }

  it('sanitizes encoded terminal controls after decoding a preview message', () => {
    blockTarget(plan.versions[0], 'ACTIVE_VERSION', 'Before&#x1b;[31mred&#x1b;[0m&#10;after&#x202e;control');
    const output = formatVersionDeleteReport(commandReportFixture(plan));
    expect(output).to.include('Beforered after control');
    for (const control of ['\u001b', '\u202e']) expect(output).not.to.include(control);
  });

  for (const json of [false, true]) {
    for (const phase of ['planning', 'execution']) {
      it(`${json ? 'preserves JSON' : 'decodes console'} SDK ${phase} error text`, async () => {
        const message = 'This version can&#39;t be deleted.&#x1b;[31m&#10;';
        const failure = new FlowVersionError('DELETE_REQUEST_FAILED', message);
        (phase === 'planning' ? planStub : execute).rejects(failure);
        const error = await expectError([...args, '--no-prompt', ...(json ? ['--json'] : [])]);
        expect(error.message).to.equal(json ? message : "This version can't be deleted. ");
        expect(failure.message).to.equal(message);
        expect(confirm.called).to.equal(false);
      });
    }
  }

  it('sanitizes terminal controls without changing C1 preview data', () => {
    const report = commandReportFixture(plan);
    report.targetOrg = '\u001b[31morg\u001b[0m\u202E@example.invalid';
    blockTarget(plan.versions[0], 'FUTURE_REASON', 'Before\u001b]0;title\u0007after\u200Bcontrol');
    const output = formatVersionDeleteReport(report);
    for (const control of ['\u001b', '\u202E', '\u200B']) expect(output).not.to.include(control);
    expect(output).to.include('org @example.invalid').and.include('Beforeafter control');
    expect(report.targetOrg).to.include('\u001b');
  });

  it('validates the public list preview and rejects private internals or invented outcomes', async () => {
    const preview = await runNormal([...args, '--dry-run', '--json']);
    expect(validateReport(preview), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(validateReport({ ...preview, plan })).to.equal(false);
    expect(validateReport({ ...preview, outcome: 'DELETED' })).to.equal(false);
  });
});
