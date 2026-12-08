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
import { Org, type Connection, type SfError } from '@salesforce/core';
import {
  ConnectFlowVersionForceDeleteClient,
  FlowVersionDeleteService,
  FlowVersionForceDeleteService,
  FlowVersionError,
  type FlowVersionForceDeletePlan,
  type FlowVersionForceDeleteResult,
} from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import FlowVersionDelete from '../../../../src/commands/flow/version/delete.js';
import {
  formatVersionForceDeleteReport,
  runForceVersionDeletion,
  type FlowVersionForceDeleteCommandReport,
} from '../../../../src/services/flowVersionForceDeletion.js';
import { ForceDeleteConfirmationPrompt } from '../../../../src/ux/forceDeleteConfirmation.js';
import { ConfirmationPrompt } from '../../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../../src/ux/confirmationTimeout.js';
import { type FlowVersionForceCommandResult } from '../../../../src/reporters/flowVersionPublicReport.js';

const schema = JSON.parse(
  readFileSync(new URL('../../../../schemas/flow-version-delete.json', import.meta.url), 'utf8')
) as object;
const validateReport = new Ajv({ allErrors: true }).compile(schema);

const planFixture = (): FlowVersionForceDeletePlan => ({
  contractVersion: '1',
  orgId: '00D000000000001EAA',
  definitionId: '300xx000000bojNAAQ',
  versionId: '301xx000003Ga19AAC',
  flowName: 'Invoice_Approval',
  namespace: null,
  versionNumber: 2,
  versionStatus: 'Draft',
  availableVersionCount: 4,
  impact: {
    flowVersionId: '301xx000003Ga19AAC',
    versionNumber: 2,
    dryRun: true,
    outcome: 'SUCCESS',
    blockers: [],
    interviewCount: 4,
    interviewCountsByStatus: [
      { status: 'VersionPaused', count: 2 },
      { status: 'Error', count: 1 },
      { status: 'Autosaved', count: 1 },
    ],
    runningInterviewCount: 0,
    orchestrationInterviewCount: 1,
    autosavedInterviewCount: 1,
    autosaveStatusRecordCount: 3,
    jobId: null,
    status: null,
  },
  executionBlockers: [],
});

const resultFixture = (plan: FlowVersionForceDeletePlan): FlowVersionForceDeleteResult => ({
  contractVersion: '1',
  mode: 'FORCE',
  orgId: plan.orgId,
  definitionId: plan.definitionId,
  versionId: plan.versionId,
  flowName: plan.flowName,
  namespace: plan.namespace,
  versionNumber: plan.versionNumber,
  state: 'QUEUED',
  source: 'BACKEND',
  targetDeleted: null,
  jobId: '08P000000000001',
  status: 'QUEUED',
  response: { ...plan.impact, dryRun: false, jobId: '08P000000000001', status: 'QUEUED' },
  error: null,
});

const runForce = async (args: string[]): Promise<FlowVersionForceCommandResult> => {
  const result = await FlowVersionDelete.run(args);
  if ('mode' in result || !('jobId' in result)) throw new Error('Expected a force-delete report.');
  return result;
};

describe('flow version delete --force command', () => {
  const sandbox = sinon.createSandbox();
  const args = ['--target-org', 'source', '--flow', 'Invoice_Approval', '--versions', '2', '--force'];
  let plan: FlowVersionForceDeletePlan;
  let result: FlowVersionForceDeleteResult;
  let preview: sinon.SinonStub;
  let execute: sinon.SinonStub;
  let cancel: sinon.SinonStub;
  let confirm: sinon.SinonStub;
  let normalPlan: sinon.SinonStub;
  let normalExecute: sinon.SinonStub;
  let normalConfirm: sinon.SinonStub;
  let getConnection: sinon.SinonStub;
  let request: sinon.SinonStub;
  let log: sinon.SinonStub;
  let logJson: sinon.SinonStub;
  let logToStderr: sinon.SinonStub;
  let originalExitCode: typeof process.exitCode;
  let ttyDescriptors: Array<PropertyDescriptor | undefined>;

  const tty = (stdin = true, stdout = true, stderr = true): void => {
    for (const [stream, interactive] of [
      [process.stdin, stdin],
      [process.stdout, stdout],
      [process.stderr, stderr],
    ] as const)
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: interactive });
  };

  const expectError = async (argv: string[], fragment: string): Promise<Error> => {
    let caught: unknown;
    try {
      await FlowVersionDelete.run(argv);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(Error);
    expect((caught as Error).message).to.include(fragment);
    return caught as Error;
  };

  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    ttyDescriptors = [process.stdin, process.stdout, process.stderr].map((stream) =>
      Object.getOwnPropertyDescriptor(stream, 'isTTY')
    );
    tty();
    plan = planFixture();
    result = resultFixture(plan);
    const ux = stubSfCommandUx(sandbox);
    log = ux.log;
    logJson = ux.logJson;
    logToStderr = ux.logToStderr;
    request = sandbox.stub();
    getConnection = sandbox.stub().callsFake((apiVersion?: string) => ({
      getApiVersion: () => apiVersion ?? '69.0',
      getAuthInfoFields: () => ({ orgId: plan.orgId }),
      tooling: { query: sandbox.stub(), queryMore: sandbox.stub() },
      request,
    }));
    sandbox.stub(Org, 'create').resolves({ getConnection, getUsername: () => 'poc@example.com' } as unknown as Org);
    preview = sandbox.stub(FlowVersionForceDeleteService.prototype, 'preview').resolves(plan);
    execute = sandbox.stub(FlowVersionForceDeleteService.prototype, 'execute').resolves(result);
    cancel = sandbox.stub(FlowVersionForceDeleteService.prototype, 'cancel');
    confirm = sandbox.stub(ForceDeleteConfirmationPrompt.prototype, 'confirm').resolves(false);
    normalPlan = sandbox.stub(FlowVersionDeleteService.prototype, 'plan');
    normalExecute = sandbox.stub(FlowVersionDeleteService.prototype, 'execute');
    normalConfirm = sandbox.stub(ConfirmationPrompt.prototype, 'confirm');
  });

  afterEach(() => {
    sandbox.restore();
    process.exitCode = originalExitCode;
    for (const [index, stream] of [process.stdin, process.stdout, process.stderr].entries()) {
      const descriptor = ttyDescriptors[index];
      if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
      else Reflect.deleteProperty(stream, 'isTTY');
    }
  });

  it('routes dry-run only through force preview and returns the new report schema', async () => {
    const report = await runForce([...args, '--dry-run']);
    expect(log.firstCall.args[0])
      .to.include('Outcome: PREVIEWED')
      .and.include('No force-delete execution request has been sent.')
      .and.not.include('Confirm below to queue force deletion');
    expect(
      preview.calledOnceWithExactly({ flowName: 'Invoice_Approval', versionNumber: 2, namespace: undefined })
    ).to.equal(true);
    expect(report).to.include({ flow: 'Invoice_Approval', dryRun: true });
    expect(report.results[0]).not.to.have.property('outcome');
    expect(report).not.to.have.property('execution');
    expect(report).not.to.have.property('plan');
    expect(
      confirm.called ||
        execute.called ||
        normalPlan.called ||
        normalExecute.called ||
        normalConfirm.called ||
        request.called
    ).to.equal(false);
    expect(cancel.calledOnceWithExactly(plan)).to.equal(true);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(process.exitCode).to.equal(0);
  });

  for (const expression of [
    '1,2',
    '1-1',
    '1-3',
    '0',
    '01',
    '-2',
    '2.5',
    '9007199254740992',
    Array.from({ length: 51 }, (_, i) => i + 1).join(','),
  ]) {
    it(`rejects a non-single version expression ${expression} before opening a connection`, async () => {
      await expectError(
        ['--target-org', 'source', '--flow', 'Invoice_Approval', '--versions', expression, '--force'],
        'exactly one positive version'
      );
      expect(getConnection.called || preview.called || execute.called || request.called).to.equal(false);
    });
  }

  for (const selection of [
    ['--target-org', 'source', '--flow', 'Invoice-Approval', '--versions', '2', '--force', '--dry-run'],
    [...args, '--namespace', 'invalid-namespace', '--dry-run'],
  ]) {
    it(`maps actual SDK identifier validation to usage exit 2 before inventory: ${selection.join(' ')}`, async () => {
      preview.restore();
      const failure = await expectError(selection, 'valid Flow API name');
      expect((failure as SfError).code).to.equal('INVALID_IDENTIFIER');
      expect((failure as SfError).exitCode).to.equal(2);
      const connection = getConnection.firstCall.returnValue as {
        tooling: { query: sinon.SinonStub; queryMore: sinon.SinonStub };
      };
      expect(connection.tooling.query.called || connection.tooling.queryMore.called || request.called).to.equal(false);
      expect(execute.called || confirm.called).to.equal(false);
    });
  }

  it('keeps actual malformed inventory from the SDK as runtime exit 1', async () => {
    preview.restore();
    const failure = await expectError([...args, '--dry-run'], 'inventory is invalid');
    expect((failure as SfError).code).to.equal('INVALID_INVENTORY');
    expect((failure as SfError).exitCode).to.equal(1);
    const connection = getConnection.firstCall.returnValue as { tooling: { query: sinon.SinonStub } };
    expect(connection.tooling.query.calledOnce).to.equal(true);
    expect(request.called || execute.called || confirm.called).to.equal(false);
  });

  it('requires interactive input and output before any API call, including dry-run with --yes', async () => {
    tty(false, true, true);
    await expectError([...args, '--dry-run', '--yes'], 'interactive input and output');
    tty(true, false, true);
    await expectError([...args, '--yes'], 'interactive input and output');
    expect(getConnection.called || preview.called || execute.called || confirm.called).to.equal(false);
  });

  for (const extra of [[], ['--dry-run'], ['--no-prompt'], ['--yes', '--dry-run']]) {
    it(`rejects force JSON before inventory or HTTP: ${extra.join(' ') || 'execution'}`, async () => {
      const failure = await expectError([...args, ...extra, '--json'], 'cannot be used with --json');
      expect((failure as SfError).exitCode).to.equal(2);
      expect(getConnection.called || preview.called || execute.called || request.called || confirm.called).to.equal(
        false
      );
    });
  }

  it('rejects repeated versions before opening a connection even when the values are identical', async () => {
    const failure = await expectError([...args, '--versions', '2'], 'exactly one positive version');
    expect((failure as SfError).exitCode).to.equal(2);
    expect(getConnection.called || preview.called || execute.called || request.called).to.equal(false);
  });

  it('shows backend counts before typed confirmation and never lets --yes bypass approval', async () => {
    const report = await runForce([...args, '--yes']);
    expect(confirm.calledOnce).to.equal(true);
    expect(execute.called).to.equal(false);
    expect(log.firstCall.args[0])
      .to.include('Flow interviews: 4')
      .and.include('VersionPaused: 2')
      .and.include('Error: 1')
      .and.include('Autosaved: 1')
      .and.include('Autosave status records: 3');
    expect(log.calledBefore(confirm)).to.equal(true);
    expect(log.firstCall.args[0])
      .to.include('Confirm below to queue force deletion')
      .and.not.include('Outcome: PREVIEWED')
      .and.not.include('No force-delete execution request has been sent.');
    expect(
      log
        .getCalls()
        .some((call) => String(call.args[0]).includes('--no-prompt and its compatibility aliases are ignored'))
    ).to.equal(true);
    expect(confirm.firstCall.args[0]).to.include({
      flowApiName: 'Invoice_Approval',
      ms: 120_000,
      output: process.stdout,
    });
    expect(process.exitCode).to.equal(1);
    expect(cancel.calledOnceWithExactly(plan)).to.equal(true);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('uses the resolved qualified name for typed confirmation and forwards the explicit namespace', async () => {
    plan.namespace = 'billing';
    await runForce([...args, '--namespace', 'billing']);
    expect(preview.firstCall.args[0]).to.deep.equal({
      flowName: 'Invoice_Approval',
      versionNumber: 2,
      namespace: 'billing',
    });
    expect(confirm.firstCall.args[0]).to.include({ flowApiName: 'billing__Invoice_Approval' });
  });

  it('preserves bare name/value arguments and explicit API version in force mode', async () => {
    const report = await runForce([
      'target-org',
      'source',
      'flow',
      'Invoice_Approval',
      'versions',
      '2',
      'api-version',
      '69.0',
      '--force',
      '--dry-run',
    ]);
    expect(getConnection.calledOnceWithExactly('69.0')).to.equal(true);
    expect(report.flow).to.equal('Invoice_Approval');
    expect(preview.firstCall.args[0]).to.include({ versionNumber: 2 });
  });

  it('uses the org connection default when --api-version is omitted', async () => {
    const report = await runForce([...args, '--dry-run']);
    expect(getConnection.calledOnceWithExactly(undefined)).to.equal(true);
    expect(preview.calledOnce).to.equal(true);
    expect(report.outcome).to.equal('previewed');
    expect(log.firstCall.args[0]).to.include('API: 69.0');
    expect(request.called || execute.called).to.equal(false);
  });

  it('rejects an explicit API override below 69 before the force-delete HTTP request', async () => {
    preview.restore();
    sandbox.stub(ConnectFlowVersionForceDeleteClient.prototype, 'inventory').resolves({
      definitionId: plan.definitionId,
      flowName: plan.flowName,
      namespace: null,
      versions: [
        {
          definitionId: plan.definitionId,
          flowName: plan.flowName,
          namespace: null,
          versionId: plan.versionId,
          versionNumber: 2,
          status: 'Draft',
        },
        {
          definitionId: plan.definitionId,
          flowName: plan.flowName,
          namespace: null,
          versionId: '301xx000003Ga9DAAS',
          versionNumber: 3,
          status: 'Draft',
        },
      ],
    });
    const failure = await expectError([...args, '--api-version', '68.0', '--dry-run'], '69.0 or later');
    expect((failure as SfError).code).to.equal('UNSUPPORTED_API_VERSION');
    expect(getConnection.calledOnceWithExactly('68.0')).to.equal(true);
    expect(request.called || execute.called || confirm.called).to.equal(false);
  });

  for (const code of [
    'ACTIVE_VERSION',
    'LAST_VERSION',
    'PACKAGED_VERSION',
    'INSUFFICIENT_PERMISSION',
    'STATUS_NOT_DELETABLE',
    'HIGH_SCALE_FLOW',
    'INTERVIEW_RUNNING',
    'ORCHESTRATION_IN_PROGRESS',
  ]) {
    it(`shows the backend ${code} blocker without prompting or executing`, async () => {
      plan.impact.outcome = 'BLOCKED';
      plan.impact.blockers = [{ code, message: `Backend ${code}` }];
      plan.executionBlockers = [{ code, message: `Backend ${code}` }];
      if (code === 'INTERVIEW_RUNNING') {
        plan.impact.runningInterviewCount = 1;
        plan.impact.interviewCount++;
        plan.impact.interviewCountsByStatus.push({ status: 'Running', count: 1 });
      }
      const report = await runForce(args);
      expect(report.results[0].outcome).to.equal('blocked');
      expect(process.exitCode).to.equal(1);
      expect(confirm.called || execute.called || normalPlan.called || normalExecute.called || request.called).to.equal(
        false
      );
      expect(log.firstCall.args[0]).to.include(code);
      expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    });
  }

  it('shows every backend blocker and keeps the returned count facts unchanged', async () => {
    plan.impact.outcome = 'BLOCKED';
    plan.impact.blockers = [
      { code: 'ACTIVE_VERSION', message: 'Deactivate this version first.' },
      { code: 'INTERVIEW_RUNNING', message: 'A running interview still uses this version.' },
    ];
    plan.executionBlockers = plan.impact.blockers.map((blocker) => ({
      code: blocker.code,
      message: blocker.message ?? blocker.code,
    }));
    plan.impact.runningInterviewCount = 1;
    plan.impact.interviewCount++;
    plan.impact.interviewCountsByStatus.push({ status: 'Running', count: 1 });
    const original = structuredClone(plan.impact);
    const report = await runForce([...args, '--dry-run']);
    expect(log.firstCall.args[0])
      .to.include('ACTIVE_VERSION')
      .and.include('INTERVIEW_RUNNING')
      .and.include('Flow interviews: 5');
    expect(plan.impact).to.deep.equal(original);
    expect(process.exitCode).to.equal(0);
    expect(confirm.called || execute.called).to.equal(false);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  for (const extra of [[], ['--dry-run']]) {
    it(`stops on NOT_FOUND without confirmation or a queue request ${extra.join(' ')}`, async () => {
      plan.impact.outcome = 'NOT_FOUND';
      plan.impact.versionNumber = null;
      plan.executionBlockers = [{ code: 'NOT_FOUND', message: 'The version no longer exists.' }];
      const report = await runForce([...args, ...extra]);
      expect(report.outcome).to.equal('failed');
      expect(report.results[0].error).to.include('not found');
      expect(confirm.called || execute.called || request.called).to.equal(false);
      expect(process.exitCode).to.equal(1);
    });
  }

  it('submits once after typed approval and returns the queued job without claiming deletion', async () => {
    confirm.resolves(true);
    const report = await runForce(args);
    expect(execute.calledOnce).to.equal(true);
    expect(execute.firstCall.args[0]).to.equal(plan);
    const options = execute.firstCall.args[1] as NonNullable<Parameters<FlowVersionForceDeleteService['execute']>[1]>;
    expect(options.signal).to.be.instanceOf(AbortSignal);
    expect(options).not.to.have.property('onProgress');
    expect(report.outcome).to.equal('queued');
    expect(report).to.include({ jobId: result.jobId, status: 'QUEUED' });
    expect(report.results[0]).not.to.have.property('outcome');
    expect(report.summary.succeeded).to.equal(0);
    expect(confirm.firstCall.args[0]).to.include({ flowApiName: 'Invoice_Approval' });
    expect(confirm.firstCall.args[0]).not.to.have.property('versionNumber');
    expect(process.exitCode).to.equal(0);
    expect(cancel.calledOnceWithExactly(plan)).to.equal(true);
    expect(normalPlan.called || normalExecute.called || normalConfirm.called || request.called).to.equal(false);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(log.lastCall.args[0])
      .to.include('Job ID: 08P000000000001')
      .and.include('Submission status: QUEUED')
      .and.include(`flow version job report --target-org poc@example.com --job-id ${result.jobId}`)
      .and.not.include('--api-version');
    expect(log.lastCall.args[0]).not.to.include('Outcome: DELETED');
    expect(JSON.stringify(report)).not.to.include('abandonedInterviewCount').and.not.to.include('confirmationToken');
  });

  it('displays refreshed submission counts without changing the confirmed preview', async () => {
    plan.impact.interviewCount = 2;
    plan.impact.interviewCountsByStatus = [{ status: 'Paused', count: 2 }];
    plan.impact.autosavedInterviewCount = 0;
    result.response = {
      ...plan.impact,
      dryRun: false,
      interviewCount: 3,
      interviewCountsByStatus: [
        { status: 'Paused', count: 2 },
        { status: 'Error', count: 1 },
      ],
      jobId: result.jobId,
      status: 'QUEUED',
    };
    const confirmedPreview = structuredClone(plan.impact);
    confirm.resolves(true);
    const report = await runForce(args);
    expect(log.firstCall.args[0]).to.include('=== Impact preview').and.include('Flow interviews: 2');
    expect(log.lastCall.args[0])
      .to.include('=== Impact at submission')
      .and.include('Flow interviews: 3')
      .and.include('Error: 1')
      .and.include('Autosaved interviews: 0');
    expect(plan.impact).to.deep.equal(confirmedPreview);
    expect(report.summary.succeeded).to.equal(0);
    expect(execute.calledOnce).to.equal(true);
  });

  it('reports an existing in-progress force-delete job without polling or submitting again', async () => {
    confirm.resolves(true);
    result.state = 'IN_PROGRESS';
    result.status = 'IN_PROGRESS';
    result.response = { ...plan.impact, dryRun: false, jobId: result.jobId, status: 'IN_PROGRESS' };
    const report = await runForce([...args, '--no-prompt']);
    expect(log.calledBefore(confirm)).to.equal(true);
    expect(log.lastCall.args[0]).to.include('already queued or running').and.include('08P000000000001');
    expect(confirm.firstCall.args[0]).to.include({ output: process.stdout });
    expect(logToStderr.called || logJson.called).to.equal(false);
    expect(report).to.include({ outcome: 'in_progress', jobId: result.jobId, status: 'IN_PROGRESS' });
    expect(report.summary.succeeded).to.equal(0);
    expect(execute.calledOnce).to.equal(true);
    expect(request.called).to.equal(false);
  });

  it('returns timeout 69 only for an actual typed-confirmation deadline', async () => {
    confirm.rejects(new ConfirmationTimeoutError());
    await runForce(args);
    expect(execute.called).to.equal(false);
    expect(process.exitCode).to.equal(69);
    expect(execute.called).to.equal(false);
    expect(cancel.calledOnceWithExactly(plan)).to.equal(true);
    expect(log.lastCall.args[0]).to.include('timed out');
  });

  for (const state of ['BLOCKED', 'NOT_FOUND', 'FAILED', 'UNKNOWN'] as const) {
    it(`preserves ${state} and the returned diagnostics without retry and exits nonzero`, async () => {
      result.state = state;
      result.targetDeleted = state === 'UNKNOWN' ? null : false;
      result.jobId = null;
      result.status = null;
      result.response =
        state === 'BLOCKED'
          ? {
              ...plan.impact,
              dryRun: false,
              outcome: 'BLOCKED',
              blockers: [{ code: 'INTERVIEW_RUNNING', message: 'An interview started running.' }],
              interviewCount: 5,
              runningInterviewCount: 1,
              interviewCountsByStatus: [...plan.impact.interviewCountsByStatus, { status: 'Running', count: 1 }],
            }
          : null;
      result.error =
        state === 'BLOCKED' ? null : { code: state, message: 'The operation was not acknowledged as queued.' };
      confirm.resolves(true);
      const report = await runForce(args);
      expect(report.results[0].outcome).to.equal(
        state === 'UNKNOWN' ? 'unconfirmed' : state === 'BLOCKED' ? 'blocked' : 'failed'
      );
      expect(process.exitCode).to.equal(1);
      expect(preview.calledOnce && execute.calledOnce && confirm.calledOnce).to.equal(true);
      expect(log.lastCall.args[0]).to.include(state === 'BLOCKED' ? 'INTERVIEW_RUNNING' : state);
      expect(report.summary.succeeded).to.equal(0);
      expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    });
  }

  it('refuses to execute if a terminal is lost during typed confirmation', async () => {
    confirm.callsFake(async () => {
      tty(true, false, true);
      return true;
    });
    await expectError(args, 'interactive input and output');
    expect(execute.called).to.equal(false);
    expect(cancel.calledOnce).to.equal(true);
  });

  it('cleans up its plan on a prompt failure without executing or retrying', async () => {
    confirm.rejects(new Error('Prompt transport failed.'));
    await expectError(args, 'Prompt transport failed');
    expect(execute.called).to.equal(false);
    expect(cancel.calledOnce).to.equal(true);
  });

  it('stops on an HTTP/SDK execution failure and removes its own signal handlers', async () => {
    const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
    confirm.resolves(true);
    execute.callsFake(async () => {
      expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).to.deep.equal(
        before.map((count) => count + 1)
      );
      throw new FlowVersionError('FORCE_DELETE_REJECTED', 'The server rejected force deletion (HTTP 400).');
    });
    let failure: unknown;
    try {
      await runForceVersionDeletion({
        connection: getConnection() as Connection,
        targetOrg: 'poc@example.com',
        flowName: 'Invoice_Approval',
        versionNumber: 2,
        dryRun: false,
        yes: false,
        json: false,
        display: (message: string): void => {
          log(message);
        },
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('HTTP 400');
    expect(execute.calledOnce).to.equal(true);
    expect(cancel.calledOnce).to.equal(true);
    expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).to.deep.equal(before);
  });

  it('maps SDK preview errors without confirming or executing', async () => {
    const message = 'Can&#39;t obtain &quot;Invoice&quot; preview.&#27;[31m&#10;';
    const sdkFailure = new FlowVersionError('FORCE_PREVIEW_FAILED', message);
    preview.rejects(sdkFailure);
    const failure = await expectError([...args, '--dry-run'], 'Can\'t obtain "Invoice" preview.');
    expect(failure.message).to.equal('Can\'t obtain "Invoice" preview. ');
    expect(sdkFailure.message).to.equal(message);
    expect(confirm.called || execute.called || cancel.called).to.equal(false);
  });

  it('renders the actual counts and keeps autosave status records separate from interviews', async () => {
    await runForce([...args, '--dry-run']);
    const internal: FlowVersionForceDeleteCommandReport = {
      contractVersion: '1',
      mode: 'FORCE',
      targetOrg: 'poc@example.com',
      apiVersion: '69.0',
      dryRun: true,
      confirmed: false,
      confirmationMethod: null,
      outcome: 'PREVIEWED',
      plan,
      deletion: null,
    };
    const rendered = formatVersionForceDeleteReport(internal);
    expect(rendered)
      .to.include('Flow interviews: 4')
      .and.include('Running interviews: 0')
      .and.include('Orchestration interviews: 1')
      .and.include('Autosaved interviews: 1')
      .and.include('Autosave status records: 3')
      .and.include('VersionPaused: 2')
      .and.include('Error: 1');
    expect(rendered).to.include('cannot be resumed or retried').and.include('cannot be undone');
    expect(rendered)
      .not.to.include('Flow interviews: 7')
      .and.not.to.include('Eligibility advisory')
      .and.not.to.include('Interview count lower bound')
      .and.not.to.include('Reported interview IDs');
  });

  it('sanitizes terminal controls without altering structured server values', async () => {
    plan.impact.blockers = [{ code: 'INTERVIEW_RUNNING', message: 'A server message\u001b[31m\n' }];
    plan.executionBlockers = plan.impact.blockers.map((blocker) => ({
      code: blocker.code,
      message: blocker.message ?? blocker.code,
    }));
    plan.impact.interviewCountsByStatus[0].status = 'VersionPaused\u001b[31m\n';
    const before = structuredClone(plan.impact);
    await runForce([...args, '--dry-run']);
    const rendered = log.firstCall.args[0] as string;
    expect(rendered).not.to.include('\u001b');
    expect(plan.impact).to.deep.equal(before);
  });

  it('decodes backend blocker prose while preserving raw preview values and other fields', async () => {
    plan.impact.blockers = [
      { code: 'INTERVIEW&amp;RUNNING', message: 'Can&#39;t delete &quot;Invoice&quot; &amp; Order &lt; 2&#10;' },
    ];
    plan.executionBlockers = plan.impact.blockers.map((blocker) => ({
      code: blocker.code,
      message: blocker.message ?? blocker.code,
    }));
    plan.impact.interviewCountsByStatus[0].status = 'Version&amp;Paused';
    const before = structuredClone(plan);
    await runForce([...args, '--dry-run']);
    const rendered = log.firstCall.args[0] as string;
    expect(rendered)
      .to.include('INTERVIEW&amp;RUNNING: Can\'t delete "Invoice" & Order < 2 ')
      .and.include('Version&amp;Paused: 2');
    expect(plan).to.deep.equal(before);
  });

  it('decodes deletion error prose without changing the backend result', async () => {
    result.state = 'FAILED';
    result.error = { code: 'FORCE&amp;FAILED', message: 'Can&#x27;t delete &quot;Invoice&quot; &amp; Order.' };
    const before = structuredClone(result);
    confirm.resolves(true);
    await runForce(args);
    const rendered = log.lastCall.args[0] as string;
    expect(rendered).to.include('FORCE&amp;FAILED: Can\'t delete "Invoice" & Order.');
    expect(result).to.deep.equal(before);
  });

  it('rejects unexpected report fields and fake success through its JSON schema', async () => {
    const report = await runForce([...args, '--dry-run']);
    expect(validateReport({ ...report, confirmationToken: 'obsolete' })).to.equal(false);
    expect(validateReport({ ...report, outcome: 'DELETED' })).to.equal(false);
  });
});
