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

import { expect } from 'chai';
import type {
  FlowVersionAssessmentResult,
  FlowVersionDeleteResult,
  FlowVersionDeleteTarget,
  FlowVersionForceDeletePlan,
  FlowVersionForceDeleteResult,
} from '@salesforce/flow-node';
import type { FlowVersionDeleteCommandReport } from '../../src/commands/flow/version/delete.js';
import type { FlowVersionPruneCommandReport } from '../../src/commands/flow/version/prune.js';
import type { FlowVersionForceDeleteCommandReport } from '../../src/services/flowVersionForceDeletion.js';
import type { RetentionFlow, RetentionVersion } from '../../src/services/flowVersionRetention.js';
import {
  listExitCode,
  mutationExitCode,
  projectForceReport,
  projectNormalReport,
  projectPruneReport,
} from '../../src/reporters/flowVersionMutationReport.js';
import { projectForceCommandResult } from '../../src/reporters/flowVersionPublicReport.js';

const definitionA = '300xx000000bojNAAQ';
const definitionB = '300xx000000bpU9AAI';
const versionA = '301xx000003Ga19AAC';
const versionB = '301xx000003Ga9DAAS';
const orgId = '00D000000000001EAA';

const assessment = (overrides: Partial<FlowVersionAssessmentResult> = {}): FlowVersionAssessmentResult => ({
  versionId: versionA,
  outcome: 'PASS',
  reasonCode: null,
  message: null,
  evidence: [],
  ...overrides,
});
const target = (overrides: Partial<FlowVersionDeleteTarget> = {}): FlowVersionDeleteTarget => ({
  definitionId: definitionA,
  versionId: versionA,
  flowName: 'Invoice',
  namespace: null,
  versionNumber: 1,
  status: 'Draft',
  assessment: assessment(),
  error: null,
  ...overrides,
});
const result = (overrides: Partial<FlowVersionDeleteResult> = {}): FlowVersionDeleteResult => ({
  ...target(),
  state: 'SUCCEEDED',
  targetDeleted: true,
  source: 'CORE',
  coreResult: { versionId: versionA, outcome: 'DELETED', reasonCode: null, message: null, evidence: [] },
  ...overrides,
});
const normal = (overrides: Partial<FlowVersionDeleteCommandReport> = {}): FlowVersionDeleteCommandReport => ({
  contractVersion: '2',
  mode: 'NORMAL',
  targetOrg: 'unit@example.com',
  apiVersion: '67.0',
  dryRun: true,
  confirmed: false,
  outcome: 'PREVIEWED',
  deletion: null,
  plan: {
    contractVersion: '2',
    orgId,
    definitionId: definitionA,
    flowName: 'Invoice',
    namespace: null,
    requestedVersions: [1],
    versions: [target()],
    availableVersionCount: 3,
    warnings: [],
  },
  ...overrides,
});
const executedNormal = (results: FlowVersionDeleteResult[]): FlowVersionDeleteCommandReport => {
  const report = normal({ dryRun: false, confirmed: true, outcome: 'SUCCEEDED' });
  report.plan.versions = results;
  report.deletion = {
    contractVersion: '2',
    mode: 'NORMAL',
    orgId,
    definitionId: definitionA,
    flowName: 'Invoice',
    namespace: null,
    outcome: 'SUCCEEDED',
    results,
    warnings: [],
  };
  return report;
};
const forcePlan = (): FlowVersionForceDeletePlan => ({
  contractVersion: '1',
  orgId,
  definitionId: definitionA,
  versionId: versionA,
  flowName: 'Invoice',
  namespace: null,
  versionNumber: 1,
  versionStatus: 'Draft',
  availableVersionCount: 3,
  executionBlockers: [],
  impact: {
    flowVersionId: versionA,
    versionNumber: 1,
    dryRun: true,
    outcome: 'SUCCESS',
    blockers: [],
    interviewCount: 2,
    interviewCountsByStatus: [
      { status: 'Paused', count: 1 },
      { status: 'Error', count: 1 },
    ],
    runningInterviewCount: 0,
    orchestrationInterviewCount: 0,
    autosavedInterviewCount: 0,
    autosaveStatusRecordCount: 0,
    jobId: null,
    status: null,
  },
});
const force = (overrides: Partial<FlowVersionForceDeleteCommandReport> = {}): FlowVersionForceDeleteCommandReport => ({
  contractVersion: '1',
  mode: 'FORCE',
  targetOrg: 'unit@example.com',
  apiVersion: '69.0',
  dryRun: true,
  confirmed: false,
  confirmationMethod: null,
  outcome: 'PREVIEWED',
  plan: forcePlan(),
  deletion: null,
  ...overrides,
});
const forceResult = (overrides: Partial<FlowVersionForceDeleteResult> = {}): FlowVersionForceDeleteResult => ({
  contractVersion: '1',
  mode: 'FORCE',
  orgId,
  definitionId: definitionA,
  versionId: versionA,
  flowName: 'Invoice',
  namespace: null,
  versionNumber: 1,
  state: 'QUEUED',
  source: 'BACKEND',
  targetDeleted: null,
  jobId: '08P000000000001',
  status: 'QUEUED',
  response: { ...forcePlan().impact, dryRun: false, jobId: '08P000000000001', status: 'QUEUED' },
  error: null,
  ...overrides,
});
const retentionVersion = (overrides: Partial<RetentionVersion> = {}): RetentionVersion => ({
  versionId: versionA,
  versionNumber: 1,
  versionName: null,
  status: 'Draft',
  createdDate: null,
  ageDays: 100,
  createdById: null,
  createdByName: null,
  lastModifiedDate: null,
  statusChangeDate: null,
  referenceCount: null,
  pausedInterviewCount: null,
  failedInterviewCount: null,
  deletable: true,
  outcome: 'PASS',
  reasonCode: null,
  message: null,
  retentionAgeDays: 299,
  assessment: null,
  disposition: 'CANDIDATE',
  reasons: [{ code: 'RETENTION_CANDIDATE', message: 'Meets policy.' }],
  ...overrides,
});
const retentionFlow = (overrides: Partial<RetentionFlow> = {}): RetentionFlow => ({
  definitionId: definitionA,
  apiName: 'Invoice',
  label: 'Invoice',
  versionCount: 1,
  limitPercent: 2,
  versions: [retentionVersion()],
  ...overrides,
});
const prune = (overrides: Partial<FlowVersionPruneCommandReport> = {}): FlowVersionPruneCommandReport => ({
  contractVersion: '1',
  mode: 'RETENTION',
  targetOrg: 'unit@example.com',
  apiVersion: '67.0',
  dryRun: true,
  confirmed: false,
  outcome: 'PREVIEWED',
  deletion: null,
  plan: {
    orgId,
    generatedAt: '2026-11-09T00:00:00Z',
    scope: { all: false, flowName: 'Invoice', namespace: null, allNamespaces: true },
    policy: { keepLatest: 5, olderThanDays: 90 },
    flows: [retentionFlow()],
  },
  ...overrides,
});

describe('Flow version customer-facing mutation reports', () => {
  it('uses one public shape for all modes without exposing plans, SDK reports or service state', () => {
    const reports = [projectNormalReport(normal()), projectForceReport(force()), projectPruneReport(prune())];
    const keys = Object.keys(reports[0]).sort();
    for (const report of reports) {
      expect(report.contractVersion).to.equal('3');
      expect(Object.keys(report).sort()).to.deep.equal(keys);
      expect(report).not.to.have.property('plan');
      expect(report).not.to.have.property('deletion');
      expect(report).not.to.have.property('orgId');
      expect(report.summary.succeeded).to.equal(0);
      expect(report.results[0].outcome).to.equal(null);
      expect(report.summary.wouldDelete).to.equal(1);
    }
    expect(Object.keys(reports[0].results[0]).sort()).to.deep.equal(Object.keys(reports[1].results[0]).sort());
    expect(Object.keys(reports[0].results[0]).sort()).to.deep.equal(Object.keys(reports[2].results[0]).sort());
  });

  it('summarizes actual preview assessments while never claiming a deletion succeeded', () => {
    const report = normal();
    report.plan.versions = [
      target(),
      target({
        versionNumber: 2,
        versionId: versionB,
        assessment: assessment({ outcome: 'BLOCKED', reasonCode: 'HAS_INTERVIEWS', message: 'HAS_INTERVIEWS (99)' }),
      }),
      target({
        versionNumber: 7,
        versionId: null,
        assessment: null,
        error: { code: 'VERSION_NOT_FOUND', message: 'Requested version is absent.' },
      }),
    ];
    const output = projectNormalReport(report);
    expect(output.summary).to.deep.equal({
      succeeded: 0,
      blocked: 1,
      failed: 1,
      unknown: 0,
      notAttempted: 0,
      kept: 0,
      wouldDelete: 1,
    });
    expect(output.results.map((row) => row.outcome)).to.deep.equal([null, null, null]);
    expect(output.results[1].blockingReasons).to.deep.equal([
      { code: 'HAS_INTERVIEWS', message: 'HAS_INTERVIEWS (99)', count: null },
    ]);
    expect(output.results[2]).to.include({ versionNumber: 7, versionId: null, action: 'error' });
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('keeps canceled unassessed targets selected without claiming assessment failure or eligibility', () => {
    const report = normal({ dryRun: false, outcome: 'CANCELLED' });
    report.plan.versions = [target({ assessment: null })];
    const output = projectNormalReport(report);
    expect(output.results[0]).to.include({ action: 'delete', outcome: null, error: null });
    expect(output.summary).to.include({ failed: 0, succeeded: 0, wouldDelete: 0 });
    expect(output.outcome).to.equal('cancelled');
    expect(mutationExitCode(output)).to.equal(1);
  });

  it('keeps timed-out unassessed targets selected without claiming eligibility', () => {
    const report = normal({ dryRun: false, outcome: 'TIMED_OUT' });
    report.plan.versions = [target({ assessment: null })];
    const output = projectNormalReport(report);
    expect(output.results[0]).to.include({ action: 'delete', outcome: null, error: null });
    expect(output.summary).to.include({ failed: 0, succeeded: 0, wouldDelete: 0 });
    expect(output.outcome).to.equal('timed_out');
    expect(mutationExitCode(output)).to.equal(69);
  });

  it('fails closed on a real preview that lacks a required assessment', () => {
    const report = normal();
    report.plan.versions = [target({ assessment: null })];
    const output = projectNormalReport(report);
    expect(output.results[0]).to.include({ action: 'error', outcome: null });
    expect(output.summary).to.include({ failed: 1, succeeded: 0, wouldDelete: 0 });
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('preserves namespaced Flow identity and successful ALREADY_DELETED acknowledgement', () => {
    const report = executedNormal([
      result({
        namespace: 'billing',
        coreResult: {
          versionId: versionA,
          outcome: 'DELETED',
          reasonCode: 'ALREADY_DELETED',
          message: 'This version is already deleted.',
          evidence: [],
        },
      }),
    ]);
    report.plan.namespace = 'billing';
    const output = projectNormalReport(report);
    expect(output.flow).to.equal('billing__Invoice');
    expect(output.results[0]).to.include({
      flow: 'billing__Invoice',
      outcome: 'succeeded',
      reasonCode: 'ALREADY_DELETED',
      message: 'This version is already deleted.',
    });
    expect(output.results[0].blockingReasons).to.deep.equal([]);
    expect(output.summary.succeeded).to.equal(1);
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('preserves Core errors independently from blocked versions and acknowledged successes', () => {
    const output = projectNormalReport(
      executedNormal([
        result(),
        result({
          versionId: versionB,
          versionNumber: 2,
          state: 'BLOCKED',
          targetDeleted: false,
          coreResult: {
            versionId: versionB,
            outcome: 'BLOCKED',
            reasonCode: 'LAST_VERSION',
            message: 'Keep one version.',
            evidence: [],
          },
        }),
        result({
          versionNumber: 3,
          state: 'FAILED',
          targetDeleted: false,
          error: { code: 'DELETE_ERROR', message: 'Could not delete.' },
          coreResult: {
            versionId: versionA,
            outcome: 'ERROR',
            reasonCode: 'DELETE_ERROR',
            message: 'Could not delete.',
            evidence: [],
          },
        }),
      ])
    );
    expect(output.outcome).to.equal('partial');
    expect(output.summary).to.include({ succeeded: 1, blocked: 1, failed: 1 });
    expect(output.results[1].blockingReasons[0].code).to.equal('LAST_VERSION');
    expect(output.results[2].error).to.deep.equal({ code: 'DELETE_ERROR', message: 'Could not delete.' });
    expect(mutationExitCode(output)).to.equal(68);
    expect(JSON.parse(JSON.stringify(output)) as unknown).to.deep.equal(output);
  });

  it('keeps unconfirmed and unattempted versions distinct, with unknown taking exit precedence', () => {
    const output = projectNormalReport(
      executedNormal([
        result(),
        result({
          versionNumber: 2,
          state: 'UNKNOWN',
          targetDeleted: null,
          coreResult: null,
          error: { code: 'BULK_DELETE_REQUEST_FAILED', message: 'Reconcile exact targets.' },
        }),
        result({
          versionNumber: 3,
          state: 'NOT_ATTEMPTED',
          targetDeleted: null,
          coreResult: null,
          error: { code: 'EXECUTION_STOPPED', message: 'No further mutation was sent.' },
        }),
      ])
    );
    expect(output.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'unknown', 'not_attempted']);
    expect(output.summary).to.include({ succeeded: 1, unknown: 1, notAttempted: 1, failed: 0 });
    expect(output.outcome).to.equal('unknown');
    expect(mutationExitCode(output)).to.equal(1);
  });

  it('does not infer successful deletion from state alone without a Core acknowledgement', () => {
    const output = projectNormalReport(executedNormal([result({ coreResult: null })]));
    expect(output.summary.succeeded).to.equal(0);
    expect(output.results[0].outcome).to.equal('failed');
    expect(mutationExitCode(output)).to.equal(1);
  });

  it('copies diagnostics instead of exposing mutable plan objects and merges actual warnings', () => {
    const report = normal();
    report.plan.versions[0].error = { code: 'VERSION_NOT_FOUND', message: 'Absent.' };
    report.plan.warnings = ['A warning.'];
    const before = structuredClone(report);
    const output = projectNormalReport(report);
    output.results[0].error!.message = 'Changed output only.';
    output.warnings.push('Extra output warning.');
    expect(report).to.deep.equal(before);
    const executed = executedNormal([result()]);
    executed.plan.warnings = ['A warning.'];
    executed.deletion!.warnings = ['A warning.', 'Execution warning.'];
    expect(projectNormalReport(executed).warnings).to.deep.equal(['A warning.', 'Execution warning.']);
  });

  it('keeps saved-interview force impact separate from force execution blockers', () => {
    const output = projectForceReport(force());
    expect(output.impact!.interviewCount).to.equal(2);
    expect(output.impact!.interviewCountsByStatus).to.deep.equal([
      { status: 'Paused', count: 1 },
      { status: 'Error', count: 1 },
    ]);
    expect(output.results[0]).to.include({ action: 'delete', outcome: null });
    expect(output.results[0].blockingReasons).to.deep.equal([]);
    expect(output.summary).to.include({ wouldDelete: 1, blocked: 0, succeeded: 0 });
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('reports every backend force blocker without inventing blocker counts', () => {
    const report = force();
    report.plan.executionBlockers = [{ code: 'INTERVIEW_RUNNING', message: 'An interview is running.' }];
    report.plan.impact.outcome = 'BLOCKED';
    report.plan.impact.blockers = [...report.plan.executionBlockers];
    const output = projectForceReport(report);
    expect(output.results[0].blockingReasons).to.deep.equal([
      { code: 'INTERVIEW_RUNNING', message: 'An interview is running.', count: null },
    ]);
    expect(output.results[0].outcome).to.equal(null);
    expect(output.summary).to.include({ blocked: 1, wouldDelete: 0, succeeded: 0 });
    expect(mutationExitCode(output)).to.equal(0);
    report.dryRun = false;
    report.outcome = 'BLOCKED';
    expect(mutationExitCode(projectForceReport(report))).to.equal(1);
  });

  it('retains a fresh execution-time blocker without inventing a queued job', () => {
    const deletion = forceResult({
      state: 'BLOCKED',
      targetDeleted: false,
      jobId: null,
      status: null,
      response: {
        ...forcePlan().impact,
        dryRun: false,
        outcome: 'BLOCKED',
        blockers: [{ code: 'INTERVIEW_RUNNING', message: 'An interview started running.' }],
      },
    });
    const output = projectForceReport(force({ dryRun: false, confirmed: true, outcome: 'BLOCKED', deletion }));
    expect(output.execution).to.deep.equal({
      jobId: null,
      status: null,
    });
    expect(output.results[0].blockingReasons).to.deep.equal([
      { code: 'INTERVIEW_RUNNING', message: 'An interview started running.', count: null },
    ]);
    expect(output.results[0].outcome).to.equal('blocked');
    expect(output.execution).not.to.have.property('operations');
    expect(output.execution).not.to.have.property('hasMore');
    output.impact!.blockers[0].message = 'Changed output only.';
    expect(deletion.response!.blockers[0].message).to.equal('An interview started running.');
  });

  for (const state of ['QUEUED', 'IN_PROGRESS'] as const) {
    it(`reports ${state} force jobs without successful deletion outcomes`, () => {
      const deletion = forceResult({ state, status: state });
      deletion.response!.status = state;
      const report = force({ dryRun: false, confirmed: true, outcome: state, deletion });
      const output = projectForceReport(report);
      expect(output.results[0].outcome).to.equal(null);
      expect(output.summary.succeeded).to.equal(0);
      expect(output.outcome).to.equal(state === 'QUEUED' ? 'queued' : 'in_progress');
      expect(output.execution).to.deep.equal({ jobId: deletion.jobId, status: state });
      expect(mutationExitCode(output)).to.equal(0);
      const publicOutput = projectForceCommandResult(report);
      expect(publicOutput).to.include({ jobId: deletion.jobId, status: state, dryRun: false, outcome: output.outcome });
      expect(publicOutput.summary.succeeded).to.equal(0);
      expect(publicOutput.results).to.deep.equal([{ versionNumber: 1, action: 'delete' }]);
    });
  }

  it('fails a force preview when Core reports that the exact version no longer exists', () => {
    const report = force({ outcome: 'NOT_FOUND' });
    report.plan.impact.outcome = 'NOT_FOUND';
    report.plan.impact.versionNumber = null;
    const output = projectForceReport(report);
    expect(output.outcome).to.equal('failed');
    expect(output.results[0]).to.include({ action: 'error', outcome: 'failed', reasonCode: 'NOT_FOUND' });
    expect(output.summary).to.include({ failed: 1, succeeded: 0 });
    expect(mutationExitCode(output)).to.equal(1);
    expect(projectForceCommandResult(report)).to.include({ outcome: 'failed', dryRun: true, jobId: null });
  });

  it('keeps force failure, not-found and uncertainty distinct from queue acceptance', () => {
    for (const [state, expected, exit] of [
      ['FAILED', 'failed', 1],
      ['NOT_FOUND', 'failed', 1],
      ['UNKNOWN', 'unknown', 1],
    ] as const) {
      const output = projectForceReport(
        force({
          dryRun: false,
          confirmed: true,
          outcome: state,
          deletion: forceResult({ state, targetDeleted: null, jobId: null, status: null, response: null }),
        })
      );
      expect(output.results[0].outcome).to.equal(expected);
      expect(output.outcome).to.equal(expected);
      expect(mutationExitCode(output)).to.equal(exit);
    }
  });

  it('joins org-wide retention results by exact identities rather than repeated version numbers', () => {
    const report = prune({ dryRun: false, confirmed: true, outcome: 'PARTIAL' });
    report.plan.scope = { ...report.plan.scope, all: true, flowName: null };
    report.plan.flows.push(
      retentionFlow({
        definitionId: definitionB,
        apiName: 'OtherFlow',
        versions: [retentionVersion({ versionId: versionB })],
      })
    );
    report.deletion = {
      outcome: 'PARTIAL',
      warnings: [],
      results: [
        result({
          definitionId: definitionB,
          versionId: versionB,
          flowName: 'OtherFlow',
          coreResult: { versionId: versionB, outcome: 'DELETED', reasonCode: null, message: null, evidence: [] },
        }),
        result({
          state: 'BLOCKED',
          targetDeleted: false,
          coreResult: {
            versionId: versionA,
            outcome: 'BLOCKED',
            reasonCode: 'HAS_INTERVIEWS',
            message: 'Saved interviews.',
            evidence: [],
          },
        }),
      ],
    };
    const output = projectPruneReport(report);
    expect(output.flow).to.equal(null);
    expect(output.results.map((row) => [row.flow, row.versionId, row.outcome])).to.deep.equal([
      ['Invoice', versionA, 'blocked'],
      ['OtherFlow', versionB, 'succeeded'],
    ]);
    expect(output.summary).to.include({ succeeded: 1, blocked: 1 });
    expect(mutationExitCode(output)).to.equal(68);
  });

  it('does not count protected KEPT versions as unsuccessful cleanup even when Core blocks them', () => {
    const report = prune({ dryRun: false, confirmed: true, outcome: 'SUCCEEDED' });
    report.plan.flows[0].versions.push(
      retentionVersion({
        versionId: versionB,
        versionNumber: 2,
        disposition: 'KEPT',
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'LAST_VERSION',
        message: 'Keep a version.',
        reasons: [
          { code: 'LATEST_N', message: 'Keep latest.' },
          { code: 'ACTIVE_VERSION', message: 'Keep Active.' },
        ],
      })
    );
    report.deletion = { outcome: 'SUCCEEDED', results: [result()], warnings: [] };
    const output = projectPruneReport(report);
    expect(output.outcome).to.equal('succeeded');
    expect(output.summary).to.include({ succeeded: 1, kept: 1, blocked: 0, failed: 0 });
    expect(output.results[1]).to.include({ action: 'keep', outcome: null, reasonCode: 'LAST_VERSION' });
    expect(output.results[1].blockingReasons).to.deep.equal([]);
    expect(output.results[1].keepReason).to.deep.equal(report.plan.flows[0].versions[1].reasons);
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('includes planned blocked and assessment-error rows outside retention mutation candidates', () => {
    const report = prune({ dryRun: false, confirmed: true, outcome: 'SUCCEEDED' });
    report.plan.flows[0].versions.push(
      retentionVersion({
        versionId: versionB,
        disposition: 'BLOCKED',
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews.',
        reasons: [{ code: 'HAS_INTERVIEWS', message: 'Saved interviews.' }],
      }),
      retentionVersion({
        versionId: '301xx000003Ga9EAAS',
        disposition: 'ERROR',
        reasonCode: null,
        reasons: [{ code: 'RETENTION_AGE_UNAVAILABLE', message: 'Age is not available.' }],
      })
    );
    report.deletion = { outcome: 'SUCCEEDED', results: [result()], warnings: [] };
    const output = projectPruneReport(report);
    expect(output.outcome).to.equal('partial');
    expect(output.summary).to.include({ succeeded: 1, blocked: 1, failed: 1 });
    expect(output.results[2].error).to.deep.equal({
      code: 'RETENTION_AGE_UNAVAILABLE',
      message: 'Age is not available.',
    });
    expect(mutationExitCode(output)).to.equal(68);
  });

  it('does not turn a missing retention acknowledgement into a preview or a success', () => {
    const report = prune({ dryRun: false, confirmed: true, outcome: 'SUCCEEDED' });
    report.deletion = { outcome: 'SUCCEEDED', results: [], warnings: [] };
    const output = projectPruneReport(report);
    expect(output.results[0].outcome).to.equal('unknown');
    expect(output.summary).to.include({ succeeded: 0, unknown: 1, wouldDelete: 0 });
    expect(output.outcome).to.equal('unknown');
    expect(mutationExitCode(output)).to.equal(1);
  });

  it('returns success when retention has only kept versions and no deletion is necessary', () => {
    const report = prune({ dryRun: false, outcome: 'SUCCEEDED' });
    report.plan.flows[0].versions[0].disposition = 'KEPT';
    report.plan.flows[0].versions[0].reasons = [{ code: 'LATEST_N', message: 'Keep latest.' }];
    report.deletion = { outcome: 'SUCCEEDED', results: [], warnings: [] };
    const output = projectPruneReport(report);
    expect(output.summary).to.include({ kept: 1, succeeded: 0, wouldDelete: 0 });
    expect(output.rule).to.deep.equal({ keepLatest: 5, olderThan: '90d' });
    expect(mutationExitCode(output)).to.equal(0);
  });

  it('distinguishes cancellation from an explicit timeout without changing process state', () => {
    const originalExitCode = process.exitCode;
    const report = projectNormalReport(normal());
    expect(mutationExitCode({ ...report, outcome: 'cancelled' })).to.equal(1);
    expect(mutationExitCode({ ...report, outcome: 'timed_out' })).to.equal(69);
    expect(process.exitCode).to.equal(originalExitCode);
  });
});

describe('Flow version list exit policy', () => {
  const report = (
    outcomes: Array<'PASS' | 'BLOCKED' | 'ERROR'>,
    listTruncated = false,
    catalogComplete = !listTruncated
  ): Parameters<typeof listExitCode>[0] => ({
    listTruncated,
    catalogComplete,
    flows: [{ versions: outcomes.map((outcome) => ({ outcome })) }],
  });
  it('returns success for an empty list and assessed blocked rows', () => {
    expect(listExitCode(report([]))).to.equal(0);
    expect(listExitCode(report(['PASS', 'BLOCKED']))).to.equal(0);
  });
  it('returns partial for usable rows plus assessment errors or truncation', () => {
    expect(listExitCode(report(['PASS', 'ERROR']))).to.equal(68);
    expect(listExitCode(report(['BLOCKED', 'ERROR']))).to.equal(68);
    expect(listExitCode(report(['PASS'], true))).to.equal(68);
  });
  it('returns success after continuation reconciles an earlier truncated prefix', () => {
    expect(listExitCode(report(['PASS', 'BLOCKED'], true, true))).to.equal(0);
    expect(listExitCode(report(['PASS', 'ERROR'], true, true))).to.equal(68);
    expect(listExitCode(report(['ERROR'], true, true))).to.equal(1);
  });
  it('does not mistake a nontruncated filtered list for an incomplete read', () => {
    expect(listExitCode(report(['PASS', 'BLOCKED'], false, false))).to.equal(0);
  });
  it('returns failure when there are no fully assessed rows in an incomplete result', () => {
    expect(listExitCode(report(['ERROR']))).to.equal(1);
    expect(listExitCode(report([], true))).to.equal(1);
  });
});
