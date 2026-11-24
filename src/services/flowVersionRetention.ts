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

import {
  FlowVersionDeleteService,
  FlowVersionError,
  validateFlowVersionDeletePreviews,
  type ConnectFlowVersionListReport,
  type ConnectFlowVersionListFlow,
  type ConnectFlowVersionListVersion,
  type FlowVersionDeleteClient,
  type FlowVersionAssessmentResult,
  type FlowVersionDeleteResult,
  type FlowVersionDeletePlan,
  type FlowVersionDeleteExecutionReport,
  type FlowVersionInventory,
} from '@salesforce/flow-node';

export type RetentionPolicy = { keepLatest: number; olderThanDays: number };
export type RetentionReason = { code: string; message: string };
export type RetentionVersion = ConnectFlowVersionListVersion & {
  disposition: 'KEPT' | 'CANDIDATE' | 'BLOCKED' | 'ERROR';
  retentionAgeDays: number | null;
  assessment: FlowVersionAssessmentResult | null;
  reasons: RetentionReason[];
};
export type RetentionFlow = Omit<ConnectFlowVersionListFlow, 'versions'> & { versions: RetentionVersion[] };
export type RetentionPlan = {
  orgId: string;
  generatedAt: string;
  scope: ConnectFlowVersionListReport['scope'];
  policy: RetentionPolicy;
  /** Legacy rollback protection is used only by the separately authorized async preview. */
  legacyRollbackProtection?: true;
  versionLimit?: number;
  flows: RetentionFlow[];
};
export type RetentionExecution = {
  outcome: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'UNKNOWN';
  results: FlowVersionDeleteResult[];
  warnings: string[];
  counts?: Array<{
    definitionId: string;
    flowName: string;
    versionCountBefore: number | null;
    versionCountAfter: number | null;
  }>;
  /** Actual complete catalog read after execution, never inferred from acknowledgements. */
  after?: ConnectFlowVersionListReport | null;
};
export type RetentionScope = { flowName?: string; all?: boolean };
export type RetentionListClient = { list(input: RetentionScope): Promise<ConnectFlowVersionListReport> };

const interimNotice =
  'Rollback protection uses the newest Obsolete statusChangeDate. Packaging can update this timestamp; the product rule remains interim.';
const retentionWarnings = (legacyRollbackProtection: boolean): Set<string> =>
  new Set([
    ...(legacyRollbackProtection ? [interimNotice] : []),
    'Client retention checks are observations, not an atomic reservation against concurrent changes.',
  ]);
const statuses = new Set(['Active', 'Draft', 'Obsolete', 'InvalidDraft', 'UnderReview']);
const reason = (code: string, message: string): RetentionReason => ({ code, message });

const rollbackReason = (datedCount: number, rollbackCount: number): RetentionReason => {
  if (datedCount === 0)
    return reason(
      'ROLLBACK_TIME_UNAVAILABLE',
      'Keep all Obsolete versions because no stored status-change timestamp identifies a rollback candidate.'
    );
  if (rollbackCount > 1)
    return reason('ROLLBACK_TIME_TIE', 'Keep every Obsolete version tied for the newest statusChangeDate.');
  return reason(
    'PREVIOUSLY_ACTIVE',
    'Keep the Obsolete version with the newest statusChangeDate (interim rollback rule).'
  );
};
const recheckRestriction = (row: RetentionVersion): RetentionReason | undefined => {
  if (row.assessment && row.assessment.outcome !== 'PASS' && row.assessment.reasonCode)
    return reason(row.assessment.reasonCode, row.assessment.message ?? row.assessment.reasonCode);
  if (row.outcome !== 'PASS' && row.reasonCode) return reason(row.reasonCode, row.message ?? row.reasonCode);
  if (row.disposition === 'BLOCKED' || row.disposition === 'ERROR') return row.reasons[0];
  return undefined;
};
const stopsExecution = (row: FlowVersionDeleteResult): boolean =>
  row.state === 'UNKNOWN' ||
  row.state === 'NOT_ATTEMPTED' ||
  row.error?.code === 'ORG_MISMATCH' ||
  row.error?.code === 'ORG_CONTEXT_UNAVAILABLE';

const executionOutcome = (results: FlowVersionDeleteResult[]): RetentionExecution['outcome'] => {
  if (results.some((row) => row.state === 'UNKNOWN')) return 'UNKNOWN';
  const succeeded = results.filter((row) => row.state === 'SUCCEEDED').length;
  if (succeeded === results.length) return 'SUCCEEDED';
  return succeeded > 0 ? 'PARTIAL' : 'FAILED';
};

export const retentionPolicy = (keepLatest: number, olderThan: string): RetentionPolicy => {
  if (!Number.isSafeInteger(keepLatest) || keepLatest < 1) {
    throw new FlowVersionError('INVALID_RETENTION_POLICY', '--keep-latest must be an integer of at least 1.');
  }
  const match = /^(0|[1-9]\d*)d$/.exec(olderThan);
  const olderThanDays = match ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(olderThanDays) || olderThanDays > 36_500) {
    throw new FlowVersionError('INVALID_RETENTION_POLICY', '--older-than must be 0d to 36500d.');
  }
  return { keepLatest, olderThanDays };
};

/** Classifies retention protections and Last Modified Date age; delete assessment supplies eligibility separately. */
export const classifyRetentionFlow = (
  flow: ConnectFlowVersionListFlow,
  policy: RetentionPolicy,
  asOf = new Date().toISOString(),
  legacyRollbackProtection = false
): RetentionFlow => {
  for (const version of legacyRollbackProtection ? flow.versions : []) {
    if (!Object.hasOwn(version, 'statusChangeDate')) {
      throw new FlowVersionError(
        'RETENTION_METADATA_UNAVAILABLE',
        'C4 requires statusChangeDate from the Core list API. Rebuild and restart the updated backend, then preview again.'
      );
    }
  }
  const latest = new Set(
    [...flow.versions]
      .sort((left, right) => right.versionNumber - left.versionNumber)
      .slice(0, policy.keepLatest)
      .map((row) => row.versionId)
  );
  const obsolete = legacyRollbackProtection ? flow.versions.filter((row) => row.status === 'Obsolete') : [];
  const dated = obsolete.filter((row) => row.statusChangeDate !== null);
  const newest = dated.reduce((value, row) => Math.max(value, Date.parse(row.statusChangeDate!)), -Infinity);
  const rollback = new Set(
    obsolete
      .filter((row) =>
        dated.length ? row.statusChangeDate !== null && Date.parse(row.statusChangeDate!) === newest : true
      )
      .map((row) => row.versionId)
  );
  const unknownStatus = flow.versions.some((row) => row.status === null || !statuses.has(row.status));
  return {
    ...flow,
    versions: flow.versions.map((version): RetentionVersion => {
      const elapsed =
        version.lastModifiedDate === null ? Number.NaN : Date.parse(asOf) - Date.parse(version.lastModifiedDate);
      const row = {
        ...version,
        retentionAgeDays: Number.isFinite(elapsed) ? Math.floor(elapsed / 86_400_000) : null,
        assessment: null,
      };
      const reasons: RetentionReason[] = [];
      if (row.status === 'Active') reasons.push(reason('ACTIVE_VERSION', 'Keep the Active version.'));
      if (latest.has(row.versionId)) reasons.push(reason('LATEST_N', `Keep the latest ${policy.keepLatest} versions.`));
      if (legacyRollbackProtection && rollback.has(row.versionId))
        reasons.push(rollbackReason(dated.length, rollback.size));
      if (unknownStatus) {
        reasons.push(
          reason(
            'RETENTION_STATUS_UNAVAILABLE',
            'A version has no recognized status; the protected set cannot be established for this Flow.'
          )
        );
        return { ...row, disposition: 'ERROR', reasons };
      }
      if (reasons.length > 0) return { ...row, disposition: 'KEPT', reasons };
      if (row.retentionAgeDays === null)
        return {
          ...row,
          disposition: 'ERROR',
          reasons: [
            reason(
              'RETENTION_AGE_UNAVAILABLE',
              'Last Modified Date is unavailable; retention age cannot be established.'
            ),
          ],
        };
      if (elapsed <= policy.olderThanDays * 86_400_000)
        return {
          ...row,
          disposition: 'KEPT',
          reasons: [
            reason(
              'AGE_THRESHOLD',
              `Keep versions last modified within ${policy.olderThanDays} days, including the cutoff.`
            ),
          ],
        };
      if (!legacyRollbackProtection && row.outcome !== 'PASS') {
        const code = row.reasonCode ?? 'LIST_ELIGIBILITY_UNAVAILABLE';
        return {
          ...row,
          disposition: row.outcome === 'BLOCKED' && row.reasonCode !== null ? 'BLOCKED' : 'ERROR',
          reasons: [reason(code, row.message ?? code)],
        };
      }
      return {
        ...row,
        disposition: 'CANDIDATE',
        reasons: [
          reason(
            'RETENTION_CANDIDATE',
            'Inactive, outside the protected versions, and older than the Last Modified Date cutoff; delete assessment is required.'
          ),
        ],
      };
    }),
  };
};

/** Exact prepared targets are bound to this service and org and cannot be replayed or expanded. */
export class FlowVersionRetentionService {
  private readonly plans = new WeakMap<
    RetentionPlan,
    { snapshot: RetentionPlan; serialized: string; started: boolean }
  >();

  public constructor(
    private readonly listClient: RetentionListClient,
    private readonly deleteClient: FlowVersionDeleteClient
  ) {}

  private static localResult(
    flow: RetentionFlow,
    row: RetentionVersion,
    state: 'BLOCKED' | 'FAILED' | 'NOT_ATTEMPTED' | 'UNKNOWN',
    code: string,
    message: string
  ): FlowVersionDeleteResult {
    return {
      definitionId: flow.definitionId,
      versionId: row.versionId,
      flowName: flow.apiName,
      namespace: null,
      versionNumber: row.versionNumber,
      status: row.status,
      assessment: null,
      error: { code, message },
      state,
      targetDeleted: state === 'FAILED' || state === 'BLOCKED' ? false : null,
      source: 'CLIENT_POLICY',
      coreResult: null,
    };
  }

  private static selectApproved(
    flow: RetentionFlow,
    candidates: RetentionVersion[],
    fresh: RetentionFlow,
    byNumber: Map<number, FlowVersionDeleteResult>
  ): RetentionVersion[] {
    const selected: RetentionVersion[] = [];
    for (const approved of candidates) {
      const row = fresh.versions.find(
        (item) => item.versionId === approved.versionId && item.versionNumber === approved.versionNumber
      );
      if (!row) {
        byNumber.set(
          approved.versionNumber,
          FlowVersionRetentionService.localResult(
            flow,
            approved,
            'FAILED',
            'TARGET_CHANGED',
            'The exact approved version is no longer present.'
          )
        );
      } else if (row.disposition !== 'CANDIDATE') {
        const restriction = recheckRestriction(row);
        byNumber.set(
          approved.versionNumber,
          FlowVersionRetentionService.localResult(
            flow,
            approved,
            row.disposition === 'ERROR' ? 'FAILED' : 'BLOCKED',
            restriction?.code ??
              (row.disposition === 'ERROR' ? 'RETENTION_RECHECK_ERROR' : 'RETENTION_RECHECK_BLOCKED'),
            restriction?.message ?? row.reasons.map((item) => item.message).join(' ')
          )
        );
      } else {
        selected.push(approved);
      }
    }
    return selected;
  }

  private static validateExecution(
    flow: RetentionFlow,
    selected: RetentionVersion[],
    execution: FlowVersionDeleteExecutionReport
  ): void {
    if (execution.results.length !== selected.length)
      throw new FlowVersionError('INVALID_RETENTION_EXECUTION', 'Execution did not return every approved version.');
    for (const [index, result] of execution.results.entries()) {
      const approved = selected[index];
      if (
        result.definitionId !== flow.definitionId ||
        result.versionId !== approved.versionId ||
        result.versionNumber !== approved.versionNumber
      )
        throw new FlowVersionError('INVALID_RETENTION_EXECUTION', 'Execution returned an unexpected version.');
    }
  }

  public async plan(
    scope: RetentionScope,
    policy: RetentionPolicy,
    options: { legacyRollbackProtection?: true } = {}
  ): Promise<RetentionPlan> {
    const selectedPolicy = retentionPolicy(policy.keepLatest, `${policy.olderThanDays}d`);
    const legacyRollbackProtection = options.legacyRollbackProtection === true;
    const catalog = await this.catalog(scope);
    const flows: RetentionFlow[] = [];
    for (const flow of catalog.flows) {
      const classified = classifyRetentionFlow(flow, selectedPolicy, catalog.generatedAt, legacyRollbackProtection);
      const candidates = classified.versions.filter((row) => row.disposition === 'CANDIDATE');
      if (candidates.length > 0) {
        const targets = candidates.map((row) => ({
          versionId: row.versionId,
          expectedDefinitionId: flow.definitionId,
        }));
        try {
          this.assertOrg(catalog.orgId);
          // eslint-disable-next-line no-await-in-loop -- One independently assessed batch per Flow, never a mutation.
          const response = await this.deleteClient.assessVersions(targets);
          this.assertOrg(catalog.orgId);
          const assessments = validateFlowVersionDeletePreviews(response, targets);
          for (const [index, row] of candidates.entries()) {
            const assessment = assessments[index];
            row.assessment = assessment;
            if (assessment.outcome === 'PASS') {
              row.reasons = [
                reason(
                  'RETENTION_CANDIDATE',
                  'Inactive, outside the protected versions, older than the Last Modified Date cutoff, and passed delete preview.'
                ),
              ];
              continue;
            }
            row.disposition = assessment.outcome === 'BLOCKED' ? 'BLOCKED' : 'ERROR';
            row.reasons = [reason(assessment.reasonCode!, assessment.message ?? assessment.reasonCode!)];
          }
        } catch (error) {
          this.assertOrg(catalog.orgId);
          const detail =
            error instanceof FlowVersionError
              ? reason(error.code, error.message)
              : reason('RETENTION_ASSESSMENT_FAILED', 'Delete preview could not be completed for this Flow.');
          for (const row of candidates) {
            row.disposition = 'ERROR';
            row.assessment = null;
            row.reasons = [{ ...detail }];
          }
        }
      }
      flows.push(classified);
    }
    const plan: RetentionPlan = {
      orgId: catalog.orgId,
      generatedAt: catalog.generatedAt,
      scope: catalog.scope,
      policy: selectedPolicy,
      ...(legacyRollbackProtection ? { legacyRollbackProtection: true as const } : {}),
      versionLimit: catalog.versionLimit,
      flows,
    };
    this.plans.set(plan, { snapshot: structuredClone(plan), serialized: JSON.stringify(plan), started: false });
    return plan;
  }

  public async execute(input: RetentionPlan): Promise<RetentionExecution> {
    const prepared = this.plans.get(input);
    if (!prepared) {
      throw new FlowVersionError('INVALID_RETENTION_PLAN', 'Prepare and confirm an unchanged plan with this service.');
    }
    if (prepared.serialized !== JSON.stringify(input)) {
      throw new FlowVersionError('INVALID_RETENTION_PLAN', 'Prepare and confirm an unchanged plan with this service.');
    }
    if (prepared.started)
      throw new FlowVersionError('RETENTION_PLAN_ALREADY_EXECUTED', 'Prepare and confirm a new retention preview.');
    this.assertOrg(prepared.snapshot.orgId);
    prepared.started = true;
    const plan = structuredClone(prepared.snapshot);
    const results: FlowVersionDeleteResult[] = [];
    const warnings = retentionWarnings(plan.legacyRollbackProtection === true);
    let stopped = false;
    for (const flow of plan.flows) {
      const candidates = flow.versions
        .filter((row) => row.disposition === 'CANDIDATE')
        .sort((left, right) => left.versionNumber - right.versionNumber);
      if (candidates.length === 0) continue;
      if (stopped) {
        for (const row of candidates)
          results.push(
            FlowVersionRetentionService.localResult(
              flow,
              row,
              'NOT_ATTEMPTED',
              'EXECUTION_STOPPED',
              'No deletion was sent because a preceding result requires reconciliation.'
            )
          );
        continue;
      }
      const byNumber = new Map<number, FlowVersionDeleteResult>();
      let executionStarted = false;
      try {
        // eslint-disable-next-line no-await-in-loop -- Recheck the complete protected set once per Flow before mutation.
        const current = await this.catalog({ flowName: flow.apiName }, plan.orgId);
        const exact = current.flows.find(
          (item) => item.definitionId === flow.definitionId && item.apiName === flow.apiName
        );
        if (!exact)
          throw new FlowVersionError('TARGET_CHANGED', 'The exact approved Flow definition is no longer present.');
        const fresh = classifyRetentionFlow(
          exact,
          plan.policy,
          current.generatedAt,
          plan.legacyRollbackProtection === true
        );
        const selected = FlowVersionRetentionService.selectApproved(flow, candidates, fresh, byNumber);
        if (selected.length > 0) {
          // eslint-disable-next-line no-await-in-loop -- Prepare one exact approved subset per Flow without more HTTP reads.
          const { service, deletionPlan } = await this.prepareDeletion(flow, selected, exact);
          this.assertOrg(plan.orgId);
          executionStarted = true;
          // eslint-disable-next-line no-await-in-loop -- A lost acknowledgement must stop every later Flow's mutation.
          const execution = await service.execute(deletionPlan);
          FlowVersionRetentionService.validateExecution(flow, selected, execution);
          for (const result of execution.results) byNumber.set(result.versionNumber, result);
          for (const warning of execution.warnings) warnings.add(warning);
          stopped = execution.results.some(stopsExecution);
        }
      } catch (error) {
        const detail =
          error instanceof FlowVersionError
            ? { code: error.code, message: error.message }
            : {
                code: 'RETENTION_REVALIDATION_FAILED',
                message:
                  'The approved retention selection could not be revalidated. No deletion was sent for this Flow.',
              };
        for (const row of candidates) {
          if (byNumber.has(row.versionNumber)) continue;
          byNumber.set(
            row.versionNumber,
            FlowVersionRetentionService.localResult(
              flow,
              row,
              executionStarted ? 'UNKNOWN' : 'FAILED',
              detail.code,
              executionStarted
                ? 'Execution did not return a complete report. Reconcile the selected version IDs before trying again.'
                : detail.message
            )
          );
        }
        stopped = executionStarted || detail.code === 'ORG_MISMATCH' || detail.code === 'ORG_CONTEXT_UNAVAILABLE';
      }
      results.push(...candidates.map((row) => byNumber.get(row.versionNumber)!));
    }
    const inventory = await this.readRemainingCounts(plan, warnings);
    return { outcome: executionOutcome(results), results, warnings: [...warnings], ...inventory };
  }

  private async readRemainingCounts(
    plan: RetentionPlan,
    warnings: Set<string>
  ): Promise<Pick<RetentionExecution, 'counts' | 'after'>> {
    const counts = plan.flows.map((flow) => ({
      definitionId: flow.definitionId,
      flowName: flow.apiName,
      versionCountBefore: flow.versionCount,
      versionCountAfter: null as number | null,
    }));
    let after: ConnectFlowVersionListReport | null = null;
    try {
      after = await this.catalog(
        { ...(plan.scope.all ? { all: true } : { flowName: plan.scope.flowName! }) },
        plan.orgId
      );
      for (const count of counts) {
        const flow = after.flows.find((item) => item.definitionId === count.definitionId);
        count.versionCountAfter = flow?.versionCount ?? null;
        if (count.versionCountAfter === null)
          warnings.add(
            'The remaining version count is unavailable for an approved Flow. Run flow version list to check.'
          );
      }
    } catch {
      warnings.add(
        'Deletion acknowledgements are retained, but the remaining version count could not be read. Run flow version list to check the current inventory.'
      );
    }
    return { counts, after };
  }

  private async prepareDeletion(
    flow: RetentionFlow,
    selected: RetentionVersion[],
    exact: ConnectFlowVersionListFlow
  ): Promise<{ service: FlowVersionDeleteService; deletionPlan: FlowVersionDeletePlan }> {
    // No second catalog or per-version HTTP calls: the SDK receives the complete fresh identity snapshot.
    const service = new FlowVersionDeleteService({
      getOrgId: (): ReturnType<FlowVersionDeleteClient['getOrgId']> => this.deleteClient.getOrgId(),
      inventory: (): Promise<FlowVersionInventory> =>
        Promise.resolve({
          definitionId: exact.definitionId,
          flowName: flow.apiName,
          namespace: null,
          versions: exact.versions.map((row) => ({
            definitionId: exact.definitionId,
            versionId: row.versionId,
            flowName: flow.apiName,
            namespace: null,
            versionNumber: row.versionNumber,
            status: row.status!,
          })),
        }),
      assessVersions: (targets): ReturnType<FlowVersionDeleteClient['assessVersions']> =>
        this.deleteClient.assessVersions(targets),
      deleteVersions: (targets): ReturnType<FlowVersionDeleteClient['deleteVersions']> =>
        this.deleteClient.deleteVersions(targets),
    });
    const deletionPlan = await service.plan(
      { flowName: flow.apiName, versions: selected.map((row) => row.versionNumber).join(',') },
      { preview: false }
    );
    if (
      deletionPlan.definitionId !== flow.definitionId ||
      deletionPlan.versions.some((target, index) => target.versionId !== selected[index]?.versionId)
    )
      throw new FlowVersionError(
        'TARGET_CHANGED',
        'The exact approved versions changed. No replacements were selected.'
      );
    return { service, deletionPlan };
  }

  private async catalog(scope: RetentionScope, expectedOrg?: string): Promise<ConnectFlowVersionListReport> {
    const orgId = expectedOrg ?? this.deleteClient.getOrgId();
    this.assertOrg(orgId);
    const report = await this.listClient.list(scope);
    this.assertOrg(orgId);
    if (report.orgId !== orgId)
      throw new FlowVersionError('ORG_MISMATCH', 'The list response belongs to a different org.');
    if (!report.catalogComplete)
      throw new FlowVersionError(
        'RETENTION_CATALOG_INCOMPLETE',
        'Cleanup requires the complete unfiltered C1 catalog. No deletion was sent.'
      );
    return report;
  }

  private assertOrg(expected: string): void {
    if (this.deleteClient.getOrgId() !== expected)
      throw new FlowVersionError('ORG_MISMATCH', 'The authenticated org changed. No further deletion was sent.');
  }
}

export const retentionInterimNotice = interimNotice;
