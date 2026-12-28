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
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { expect } from 'chai';
import sinon from 'sinon';
import { Org } from '@salesforce/core';
import {
  ConnectFlowVersionDeleteClient,
  ConnectFlowVersionListClient,
  ConnectFlowVersionPruneJobClient,
  FlowVersionError,
  FlowVersionPruneJobRequestError,
  type ConnectFlowVersionListReport,
} from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import FlowVersionPrune from '../../../../src/commands/flow/version/prune.js';
import {
  FlowVersionRetentionService,
  type RetentionPlan,
  type RetentionPolicy,
  type RetentionScope,
  type RetentionVersion,
} from '../../../../src/services/flowVersionRetention.js';
import { ConfirmationPrompt } from '../../../../src/ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../../../src/ux/confirmationTimeout.js';

const jobId = '0Af000000000001CAA';
const scheduled = { jobId, operation: 'PRUNE' as const, status: 'Scheduled' as const };
const inventory = (): ConnectFlowVersionListReport => ({
  contractVersion: '1',
  orgId: '00D000000000001EAA',
  generatedAt: '2026-11-12T12:00:00Z',
  scope: { all: false, flowName: 'Invoice', namespace: null, allNamespaces: true },
  filters: { status: null, olderThan: null, minPercent: null, deletable: false },
  versionLimit: 50,
  returnedVersionCount: 0,
  candidateVersionCount: 0,
  listTruncated: false,
  catalogComplete: true,
  nextOffset: null,
  flows: [],
});
const retentionFixture = (scope: RetentionScope, policy: RetentionPolicy): RetentionPlan => ({
  orgId: '00D000000000001EAA',
  generatedAt: '2026-11-12T12:00:00Z',
  scope: { all: scope.all ?? false, flowName: scope.flowName ?? null, namespace: null, allNamespaces: true },
  policy,
  flows: [
    {
      definitionId: '300000000000001AAA',
      apiName: 'Invoice',
      label: 'Invoice',
      versionCount: 6,
      limitPercent: 12,
      versions: Array.from({ length: 6 }, (_, index): RetentionVersion => {
        const number = index + 1;
        const kept = number > 6 - policy.keepLatest;
        return {
          versionId: `301${String(number).padStart(12, '0')}AAA`,
          versionNumber: number,
          versionName: `Version ${number}`,
          status: 'Draft',
          createdDate: '2026-01-01T00:00:00Z',
          ageDays: 315,
          createdById: null,
          createdByName: null,
          lastModifiedDate: '2026-01-01T00:00:00Z',
          statusChangeDate: null,
          referenceCount: null,
          pausedInterviewCount: 0,
          failedInterviewCount: 0,
          deletable: true,
          outcome: 'PASS',
          reasonCode: null,
          message: null,
          retentionAgeDays: 315,
          assessment: null,
          disposition: kept ? 'KEPT' : 'CANDIDATE',
          reasons: [
            {
              code: kept ? 'LATEST_N' : 'RETENTION_CANDIDATE',
              message: kept ? 'Keep latest versions.' : 'Meets the CLI retention policy.',
            },
          ],
        };
      }),
    },
  ],
});
const validateReport = new Ajv({ allErrors: true }).compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-prune.json', import.meta.url), 'utf8')) as object
);
const runAsync = async (args: string[]) => {
  const report = await FlowVersionPrune.run(args);
  if (!('mode' in report) || report.mode !== 'ASYNC_PRUNE') throw new Error('Expected an async-prune report.');
  return report;
};

describe('flow version prune --async command', () => {
  const sandbox = sinon.createSandbox();
  const args = ['--target-org', 'source', '--api-version', '69.0', '--flow', 'Invoice', '--async'];
  let actions: sinon.SinonStub;
  let submit: sinon.SinonStub;
  let operation: sinon.SinonStub;
  let list: sinon.SinonStub;
  let plan: sinon.SinonStub;
  let execute: sinon.SinonStub;
  let confirm: sinon.SinonStub;
  let log: sinon.SinonStub;
  let logJson: sinon.SinonStub;
  let logToStderr: sinon.SinonStub;
  let stderrWrite: sinon.SinonStub;
  let originalExitCode: typeof process.exitCode;
  let originalInputTTY: PropertyDescriptor | undefined;
  let originalOutputTTY: PropertyDescriptor | undefined;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let originalSignalListeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  const interactive = (input: boolean, output = input): void => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: input });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: output });
  };

  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    originalInputTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    originalOutputTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    originalSignalListeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    interactive(false);
    ({ log, logJson, logToStderr } = stubSfCommandUx(sandbox));
    stderrWrite = sandbox.stub(process.stderr, 'write').returns(true);
    const query = sandbox.stub();
    query.withArgs('SELECT Id FROM FlowRecord LIMIT 1').resolves({
      records: [{ Id: '2aF000000000001' }],
      totalSize: 1,
      done: true,
    });
    actions = query.withArgs(sinon.match('FROM PlatformAction')).resolves({
      records: [{ ApiName: 'SelectFlowVersionCleanupCandidates', Type: 'StandardButton' }],
      totalSize: 1,
      done: true,
    });
    sandbox.stub(Org, 'create').resolves({
      getConnection: () => ({ getApiVersion: () => '69.0', query }),
      getUsername: () => 'async-unit@example.invalid',
    } as unknown as Org);
    submit = sandbox.stub(ConnectFlowVersionPruneJobClient.prototype, 'submitPrune').resolves(scheduled);
    operation = sandbox.stub(ConnectFlowVersionPruneJobClient.prototype, 'getOperation').resolves({
      jobId,
      status: 'Complete',
    });
    list = sandbox.stub(ConnectFlowVersionListClient.prototype, 'list').resolves(inventory());
    plan = sandbox
      .stub(FlowVersionRetentionService.prototype, 'plan')
      .callsFake((scope, policy) => Promise.resolve(retentionFixture(scope, policy)));
    execute = sandbox
      .stub(FlowVersionRetentionService.prototype, 'execute')
      .rejects(new Error('Sync delete was called.'));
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

  for (const scope of [
    ['--flow', 'Invoice', '--dry-run'],
    ['--all', '--no-prompt'],
  ]) {
    it(`stops async ${scope.join(' ')} before planning or submission when cleanup is unavailable`, async () => {
      actions.resolves({ records: [], totalSize: 0, done: true });
      await rejects(FlowVersionPrune.run(['-o', 'source', '--async', '--json', ...scope]), /cleanup is unavailable/);
      expect(logJson.firstCall.args[0]).to.include({ status: 1, result: undefined });
      expect(plan.called || confirm.called || submit.called || execute.called || log.called).to.equal(false);
    });
  }

  for (const approval of [[], ['--no-prompt'], ['--execute']]) {
    it(`never queues a job for explicit dry-run with ${approval.join(' ') || 'no execution flag'}`, async () => {
      const report = await runAsync([...args, ...approval, '--dry-run', '--json']);
      expect(report).to.include({ dryRun: true, confirmed: false, outcome: 'previewed', jobId: null, status: null });
      expect(report.versions).to.equal(null);
      expect(report).not.to.have.property('preview');
      expect(report.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 0, unconfirmed: 0, kept: 5 });
      expect(report.results.filter((row) => row.action === 'delete')).to.have.lengthOf(1);
      expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
      expect(report.rule).to.deep.equal({ keepLatest: 5, olderThan: '90d' });
      expect(report.serverPolicy).to.deep.equal({ keepLatest: null, olderThanDays: 90, ageBasis: 'CREATED_DATE' });
      expect(
        plan.calledOnceWithExactly(
          { flowName: 'Invoice' },
          { keepLatest: 5, olderThanDays: 90 },
          { legacyRollbackProtection: true }
        )
      ).to.equal(true);
      expect(submit.called || operation.called || list.called || execute.called || confirm.called).to.equal(false);
      expect(log.called).to.equal(false);
      expect(logJson.calledOnce).to.equal(true);
      expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
      expect(process.exitCode).to.equal(0);
    });
  }

  it('uses list eligibility without assessment or submission for an async dry run', async () => {
    plan.restore();
    const catalog = inventory();
    const retained = retentionFixture({ flowName: 'Invoice' }, { keepLatest: 2, olderThanDays: 0 });
    const versions = retained.flows[0].versions;
    Object.assign(versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'HAS_INTERVIEWS',
      message: 'Saved interviews remain.',
      pausedInterviewCount: 1,
    });
    Object.assign(versions[1], {
      outcome: 'ERROR',
      deletable: false,
      reasonCode: 'OPERATIONAL',
      pausedInterviewCount: null,
      failedInterviewCount: null,
    });
    list.resolves({
      ...catalog,
      returnedVersionCount: 6,
      candidateVersionCount: 6,
      flows: retained.flows,
    });
    sandbox.stub(ConnectFlowVersionDeleteClient.prototype, 'getOrgId').returns(catalog.orgId);
    const assess = sandbox
      .stub(ConnectFlowVersionDeleteClient.prototype, 'assessVersions')
      .rejects(new Error('Prune preview must not call deletion-assessment.'));
    const report = await runAsync([
      ...args,
      '--keep-latest',
      '2',
      '--older-than',
      '0d',
      '--dry-run',
      '--no-prompt',
      '--json',
    ]);
    expect(list.calledOnceWithExactly({ flowName: 'Invoice' })).to.equal(true);
    expect(report.summary).to.deep.equal({ succeeded: 0, blocked: 1, failed: 1, unconfirmed: 0, kept: 2 });
    expect(
      report.results.filter((row) => row.action === 'delete' && !row.error).map((row) => row.versionNumber)
    ).to.deep.equal([3, 4]);
    expect(report.results[0].blockingReasons?.[0].code).to.equal('INTERVIEWS');
    expect(report.results[1].error).to.equal('OPERATIONAL');
    expect(report).to.include({ dryRun: true, confirmed: false, outcome: 'previewed', jobId: null });
    expect(assess.called || submit.called || operation.called || execute.called || confirm.called).to.equal(false);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('uses the same public preview fields for synchronous and asynchronous dry runs', async () => {
    const synchronous = await FlowVersionPrune.run([
      ...args.filter((argument) => argument !== '--async'),
      '--dry-run',
      '--json',
    ]);
    const asynchronous = await runAsync([...args, '--dry-run', '--json']);

    for (const field of [
      'flow',
      'dryRun',
      'results',
      'summary',
      'rule',
      'versionCountBefore',
      'versionCountAfter',
    ] as const)
      expect(asynchronous[field], field).to.deep.equal(synchronous[field]);
    expect(asynchronous).not.to.have.property('preview');
    expect(validateReport(synchronous), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(validateReport(asynchronous), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(submit.called || operation.called || execute.called || confirm.called).to.equal(false);
  });

  it('identifies each Flow in org-wide preview rows even when version numbers overlap', async () => {
    plan.callsFake((scope, policy) => {
      const planned = retentionFixture(scope as RetentionScope, policy as RetentionPolicy);
      const first = planned.flows[0];
      planned.flows.push({
        ...first,
        definitionId: '300000000000002AAA',
        apiName: 'Refund',
        label: 'Refund',
        versions: first.versions.map((version) => ({
          ...version,
          versionId: `301${String(version.versionNumber + 100).padStart(12, '0')}AAA`,
        })),
      });
      return Promise.resolve(planned);
    });
    const report = await runAsync([
      '-o',
      'source',
      '--all',
      '--async',
      '--keep-latest',
      '2',
      '--older-than',
      '0d',
      '--dry-run',
      '--json',
    ]);

    expect(report.flow).to.equal(null);
    expect(report.results).to.have.lengthOf(12);
    expect(report.results.filter((row) => row.flow === 'Invoice')).to.have.lengthOf(6);
    expect(report.results.filter((row) => row.flow === 'Refund')).to.have.lengthOf(6);
    expect(report.results.filter((row) => row.versionNumber === 1).map((row) => row.flow)).to.deep.equal([
      'Invoice',
      'Refund',
    ]);
    expect(report.summary).to.deep.equal({ succeeded: 0, blocked: 0, failed: 0, unconfirmed: 0, kept: 4 });
    expect(report.rule).to.deep.equal({ keepLatest: 2, olderThan: '0d' });
    expect(report.serverPolicy).to.deep.equal({ keepLatest: 2, olderThanDays: 0, ageBasis: 'CREATED_DATE' });
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(submit.called || execute.called || operation.called).to.equal(false);
  });

  it('previews with no terminal and no explicit noninteractive approval', async () => {
    const report = await runAsync(args);
    expect(report.dryRun).to.equal(true);
    expect(plan.calledOnce).to.equal(true);
    expect(list.called).to.equal(false);
    expect(report.summary).to.include({ succeeded: 0, kept: 5 });
    expect(submit.called || operation.called || confirm.called).to.equal(false);
  });

  it('previews JSON execution without approval even in an interactive terminal', async () => {
    interactive(true);
    const report = await runAsync([...args, '--execute', '--json']);
    expect(report.dryRun).to.equal(true);
    expect(plan.calledOnce).to.equal(true);
    expect(list.called).to.equal(false);
    expect(submit.called || operation.called || confirm.called || log.called).to.equal(false);
  });

  it('requires explicit confirmation before --async queues a job', async () => {
    interactive(true);
    confirm.resolves(true);
    const report = await runAsync(args);
    expect(confirm.calledOnce).to.equal(true);
    expect(confirm.firstCall.args[0]).to.include({ ms: 60_000, defaultAnswer: false });
    expect(plan.calledBefore(confirm)).to.equal(true);
    const previewLog = log
      .getCalls()
      .find((call) => String(call.args[0]).includes('=== Flow version retention cleanup'));
    expect(previewLog, 'the existing retention preview must be displayed before confirmation').not.to.equal(undefined);
    expect(previewLog!.calledBefore(confirm.firstCall)).to.equal(true);
    expect(confirm.calledBefore(submit)).to.equal(true);
    expect(operation.called || list.called).to.equal(false);
    expect(report).to.include({ dryRun: false, confirmed: true, outcome: 'queued', jobId, status: 'Scheduled' });
    expect(plan.calledOnce).to.equal(true);
    expect(execute.called).to.equal(false);
  });

  it('shows the preview but never polls or queues when confirmation is declined', async () => {
    interactive(true);
    const report = await runAsync(args);
    expect(report).to.include({ confirmed: false, outcome: 'cancelled', jobId: null });
    expect(plan.calledOnce).to.equal(true);
    expect(plan.calledBefore(confirm)).to.equal(true);
    expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
    expect(report.summary).to.include({ succeeded: 0, kept: 5 });
    expect(submit.called || operation.called || list.called || execute.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it('times out safely before submission after the one-minute confirmation window', async () => {
    interactive(true);
    confirm.rejects(new ConfirmationTimeoutError());
    const report = await runAsync(args);
    expect(report).to.include({ confirmed: false, outcome: 'timed_out', jobId: null });
    expect(plan.calledOnce).to.equal(true);
    expect(submit.called || operation.called || list.called).to.equal(false);
    expect(process.exitCode).to.equal(69);
  });

  it('omits an unspecified keep count so Core applies its default and uses whole created-date days', async () => {
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(submit.calledOnceWithExactly({ flowApiName: 'Invoice', olderThanDays: 90 })).to.equal(true);
    expect(submit.firstCall.args[0]).not.to.have.any.keys('keepLatest', 'versionIds');
    expect(report.rule).to.deep.equal({ keepLatest: 5, olderThan: '90d' });
    expect(report.serverPolicy).to.deep.equal({ keepLatest: null, olderThanDays: 90, ageBasis: 'CREATED_DATE' });
    expect(report).to.include({ confirmed: true, outcome: 'queued', jobId, status: 'Scheduled' });
    expect(
      plan.calledOnceWithExactly(
        { flowName: 'Invoice' },
        { keepLatest: 5, olderThanDays: 90 },
        { legacyRollbackProtection: true }
      )
    ).to.equal(true);
    expect(execute.called || confirm.called || log.called).to.equal(false);
    expect(stderrWrite.called).to.equal(false);
    expect(operation.called || list.called).to.equal(false);
    expect(logJson.calledOnce).to.equal(true);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
    expect(process.exitCode).to.equal(0);
  });

  it('preserves an explicitly supplied keep-latest value even when it equals the synchronous default', async () => {
    await runAsync([...args, '--keep-latest', '5', '--older-than', '12d', '--no-prompt']);
    expect(submit.calledOnceWithExactly({ flowApiName: 'Invoice', keepLatest: 5, olderThanDays: 12 })).to.equal(true);
  });

  it('does not queue a job when preparing the existing preview fails', async () => {
    plan.rejects(new FlowVersionError('LIST_REQUEST_FAILED', 'The preview could not be prepared.'));
    let error: unknown;
    try {
      await runAsync([...args, '--no-prompt', '--json']);
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(Error);
    expect(submit.called || operation.called || list.called || execute.called || confirm.called).to.equal(false);
  });

  it('queues the approved server policy even when the current CLI preview has no candidates', async () => {
    const report = await runAsync([...args, '--keep-latest', '6', '--no-prompt', '--json']);
    expect(report.summary).to.include({ kept: 6, succeeded: 0 });
    expect(report.results.every((row) => row.action === 'keep')).to.equal(true);
    expect(submit.calledOnceWithExactly({ flowApiName: 'Invoice', keepLatest: 6, olderThanDays: 90 })).to.equal(true);
    expect(execute.called).to.equal(false);
  });

  it('shows one org-wide preview, then queues one job without synchronous per-Flow deletion', async () => {
    const report = await runAsync([
      '-o',
      'source',
      '--all',
      '--async',
      '--keep-latest',
      '2',
      '--older-than',
      '0d',
      '-p',
    ]);
    expect(report.flow).to.equal(null);
    expect(report.results.every((row) => row.flow === 'Invoice' && row.outcome === undefined)).to.equal(true);
    expect(report.summary).to.include({ succeeded: 0, kept: 2 });
    expect(submit.calledOnceWithExactly({ keepLatest: 2, olderThanDays: 0 })).to.equal(true);
    expect(submit.firstCall.args[0]).not.to.have.any.keys('flowApiName', 'versionIds');
    expect(operation.called || list.called).to.equal(false);
    expect(
      plan.calledOnceWithExactly({ all: true }, { keepLatest: 2, olderThanDays: 0 }, { legacyRollbackProtection: true })
    ).to.equal(true);
    expect(plan.calledBefore(submit)).to.equal(true);
    expect(execute.called).to.equal(false);
  });

  it('returns the acknowledged job immediately without polling or listing remaining versions', async () => {
    // A status request would never settle, so accidentally awaiting it would fail this regression.
    operation.callsFake(() => new Promise<never>(() => undefined));
    const report = await runAsync([...args, '--no-prompt']);
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called).to.equal(false);
    expect(plan.calledOnce).to.equal(true);
    expect(report).to.include({ outcome: 'queued', jobId, status: 'Scheduled', submission: 'acknowledged' });
    expect(report.versions).to.equal(null);
    expect(report.summary).to.include({ succeeded: 0, failed: 0, unconfirmed: 0 });
    expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
    expect(process.exitCode).to.equal(0);
    const output = log
      .getCalls()
      .map((call) => String(call.args[0]))
      .join('\n');
    expect(output.match(/Prune job queued\./g)).to.have.lengthOf(1);
    expect(output).to.include(`Job ID: ${jobId}`);
    expect(output).to.include('flow version job report');
    expect(output).to.include(`--job-id ${jobId}`);
    expect(output).to.include('--target-org async-unit@example.invalid');
    expect(output).not.to.include('--api-version');
    expect(output).not.to.include('Status: Complete');
    expect(output).not.to.include('Remaining versions');
    expect(logToStderr.called || stderrWrite.called).to.equal(false);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('returns queued JSON without consulting a later failed job status', async () => {
    operation.resolves({ jobId, status: 'Error' });
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report).to.include({ outcome: 'queued', jobId, status: 'Scheduled', versions: null });
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called).to.equal(false);
    expect(log.called || logToStderr.called || stderrWrite.called).to.equal(false);
    expect(logJson.calledOnce).to.equal(true);
    expect(process.exitCode).to.equal(0);
    expect(validateReport(report), JSON.stringify(validateReport.errors)).to.equal(true);
  });

  it('does not resubmit when the POST acknowledgement is lost', async () => {
    submit.rejects(
      new FlowVersionPruneJobRequestError(
        'PRUNE_JOB_OUTCOME_UNKNOWN',
        'The job acknowledgement was not received.',
        null,
        true,
        null
      )
    );
    const report = await runAsync([...args, '--no-prompt', '--json']);
    expect(report).to.include({ outcome: 'error', submission: 'unconfirmed' });
    expect(report).not.to.have.property('preview');
    expect(report.results).to.have.lengthOf(6);
    expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
    expect(report.summary).to.include({ succeeded: 0, failed: 0, unconfirmed: 0 });
    expect(submit.calledOnce).to.equal(true);
    expect(plan.calledOnce).to.equal(true);
    expect(operation.called || list.called || execute.called).to.equal(false);
    expect(process.exitCode).to.equal(1);
  });

  it('does not make a follow-up list request after queueing', async () => {
    list.rejects(new FlowVersionError('LIST_FAILED', 'The remaining versions could not be read.'));
    const report = await runAsync([...args, '--no-prompt']);
    expect(report).to.include({ outcome: 'queued', jobId, status: 'Scheduled', versions: null });
    expect(report.warnings).to.deep.equal([]);
    expect(submit.calledOnce).to.equal(true);
    expect(operation.called || list.called).to.equal(false);
    expect(process.exitCode).to.equal(0);
  });
});
