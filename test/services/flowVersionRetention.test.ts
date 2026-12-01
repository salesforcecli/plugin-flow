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
import sinon from 'sinon';
import {
  FlowVersionDeleteRequestError,
  FlowVersionDeleteService,
  FlowVersionError,
  type ConnectFlowVersionListReport,
  type ConnectFlowVersionListVersion,
  type FlowVersionAssessmentTarget,
  type FlowVersionCoreDeleteResult,
} from '@salesforce/flow-node';
import {
  classifyRetentionFlow,
  FlowVersionRetentionService,
  retentionPolicy,
} from '../../src/services/flowVersionRetention.js';

const checksum = (base: string): string =>
  base +
  [0, 5, 10]
    .map(
      (start) =>
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'[
          [...base.slice(start, start + 5)].reduce((mask, char, bit) => mask | (/[A-Z]/.test(char) ? 1 << bit : 0), 0)
        ]
    )
    .join('');
const orgId = checksum('00D000000000001');
const definitionId = checksum('300000000000001');
const row = (n: number, extra: Partial<ConnectFlowVersionListVersion> = {}): ConnectFlowVersionListVersion => ({
  versionId: checksum(`301${String(n).padStart(12, '0')}`),
  versionNumber: n,
  versionName: null,
  status: 'Draft',
  createdDate: '2026-01-01T00:00:00Z',
  ageDays: 299,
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
  ...extra,
});
const report = (versions: ConnectFlowVersionListVersion[]): ConnectFlowVersionListReport => ({
  contractVersion: '1',
  orgId,
  generatedAt: '2026-10-27T00:00:00Z',
  scope: { all: false, flowName: 'billing__Invoice', namespace: null, allNamespaces: true },
  filters: { status: null, olderThan: null, minPercent: null, deletable: false },
  versionLimit: 50,
  returnedVersionCount: versions.length,
  candidateVersionCount: versions.length,
  listTruncated: false,
  catalogComplete: true,
  nextOffset: null,
  flows: [
    {
      definitionId,
      apiName: 'billing__Invoice',
      label: 'Invoice',
      versionCount: versions.length,
      limitPercent: versions.length * 2,
      versions,
    },
  ],
});
const asOf = '2026-10-27T00:00:00Z';
const modifiedDaysAgo = (days: number): string => new Date(Date.parse(asOf) - days * 86_400_000).toISOString();
const policy = { keepLatest: 1, olderThanDays: 90 };
const classify = (versions: ConnectFlowVersionListVersion[]): ReturnType<typeof classifyRetentionFlow> =>
  classifyRetentionFlow(report(versions).flows[0], policy, asOf);
const classifyLegacy = (versions: ConnectFlowVersionListVersion[]): ReturnType<typeof classifyRetentionFlow> =>
  classifyRetentionFlow(report(versions).flows[0], policy, asOf, true);
const reject = async (operation: Promise<unknown>, code: string): Promise<void> => {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).to.have.property('code', code);
};

describe('C4 retention policy', () => {
  it('protects Active and latest N without protecting older Obsolete versions', () => {
    const result = classify([
      row(1, { status: 'Active' }),
      row(2, { status: 'Obsolete', statusChangeDate: '2026-03-01T12:00:00Z' }),
      row(3, {
        status: 'Obsolete',
        statusChangeDate: '2026-02-01T12:00:00Z',
        lastModifiedDate: '2026-01-01T00:00:00Z',
      }),
      row(4),
      row(7),
    ]);
    expect(result.versions.map((item) => item.disposition)).to.deep.equal([
      'KEPT',
      'CANDIDATE',
      'CANDIDATE',
      'CANDIDATE',
      'KEPT',
    ]);
  });

  it('never lets a null timestamp beat a stored time', () => {
    const result = classifyLegacy([
      row(1, { status: 'Obsolete', statusChangeDate: null }),
      row(2, { status: 'Obsolete', statusChangeDate: '2026-03-01T12:00:00Z' }),
      row(3),
    ]);
    expect(result.versions[0].disposition).to.equal('CANDIDATE');
    expect(result.versions[1].disposition).to.equal('KEPT');
  });

  it('conservatively protects all tied newest timestamps and all Obsolete when every timestamp is null', () => {
    const tied = classifyLegacy([
      row(1, { status: 'Obsolete', statusChangeDate: '2026-03-01T12:00:00Z' }),
      row(2, { status: 'Obsolete', statusChangeDate: '2026-03-01T12:00:00Z' }),
      row(3),
    ]);
    expect(tied.versions.slice(0, 2).map((item) => item.reasons[0].code)).to.deep.equal([
      'ROLLBACK_TIME_TIE',
      'ROLLBACK_TIME_TIE',
    ]);
    const undated = classifyLegacy([row(1, { status: 'Obsolete' }), row(2, { status: 'Obsolete' }), row(3)]);
    expect(undated.versions.slice(0, 2).map((item) => item.reasons[0].code)).to.deep.equal([
      'ROLLBACK_TIME_UNAVAILABLE',
      'ROLLBACK_TIME_UNAVAILABLE',
    ]);
  });

  it('distinguishes old-server missing field from valid stored null', () => {
    const version = row(1);
    Reflect.deleteProperty(version, 'statusChangeDate');
    expect(classify([version, row(2)]).versions[0].disposition).to.equal('CANDIDATE');
    expect(() => classifyLegacy([version, row(2)])).to.throw('Rebuild and restart');
  });

  it('does not authorize a Flow when an unknown status prevents determining the protected set', () => {
    const result = classify([row(1, { status: null }), row(2), row(3)]);
    expect(result.versions.every((item) => item.disposition === 'ERROR')).to.equal(true);
  });

  it('uses Last Modified Date while preserving list blockers and errors', () => {
    const result = classify([
      row(1, { outcome: 'BLOCKED', deletable: false, reasonCode: 'HAS_INTERVIEWS', ageDays: 0 }),
      row(2, { outcome: 'ERROR', deletable: false, reasonCode: 'OPERATIONAL', ageDays: null }),
      row(3, { ageDays: 299, lastModifiedDate: modifiedDaysAgo(89) }),
      row(4, { ageDays: 0, lastModifiedDate: modifiedDaysAgo(91) }),
      row(5, { ageDays: 299, lastModifiedDate: null }),
      row(6),
    ]);
    expect(result.versions.map((item) => item.disposition)).to.deep.equal([
      'BLOCKED',
      'ERROR',
      'KEPT',
      'CANDIDATE',
      'ERROR',
      'KEPT',
    ]);
    expect(result.versions[1].retentionAgeDays).to.equal(299);
    expect(result.versions[4].reasons[0].code).to.equal('RETENTION_AGE_UNAVAILABLE');
  });

  it('keeps versions exactly at the modified-date cutoff and selects only strictly older versions', () => {
    const result = classify([
      row(1, { lastModifiedDate: modifiedDaysAgo(90) }),
      row(2, { lastModifiedDate: new Date(Date.parse(modifiedDaysAgo(90)) - 1).toISOString() }),
      row(3),
    ]);
    expect(result.versions.map((item) => item.disposition)).to.deep.equal(['KEPT', 'CANDIDATE', 'KEPT']);
    expect(result.versions[0].reasons[0].code).to.equal('AGE_THRESHOLD');
  });

  it('keeps young rows before checking backend eligibility, while preserving actual backend error and blocker metadata', () => {
    const result = classify([
      row(1, {
        ageDays: 299,
        lastModifiedDate: modifiedDaysAgo(3),
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'PAUSED_INTERVIEWS',
        message: 'PAUSED_INTERVIEWS (1)',
      }),
      row(2, {
        ageDays: 299,
        lastModifiedDate: modifiedDaysAgo(4),
        outcome: 'ERROR',
        deletable: false,
        reasonCode: 'OPERATIONAL',
      }),
      row(3),
    ]);
    expect(result.versions.slice(0, 2).map((item) => item.disposition)).to.deep.equal(['KEPT', 'KEPT']);
    expect(result.versions[0].message).to.equal('PAUSED_INTERVIEWS (1)');
    expect(result.versions[1].outcome).to.equal('ERROR');
  });

  it('validates configurable retention values without inventing alternate units or zero retained versions', () => {
    expect(retentionPolicy(5, '90d')).to.deep.equal({ keepLatest: 5, olderThanDays: 90 });
    for (const keep of [0, -1, 1.2, Number.NaN]) expect(() => retentionPolicy(keep, '90d')).to.throw();
    for (const age of ['90', '1h', '-1d', '1.2d', '36501d']) expect(() => retentionPolicy(5, age)).to.throw();
  });
});

describe('C4 retention execution', () => {
  const sandbox = sinon.createSandbox();
  let current: ConnectFlowVersionListReport;
  let currentOrg: string;
  let list: sinon.SinonStub;
  let assess: sinon.SinonStub;
  let remove: sinon.SinonStub;
  let service: FlowVersionRetentionService;

  beforeEach(() => {
    current = report([row(3), row(2), row(1)]);
    currentOrg = orgId;
    list = sandbox.stub().callsFake(() => structuredClone(current));
    assess = sandbox.stub().throws('Prune must use list eligibility without a separate assessment request.');
    remove = sandbox.stub().callsFake((targets: readonly FlowVersionAssessmentTarget[]) => {
      const results: FlowVersionCoreDeleteResult[] = targets.map((target) => {
        const flow = current.flows.find((item) => item.definitionId === target.expectedDefinitionId)!;
        flow.versions = flow.versions.filter((version) => version.versionId !== target.versionId);
        flow.versionCount = flow.versions.length;
        flow.limitPercent = flow.versions.length * 2;
        return { versionId: target.versionId, outcome: 'DELETED', reasonCode: null, message: null, evidence: [] };
      });
      current.candidateVersionCount = current.returnedVersionCount = current.flows.reduce(
        (count, flow) => count + flow.versions.length,
        0
      );
      return Promise.resolve(results);
    });
    service = new FlowVersionRetentionService(
      { list },
      {
        getOrgId: () => currentOrg,
        inventory: sandbox.stub().throws('C4 does not guess namespace'),
        assessVersions: assess,
        deleteVersions: remove,
      }
    );
  });
  afterEach(() => {
    expect(assess.called, 'prune must never call the assessment endpoint').to.equal(false);
    sandbox.restore();
  });

  it('previews retention protections and list eligibility without assessment or mutation', async () => {
    const plan = await service.plan({ all: true }, policy);
    expect(list.calledOnceWithExactly({ all: true })).to.equal(true);
    expect(plan.flows[0].versions.map((item) => item.disposition)).to.deep.equal(['KEPT', 'CANDIDATE', 'CANDIDATE']);
    expect(plan.flows[0].versions.every((item) => item.assessment === null)).to.equal(true);
    expect(remove.called).to.equal(false);
  });

  it('snapshots the validated policy before the first asynchronous catalog read', async () => {
    let finish: (() => void) | undefined;
    list.callsFake(
      () =>
        new Promise<ConnectFlowVersionListReport>((resolve) => {
          finish = () => resolve(structuredClone(current));
        })
    );
    const supplied = { ...policy };
    const pending = service.plan({ all: true }, supplied);
    supplied.keepLatest = 3;
    supplied.olderThanDays = 0;
    finish!();
    const plan = await pending;
    expect(plan.policy).to.deep.equal(policy);
    expect(plan.flows[0].versions.filter((item) => item.disposition === 'CANDIDATE')).to.have.length(2);
  });

  it('uses list blockers and errors for async preview while retaining its rollback protection', async () => {
    current = report([
      row(1, {
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews remain.',
      }),
      row(2, {
        outcome: 'ERROR',
        deletable: false,
        reasonCode: 'OPERATIONAL',
        message: 'Interview lookup unavailable.',
      }),
      row(3),
      row(4, { status: 'Obsolete', statusChangeDate: '2026-03-01T12:00:00Z' }),
      row(5),
    ]);
    const plan = await service.plan({ all: true }, policy, { legacyRollbackProtection: true });
    expect(plan.flows[0].versions.map((item) => item.disposition)).to.deep.equal([
      'BLOCKED',
      'ERROR',
      'CANDIDATE',
      'KEPT',
      'KEPT',
    ]);
    expect(plan.flows[0].versions[0].reasons).to.deep.equal([
      { code: 'HAS_INTERVIEWS', message: 'Saved interviews remain.' },
    ]);
    expect(plan.flows[0].versions[1].reasons).to.deep.equal([
      { code: 'OPERATIONAL', message: 'Interview lookup unavailable.' },
    ]);
    expect(plan.flows[0].versions[3].reasons[0].code).to.equal('PREVIOUSLY_ACTIVE');
    expect(plan.flows[0].versions.every((item) => item.assessment === null)).to.equal(true);
    expect(remove.called).to.equal(false);
    await service.execute(plan);
    expect(remove.args).to.deep.equal([[[{ versionId: row(3).versionId, expectedDefinitionId: definitionId }]]]);
  });

  it('preserves list blockers and errors without calculating alternate eligibility', async () => {
    current = report([
      row(1, {
        status: 'Obsolete',
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews remain.',
        pausedInterviewCount: 1,
      }),
      row(2, {
        outcome: 'ERROR',
        deletable: false,
        reasonCode: 'OPERATIONAL',
        message: 'Interview lookup unavailable.',
      }),
      row(3),
      row(4),
    ]);
    const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
    expect(plan.flows[0].versions.map((item) => item.disposition)).to.deep.equal([
      'BLOCKED',
      'ERROR',
      'CANDIDATE',
      'KEPT',
    ]);
    expect(plan.flows[0].versions[0].assessment).to.equal(null);
    expect(plan.flows[0].versions[0].reasons).to.deep.equal([
      { code: 'HAS_INTERVIEWS', message: 'Saved interviews remain.' },
    ]);
    expect(plan.flows[0].versions[1].assessment).to.equal(null);
    expect(plan.flows[0].versions[1].reasons).to.deep.equal([
      { code: 'OPERATIONAL', message: 'Interview lookup unavailable.' },
    ]);
    await service.execute(plan);
    expect(remove.args).to.deep.equal([[[{ versionId: row(3).versionId, expectedDefinitionId: definitionId }]]]);
  });

  it('propagates a catalog failure without assessment or deletion', async () => {
    list.rejects(new FlowVersionError('LIST_UNAVAILABLE', 'The catalog could not be loaded.'));
    await reject(service.plan({ all: true }, policy), 'LIST_UNAVAILABLE');
    expect(remove.called).to.equal(false);
  });

  it('classifies every Flow from the same complete catalog without assessment requests', async () => {
    const second = {
      ...structuredClone(current.flows[0]),
      definitionId: checksum('300000000000002'),
      apiName: 'OtherFlow',
      versions: [row(4), row(5)],
      versionCount: 2,
    };
    current.flows.push(second);
    current.candidateVersionCount = current.returnedVersionCount = 5;
    const plan = await service.plan({ all: true }, policy);
    expect(list.calledOnceWithExactly({ all: true })).to.equal(true);
    expect(
      plan.flows.map((flow) => ({
        definitionId: flow.definitionId,
        candidates: flow.versions
          .filter((version) => version.disposition === 'CANDIDATE')
          .map((version) => version.versionId),
      }))
    ).to.deep.equal([
      { definitionId, candidates: [row(2).versionId, row(1).versionId] },
      { definitionId: second.definitionId, candidates: [row(4).versionId] },
    ]);
    expect(remove.called).to.equal(false);
  });

  it('rejects incomplete catalogs and old backend metadata with no deletion', async () => {
    current.catalogComplete = false;
    await reject(service.plan({ all: true }, policy), 'RETENTION_CATALOG_INCOMPLETE');
    current.catalogComplete = true;
    Reflect.deleteProperty(current.flows[0].versions[0], 'statusChangeDate');
    await service.plan({ all: true }, policy);
    await reject(
      service.plan({ all: true }, policy, { legacyRollbackProtection: true }),
      'RETENTION_METADATA_UNAVAILABLE'
    );
    expect(remove.called).to.equal(false);
  });

  it('sends one Core deletion batch for all exact approved IDs of a fully qualified Flow', async () => {
    const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
    const result = await service.execute(plan);
    expect(result.outcome).to.equal('SUCCEEDED');
    expect(result.results.map((item) => item.versionNumber)).to.deep.equal([1, 2]);
    expect(remove.args).to.deep.equal([
      [
        [
          { versionId: row(1).versionId, expectedDefinitionId: definitionId },
          { versionId: row(2).versionId, expectedDefinitionId: definitionId },
        ],
      ],
    ]);
    expect(list.callCount).to.equal(3);
    expect(result.counts?.[0]).to.include({ versionCountBefore: 3, versionCountAfter: 1 });
    expect(list.args.every(([input]) => !('status' in input) && !('deletable' in input))).to.equal(true);
    expect(current.flows[0].versions.map((item) => item.versionNumber)).to.deep.equal([3]);
  });

  for (const [count, first, step] of [
    [201, 1, 1],
    [500, 1, 1],
    [500, 100_000_001, 2],
  ]) {
    it(`executes ${count} approved cleanup candidates starting at ${first} in one Core request`, async () => {
      current = report(Array.from({ length: count + 1 }, (_, index) => row(first + index * step)));
      current.versionLimit = 1_000;
      current.flows[0].limitPercent = ((count + 1) * 100) / current.versionLimit;
      const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
      expect(plan.flows[0].versions.filter((version) => version.disposition === 'CANDIDATE')).to.have.length(count);
      const result = await service.execute(plan);
      expect(result.outcome).to.equal('SUCCEEDED');
      expect(remove.calledOnce).to.equal(true);
      expect(remove.firstCall.args[0]).to.deep.equal(
        Array.from({ length: count }, (_, index) => ({
          versionId: row(first + index * step).versionId,
          expectedDefinitionId: definitionId,
        }))
      );
      expect(result.results).to.have.length(count);
      expect(current.flows[0].versions.map((version) => version.versionNumber)).to.deep.equal([first + count * step]);
      expect(assess.called).to.equal(false);
    });
  }

  it('reports an old Obsolete version with a saved interview as blocked rather than retained', async () => {
    current = report([
      row(1, {
        status: 'Obsolete',
        pausedInterviewCount: 1,
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'HAS_INTERVIEWS',
        message: 'Saved interviews remain.',
      }),
      row(2, { status: 'Active' }),
      row(3),
    ]);
    const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
    expect(plan.flows[0].versions.map((item) => item.disposition)).to.deep.equal(['BLOCKED', 'KEPT', 'KEPT']);
    expect(plan.flows[0].versions[0].reasons[0].code).to.equal('HAS_INTERVIEWS');
    expect(plan.legacyRollbackProtection).to.equal(undefined);
    expect(remove.called).to.equal(false);
  });

  it('preserves deletion acknowledgements if the final inventory read fails', async () => {
    const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
    list.onThirdCall().rejects(new Error('List unavailable'));
    const result = await service.execute(plan);
    expect(result.outcome).to.equal('SUCCEEDED');
    expect(result.results.every((item) => item.state === 'SUCCEEDED')).to.equal(true);
    expect(result.counts?.[0]).to.include({ versionCountBefore: 3, versionCountAfter: null });
    expect(result.after).to.equal(null);
    expect(result.warnings.join(' ')).to.include('remaining version count could not be read');
    expect(remove.calledOnce).to.equal(true);
  });

  it('never retargets a replaced version number after preview', async () => {
    const plan = await service.plan({ all: true }, policy);
    current.flows[0].versions[2].versionId = row(10).versionId;
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['FAILED', 'SUCCEEDED']);
    expect(result.results[0].error?.code).to.equal('TARGET_CHANGED');
    expect(remove.args).to.deep.equal([[[{ versionId: row(2).versionId, expectedDefinitionId: definitionId }]]]);
  });

  it('does not add newly eligible versions and rechecks the approved Last Modified Date before deletion', async () => {
    current.flows[0].versions[2].lastModifiedDate = modifiedDaysAgo(1);
    const plan = await service.plan({ all: true }, policy);
    current.flows[0].versions[2].lastModifiedDate = modifiedDaysAgo(100);
    current.flows[0].versions[1].lastModifiedDate = null;
    const result = await service.execute(plan);
    expect(result.results).to.have.length(1);
    expect(result.results[0]).to.include({ versionNumber: 2, state: 'FAILED' });
    expect(result.results[0].error?.code).to.equal('RETENTION_AGE_UNAVAILABLE');
    expect(remove.called).to.equal(false);
  });

  it('fresh retention check protects a candidate that became the rollback target before Core deletion', async () => {
    const plan = await service.plan({ all: true }, policy, { legacyRollbackProtection: true });
    list.onCall(list.callCount).callsFake(() => {
      current.flows[0].versions[2].status = 'Obsolete';
      current.flows[0].versions[2].statusChangeDate = '2026-10-27T12:00:00Z';
      return structuredClone(current);
    });
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['BLOCKED', 'SUCCEEDED']);
    expect(result.results[0].source).to.equal('CLIENT_POLICY');
    expect(remove.args).to.deep.equal([[[{ versionId: row(2).versionId, expectedDefinitionId: definitionId }]]]);
  });

  it('does not delete an approved candidate whose fresh list eligibility becomes an error', async () => {
    const plan = await service.plan({ all: true }, policy);
    Object.assign(current.flows[0].versions[2], { outcome: 'ERROR', deletable: false, reasonCode: 'OPERATIONAL' });
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['FAILED', 'SUCCEEDED']);
    expect(result.results[0].error?.code).to.equal('OPERATIONAL');
    expect(remove.args).to.deep.equal([[[{ versionId: row(2).versionId, expectedDefinitionId: definitionId }]]]);
  });

  for (const [code, status] of [
    ['HAS_INTERVIEWS', 'Draft'],
    ['PACKAGED_VERSION', 'Draft'],
    ['ACTIVE_VERSION', 'Active'],
  ] as const) {
    it(`preserves fresh ${code} details before deleting the remaining approved candidates`, async () => {
      const plan = await service.plan({ flowName: 'billing__Invoice' }, policy);
      const message = `Core reported ${code}.`;
      Object.assign(current.flows[0].versions[2], {
        status,
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: code,
        message,
      });
      const result = await service.execute(plan);
      expect(result.results.map((item) => item.state)).to.deep.equal(['BLOCKED', 'SUCCEEDED']);
      expect(result.results[0].error).to.deep.equal({ code, message });
      expect(remove.args).to.deep.equal([[[{ versionId: row(2).versionId, expectedDefinitionId: definitionId }]]]);
    });
  }

  it('retains actual Core blocker results while continuing eligible siblings', async () => {
    const plan = await service.plan({ all: true }, policy);
    remove.callsFake((targets: readonly FlowVersionAssessmentTarget[]) =>
      Promise.resolve(
        targets.map(
          (target): FlowVersionCoreDeleteResult => ({
            versionId: target.versionId,
            outcome: target.versionId === row(1).versionId ? 'BLOCKED' : 'DELETED',
            reasonCode: target.versionId === row(1).versionId ? 'HAS_INTERVIEWS' : null,
            message: target.versionId === row(1).versionId ? 'Saved interviews still point at this version.' : null,
            evidence: [],
          })
        )
      )
    );
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['BLOCKED', 'SUCCEEDED']);
    expect(result.results[0].source).to.equal('CORE');
    expect(result.results[0].coreResult).to.include({
      outcome: 'BLOCKED',
      reasonCode: 'HAS_INTERVIEWS',
      message: 'Saved interviews still point at this version.',
    });
    expect(result.results[0].coreResult?.evidence).to.deep.equal([]);
    expect(remove.args).to.deep.equal([
      [
        [
          { versionId: row(1).versionId, expectedDefinitionId: definitionId },
          { versionId: row(2).versionId, expectedDefinitionId: definitionId },
        ],
      ],
    ]);
  });

  it('preserves a Core error outcome and continues the next approved retention candidate', async () => {
    const plan = await service.plan({ all: true }, policy);
    remove.callsFake((targets: readonly FlowVersionAssessmentTarget[]) =>
      Promise.resolve(
        targets.map(
          (target): FlowVersionCoreDeleteResult => ({
            versionId: target.versionId,
            outcome: target.versionId === row(1).versionId ? 'ERROR' : 'DELETED',
            reasonCode: target.versionId === row(1).versionId ? 'DELETE_ERROR' : null,
            message: target.versionId === row(1).versionId ? 'The version could not be deleted.' : null,
            evidence: [],
          })
        )
      )
    );
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['FAILED', 'SUCCEEDED']);
    expect(result.results[0].source).to.equal('CORE');
    expect(result.results[0].coreResult?.outcome).to.equal('ERROR');
    expect(result.results[0].error?.code).to.equal('DELETE_ERROR');
    expect(remove.calledOnce).to.equal(true);
  });

  it('stops all later flows after an uncertain Core bulk-delete request', async () => {
    const second = {
      ...structuredClone(current.flows[0]),
      definitionId: checksum('300000000000002'),
      apiName: 'OtherFlow',
      versions: [row(4), row(5)],
    };
    second.versionCount = 2;
    current.flows.push(second);
    current.candidateVersionCount = current.returnedVersionCount = 5;
    list.callsFake((scope: { flowName?: string }) => {
      const value = structuredClone(current);
      if (scope.flowName) value.flows = value.flows.filter((flow) => flow.apiName === scope.flowName);
      return value;
    });
    remove.rejects(new FlowVersionDeleteRequestError('NETWORK', 'No response.', false, null, true));
    const result = await service.execute(await service.plan({ all: true }, policy));
    expect(result.results.map((item) => item.state)).to.deep.equal(['UNKNOWN', 'UNKNOWN', 'NOT_ATTEMPTED']);
    expect(remove.calledOnce).to.equal(true);
    expect(result.outcome).to.equal('UNKNOWN');
  });

  it('binds plans to the originating service/org and rejects mutation/replay', async () => {
    const plan = await service.plan({ all: true }, policy);
    await reject(service.execute(structuredClone(plan)), 'INVALID_RETENTION_PLAN');
    plan.policy.keepLatest = 2;
    await reject(service.execute(plan), 'INVALID_RETENTION_PLAN');
    const clean = await service.plan({ all: true }, policy);
    currentOrg = checksum('00D000000000002');
    await reject(service.execute(clean), 'ORG_MISMATCH');
    currentOrg = orgId;
    await service.execute(clean);
    await reject(service.execute(clean), 'RETENTION_PLAN_ALREADY_EXECUTED');
  });

  it('treats a lost execution report as UNKNOWN and stops instead of claiming that nothing happened', async () => {
    const plan = await service.plan({ all: true }, policy);
    sandbox.stub(FlowVersionDeleteService.prototype, 'execute').rejects(new Error('Unexpected failure'));
    const result = await service.execute(plan);
    expect(result.results.map((item) => item.state)).to.deep.equal(['UNKNOWN', 'UNKNOWN']);
    expect(result.results.every((item) => item.targetDeleted === null)).to.equal(true);
    expect(result.outcome).to.equal('UNKNOWN');
  });
});
