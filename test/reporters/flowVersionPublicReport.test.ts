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
import type { FlowVersionDeleteResult, FlowVersionDeleteTarget } from '@salesforce/flow-node';
import {
  formatVersionDeleteReport,
  type FlowVersionDeleteCommandReport,
} from '../../src/commands/flow/version/delete.js';
import type { FlowVersionPruneCommandReport } from '../../src/commands/flow/version/prune.js';
import type { RetentionVersion } from '../../src/services/flowVersionRetention.js';
import type { FlowVersionAsyncDeleteReport } from '../../src/services/flowVersionAsyncDelete.js';
import type { FlowVersionAsyncPruneReport } from '../../src/services/flowVersionAsyncPrune.js';
import { projectPruneReport } from '../../src/reporters/flowVersionMutationReport.js';
import {
  projectAsyncDeleteCommandResult,
  projectAsyncPruneCommandResult,
  projectNormalCommandResult,
  projectPruneCommandResult,
} from '../../src/reporters/flowVersionPublicReport.js';
import { publicBlockingReason } from '../../src/reporters/flowVersionReasons.js';

const definitionId = '300xx000000bojNAAQ';
const versionId = '301xx000003Ga19AAC';
const orgId = '00D000000000001EAA';
const target = (overrides: Partial<FlowVersionDeleteTarget> = {}): FlowVersionDeleteTarget => ({
  definitionId,
  versionId,
  flowName: 'Invoice',
  namespace: null,
  versionNumber: 1,
  status: 'Draft',
  assessment: { versionId, outcome: 'PASS', reasonCode: null, message: null, evidence: [] },
  error: null,
  ...overrides,
});
const normal = (versions: FlowVersionDeleteTarget[] = [target()]): FlowVersionDeleteCommandReport => ({
  contractVersion: '2',
  mode: 'NORMAL',
  targetOrg: 'unit@example.invalid',
  apiVersion: '67.0',
  dryRun: true,
  confirmed: false,
  outcome: 'PREVIEWED',
  deletion: null,
  plan: {
    contractVersion: '2',
    orgId,
    definitionId,
    flowName: 'Invoice',
    namespace: null,
    requestedVersions: versions.map((v) => v.versionNumber),
    versions,
    availableVersionCount: 10,
    warnings: [],
  },
});
const executed = (overrides: Partial<FlowVersionDeleteResult> = {}): FlowVersionDeleteResult => ({
  ...target(),
  state: 'SUCCEEDED',
  source: 'CORE',
  targetDeleted: true,
  coreResult: { versionId, outcome: 'DELETED', reasonCode: null, message: null, evidence: [] },
  ...overrides,
});
const retentionVersion = (overrides: Partial<RetentionVersion> = {}): RetentionVersion => ({
  versionId,
  versionNumber: 1,
  versionName: 'Version 1',
  status: 'Draft',
  createdDate: '2026-01-01T00:00:00Z',
  lastModifiedDate: '2026-01-01T00:00:00Z',
  ageDays: 100,
  createdById: null,
  createdByName: null,
  referenceCount: null,
  pausedInterviewCount: 0,
  failedInterviewCount: 0,
  deletable: true,
  outcome: 'PASS',
  reasonCode: null,
  message: null,
  disposition: 'CANDIDATE',
  retentionAgeDays: 100,
  assessment: { versionId, outcome: 'PASS', reasonCode: null, message: null, evidence: [] },
  reasons: [],
  ...overrides,
});
const prune = (versions: RetentionVersion[]): FlowVersionPruneCommandReport => ({
  contractVersion: '1',
  mode: 'RETENTION',
  targetOrg: 'unit@example.invalid',
  apiVersion: '67.0',
  dryRun: true,
  confirmed: false,
  outcome: 'PREVIEWED',
  deletion: null,
  plan: {
    orgId,
    generatedAt: '2026-11-12T00:00:00Z',
    scope: { flowName: 'Invoice', namespace: null, all: false, allNamespaces: true },
    policy: { keepLatest: 2, olderThanDays: 90 },
    flows: [{ definitionId, apiName: 'Invoice', label: 'Invoice', versionCount: 10, limitPercent: 20, versions }],
  },
});

describe('Flow version public report contract', () => {
  it('previews actions without pretending an outcome or deletion was acknowledged', () => {
    const input = normal([
      target(),
      target({
        versionNumber: 2,
        assessment: {
          versionId,
          outcome: 'BLOCKED',
          reasonCode: 'HAS_INTERVIEWS',
          message: 'Saved interviews exist.',
          evidence: [],
        },
      }),
    ]);
    const result = projectNormalCommandResult(input);
    expect(result.results).to.deep.equal([
      { versionNumber: 1, action: 'delete', reasonCode: null, message: null },
      {
        versionNumber: 2,
        action: 'blocked',
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews exist.',
        blockingReasons: [{ code: 'INTERVIEWS', count: null, message: 'Saved interviews exist.' }],
      },
    ]);
    expect(result.results.every((row) => !Object.hasOwn(row, 'outcome'))).to.equal(true);
    expect(result.summary).to.deep.equal({ succeeded: 0, blocked: 1, failed: 0, unconfirmed: 0 });
    expect(input.plan.versions[1].assessment?.reasonCode).to.equal('HAS_INTERVIEWS');
    expect(result).not.to.have.any.keys('plan', 'deletion', 'execution');
  });

  it('keeps an uncertain acknowledgement distinct from a known unattempted request', () => {
    const results = [
      executed(),
      executed({ versionNumber: 2, state: 'UNKNOWN', targetDeleted: null, coreResult: undefined }),
      executed({
        versionNumber: 3,
        state: 'NOT_ATTEMPTED',
        targetDeleted: false,
        coreResult: undefined,
        error: { code: 'NOT_ATTEMPTED', message: 'No request was sent for this target.' },
      }),
    ];
    const input = normal(results);
    input.dryRun = false;
    input.confirmed = true;
    input.outcome = 'UNKNOWN';
    input.deletion = {
      contractVersion: '2',
      mode: 'NORMAL',
      orgId,
      definitionId,
      flowName: 'Invoice',
      namespace: null,
      outcome: 'UNKNOWN',
      results,
      warnings: [],
    };
    const output = projectNormalCommandResult(input);
    expect(output.results.map((row) => row.outcome)).to.deep.equal(['succeeded', 'unconfirmed', 'failed']);
    expect(output.summary).to.deep.equal({ succeeded: 1, blocked: 0, failed: 1, unconfirmed: 1 });
    expect(output.results[2].error).to.equal('No request was sent for this target.');
    expect(output.summary).not.to.have.any.keys('unknown', 'notAttempted');
  });

  for (const outcome of ['BLOCKED', 'ERROR'] as const) {
    for (const message of ['Backend failure text without a reason code.', null]) {
      it(`preserves ${outcome} facts with no reason code and ${message === null ? 'no message' : 'a message'}`, () => {
        const version = executed({
          state: outcome === 'BLOCKED' ? 'BLOCKED' : 'FAILED',
          targetDeleted: false,
          error: null,
          coreResult: { versionId, outcome, reasonCode: null, message, evidence: [] },
        });
        const input = normal([version]);
        input.dryRun = false;
        input.confirmed = true;
        input.outcome = 'FAILED';
        input.deletion = {
          contractVersion: '2',
          mode: 'NORMAL',
          orgId,
          definitionId,
          flowName: 'Invoice',
          namespace: null,
          outcome: 'FAILED',
          results: [version],
          warnings: [],
        };
        const before = structuredClone(input);
        const output = projectNormalCommandResult(input);
        const rowOutcome = outcome === 'BLOCKED' ? 'blocked' : 'failed';
        expect(output.results).to.deep.equal([{ versionNumber: 1, outcome: rowOutcome, reasonCode: null, message }]);
        expect(output.summary[rowOutcome]).to.equal(1);
        expect(output.results[0]).not.to.have.any.keys('error', 'blockingReasons');
        const consoleOutput = formatVersionDeleteReport(input);
        expect(consoleOutput).to.include(outcome === 'BLOCKED' ? 'BLOCKED' : 'FAILED');
        if (message !== null) expect(consoleOutput).to.include(message);
        expect(consoleOutput).not.to.include('DELETE_ERROR');
        expect(input).to.deep.equal(before);
      });
    }
  }

  it('projects actual retention reasons and omits preview row outcomes', () => {
    const input = prune([
      retentionVersion({ disposition: 'KEPT', reasons: [{ code: 'ACTIVE_VERSION', message: 'Active.' }] }),
      retentionVersion({ versionNumber: 2, disposition: 'KEPT', reasons: [{ code: 'LATEST_N', message: 'Latest.' }] }),
      retentionVersion({
        versionNumber: 3,
        disposition: 'KEPT',
        reasons: [{ code: 'AGE_THRESHOLD', message: 'Recent.' }],
      }),
    ]);
    const result = projectPruneCommandResult(input);
    expect(result.results.map((row) => row.keepReason)).to.deep.equal(['active', 'latest', 'recent']);
    expect(result.results.every((row) => !Object.hasOwn(row, 'outcome'))).to.equal(true);
    expect(result).to.include({ versionCountBefore: 10, versionCountAfter: null });
    expect(result.rule).to.deep.equal({ keepLatest: 2, olderThan: '90d' });
    expect(result.summary.kept).to.equal(3);
  });

  for (const code of ['PREVIOUSLY_ACTIVE', 'ROLLBACK_TIME_TIE', 'ROLLBACK_TIME_UNAVAILABLE']) {
    it(`preserves the ${code} retention explanation without inventing an alias`, () => {
      const reasons = [{ code, message: 'Keep this rollback candidate.' }];
      const input = prune([retentionVersion({ disposition: 'KEPT', reasons })]);
      const output = projectPruneCommandResult(input);
      expect(output.results[0]).to.deep.equal({ versionNumber: 1, action: 'keep', keepReasons: reasons });
      expect(output.results[0].keepReasons).not.to.equal(reasons);
      expect(output.summary).to.include({ kept: 1, succeeded: 0 });
    });
  }

  it('uses the actual post-delete inventory count rather than subtracting acknowledgements', () => {
    const input = prune([retentionVersion()]);
    input.dryRun = false;
    input.confirmed = true;
    input.outcome = 'SUCCEEDED';
    input.deletion = {
      outcome: 'SUCCEEDED',
      results: [executed()],
      warnings: [],
      counts: [{ definitionId, flowName: 'Invoice', versionCountBefore: 10, versionCountAfter: 10 }],
    };
    expect(projectPruneCommandResult(input)).to.include({ versionCountBefore: 10, versionCountAfter: 10 });
    input.deletion.counts![0].versionCountAfter = null;
    expect(projectPruneCommandResult(input).versionCountAfter).to.equal(null);
  });

  it('does not manufacture an interview count from a message or partial categories', () => {
    expect(publicBlockingReason('HAS_INTERVIEWS', 'HAS_INTERVIEWS (99)')).to.deep.equal({
      code: 'INTERVIEWS',
      message: 'HAS_INTERVIEWS (99)',
      count: null,
    });
    expect(publicBlockingReason('HAS_INTERVIEWS', null, 4)).to.deep.equal({ code: 'INTERVIEWS', count: 4 });
    expect(publicBlockingReason('HAS_WAIT_CONDITIONS', 'Wait registration exists.')).to.deep.equal({
      code: 'HAS_WAIT_CONDITIONS',
      message: 'Wait registration exists.',
    });
    expect(publicBlockingReason('STATUS_NOT_DELETABLE', null)).to.deep.equal({ code: 'STATUS_NOT_DELETABLE' });
    for (const code of ['constructor', 'toString', '__proto__']) {
      expect(publicBlockingReason(code, null)).to.deep.equal({ code });
    }
  });

  for (const code of ['ACTIVE_VERSION', 'LAST_VERSION', 'PACKAGED_VERSION', 'HAS_WAIT_CONDITIONS']) {
    for (const count of [0, 7]) {
      it(`does not attach the saved-interview total ${count} to ${code}`, () => {
        const message = 'This version can&#39;t be deleted.';
        const input = normal([
          target({
            savedInterviewCount: count,
            assessment: { versionId, outcome: 'BLOCKED', reasonCode: code, message, evidence: [] },
          }),
        ]);
        const before = structuredClone(input);
        const row = projectNormalCommandResult(input).results[0];
        expect(publicBlockingReason(code, message, count)).to.deep.equal({ code, message });
        expect(row.blockingReasons).to.deep.equal([{ code, message }]);
        expect(row).to.include({ savedInterviewCount: count, reasonCode: code, message });
        expect(input).to.deep.equal(before);
      });
    }
  }

  for (const count of [0, 7, null]) {
    it(`retains the server interview total ${String(count)} and original message in JSON`, () => {
      const message = 'This version&#39;s saved interviews block deletion.';
      const input = normal([
        target({
          savedInterviewCount: count,
          assessment: { versionId, outcome: 'BLOCKED', reasonCode: 'HAS_INTERVIEWS', message, evidence: [] },
        }),
      ]);
      const before = structuredClone(input);
      const row = projectNormalCommandResult(input).results[0];
      expect(row.blockingReasons).to.deep.equal([{ code: 'INTERVIEWS', message, count }]);
      expect(row.message).to.equal(message);
      expect(input).to.deep.equal(before);
    });
  }

  it('keeps normal preview facts at the same paths after a job is queued', () => {
    const preview = projectNormalCommandResult(normal());
    const report: FlowVersionAsyncDeleteReport = {
      contractVersion: '1',
      mode: 'ASYNC_DELETE',
      targetOrg: 'unit@example.invalid',
      apiVersion: '69.0',
      flow: 'Invoice',
      dryRun: false,
      confirmed: true,
      outcome: 'queued',
      jobId: '08P000000000001',
      status: 'Scheduled',
      submission: 'acknowledged',
      queuedVersions: [1],
      versions: [],
      notQueued: [],
      preview,
      error: null,
    };
    const output = projectAsyncDeleteCommandResult(report);
    expect(output.results).to.deep.equal(preview.results);
    expect(output.summary).to.deep.equal(preview.summary);
    expect(output).to.include({ dryRun: false, outcome: 'queued', jobId: report.jobId, status: 'Scheduled' });
    expect(output.summary.succeeded).to.equal(0);
    expect(output.results[0]).not.to.have.property('outcome');
    expect(output).not.to.have.any.keys('preview', 'plan', 'deletion');
    expect(preview.dryRun).to.equal(true);
  });

  it('preserves org-wide Flow identities and separates preview rules from the queued server policy', () => {
    const preview = prune([retentionVersion()]);
    preview.plan.scope = { flowName: null, namespace: null, all: true, allNamespaces: true };
    preview.plan.flows.push({
      ...preview.plan.flows[0],
      definitionId: '300xx000000bojOAAQ',
      apiName: 'Purchase',
      label: 'Purchase',
      versions: [retentionVersion()],
    });
    const report: FlowVersionAsyncPruneReport = {
      contractVersion: '1',
      mode: 'ASYNC_PRUNE',
      targetOrg: 'unit@example.invalid',
      apiVersion: '69.0',
      flow: null,
      rule: { keepLatest: null, olderThanDays: 90, ageBasis: 'CREATED_DATE' },
      dryRun: true,
      confirmed: false,
      outcome: 'previewed',
      jobId: null,
      status: null,
      submission: 'not_submitted',
      preview: projectPruneReport(preview),
      versions: null,
      error: null,
      warnings: [],
    };
    const output = projectAsyncPruneCommandResult(report, preview);
    expect(output.flow).to.equal(null);
    expect(output.results.map((row) => [row.flow, row.versionNumber])).to.deep.equal([
      ['Invoice', 1],
      ['Purchase', 1],
    ]);
    expect(output.rule).to.deep.equal({ keepLatest: 2, olderThan: '90d' });
    expect(output.serverPolicy).to.deep.equal(report.rule);
    expect(output.summary.succeeded).to.equal(0);
    expect(output).to.include({ versionCountBefore: null, versionCountAfter: null });
    expect(output).not.to.have.any.keys('preview', 'plan', 'deletion');
    expect(report.rule.keepLatest).to.equal(null);
  });
});
