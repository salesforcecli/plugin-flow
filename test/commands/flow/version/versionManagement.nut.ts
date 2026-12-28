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

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { expect } from 'chai';
import { Cache, execCmd, type JsonOutput } from '@salesforce/cli-plugins-testkit';
import { Org } from '@salesforce/core';
import { ConnectFlowVersionListClient, type ConnectFlowVersionListReport } from '@salesforce/flow-node';
import type { FlowVersionListCommandResult } from '../../../../src/reporters/flowVersionListReport.js';
import type {
  FlowVersionAsyncPruneCommandResult,
  FlowVersionCommandResult,
} from '../../../../src/reporters/flowVersionPublicReport.js';
import { flowVersionNutSettings, type FlowVersionNutSettings } from '../../../helpers/flowVersionNutSettings.js';

const pluginRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const ajv = new Ajv({ allErrors: true });
const listSchema = ajv.compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-list.json', import.meta.url), 'utf8')) as object
);
const mutationSchema = ajv.compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-delete.json', import.meta.url), 'utf8')) as object
);
const prerequisite = 'requires FLOW_VERSION_NUT_TARGET_ORG, FLOW_VERSION_NUT_FLOW and FLOW_VERSION_NUT_VERSIONS';
const pruneSchema = ajv.compile(
  JSON.parse(readFileSync(new URL('../../../../schemas/flow-version-prune.json', import.meta.url), 'utf8')) as object
);

/** Real CLI child processes against an explicitly configured test org; no approval or mutation flags. */
describe(`Flow version read-only live-org NUTs (${prerequisite})`, function () {
  this.timeout(600_000);
  let settings: FlowVersionNutSettings;
  let directory: string | undefined;
  let priorPluginDir: string | undefined;
  let configured = false;
  let beforeIds: string[];
  let observer: ConnectFlowVersionListClient;

  const execute = <T>(arguments_: string[]): JsonOutput<T> => {
    // Every dynamic argument comes from the bounded fixture parser or an integer derived from it.
    const execution = execCmd<T>(arguments_.join(' '), {
      cwd: directory!,
      cli: 'inherit',
      timeout: 120_000,
      env: { ...process.env, SF_DISABLE_LOG_FILE: 'true', SF_AUTOUPDATE_DISABLE: 'true' },
    });
    expect(execution.jsonError === undefined, 'CLI stdout must be a single valid JSON envelope').to.equal(true);
    if (!execution.jsonOutput)
      throw new Error('CLI did not return a JSON envelope. Check the executable and test-org prerequisites.');
    expect(execution.shellOutput.code, 'JSON status must match the child exit code').to.equal(
      execution.jsonOutput.status
    );
    return execution.jsonOutput;
  };
  const scope = (): string[] => [
    '--target-org',
    settings.targetOrg,
    '--api-version',
    settings.apiVersion,
    '--flow',
    settings.flowApiName,
  ];
  const selection = (): string[] => settings.versions.flatMap((version) => ['--versions', String(version)]);
  const list = (): FlowVersionListCommandResult => {
    const envelope = execute<FlowVersionListCommandResult>(['flow', 'version', 'list', ...scope(), '--json']);
    expect(listSchema(envelope.result), 'C1 output must match its generated command schema').to.equal(true);
    expect(envelope.status).to.equal(0);
    expect(envelope.result.flows).to.have.length(1);
    expect(envelope.result.flows[0].flow).to.equal(settings.flowApiName);
    expect(envelope.result.flows[0].versions!.length).to.be.greaterThan(0);
    for (const version of envelope.result.flows[0].versions!) {
      for (const key of [
        'versionName',
        'createdByName',
        'ageDays',
        'runInMode',
        'apiVersion',
        'capacityCategory',
        'areMetricsLoggedToDataCloud',
        'pausedInterviewCount',
        'failedInterviewCount',
        'autosavedInterviewCount',
        'savedInterviewCount',
        'reasonCode',
        'message',
      ])
        expect(version).to.have.property(key);
      for (const key of ['flowVersionName', 'createdBy', 'referenceCount']) expect(version).not.to.have.property(key);
    }
    return envelope.result;
  };
  // Exact identities remain SDK facts; the approved customer projection does not expose IDs.
  const identities = (report: ConnectFlowVersionListReport): string[] =>
    report.flows
      .flatMap((flow) =>
        flow.versions.map((version) => `${flow.definitionId}:${version.versionId}:${version.versionNumber}`)
      )
      .sort();
  const preview = (arguments_: string[], retention = false): FlowVersionCommandResult => {
    const envelope = execute<FlowVersionCommandResult>(arguments_);
    expect(envelope.status).to.equal(0);
    expect(
      (retention ? pruneSchema : mutationSchema)(envelope.result),
      'preview must match its public schema'
    ).to.equal(true);
    const result = envelope.result;
    expect(result).to.include({ flow: settings.flowApiName, dryRun: true });
    expect(result).not.to.have.property('plan');
    expect(result).not.to.have.property('deletion');
    expect(result.summary.succeeded).to.equal(0);
    expect(result.results.every((row) => !Object.hasOwn(row, 'outcome'))).to.equal(true);
    return result;
  };
  const assertSelection = (report: FlowVersionCommandResult): void => {
    expect(report.results.map((row) => row.versionNumber).sort((a, b) => a - b)).to.deep.equal(
      [...settings.versions].sort((a, b) => a - b)
    );
    for (const row of report.results)
      for (const reason of row.blockingReasons ?? []) expect(reason.code).to.be.a('string').and.not.equal('');
  };

  before(async function () {
    const selected = flowVersionNutSettings(process.env);
    if (!selected) {
      this.skip();
      return;
    }
    settings = selected;
    if (process.env.TESTKIT_EXECUTABLE_PATH && !isAbsolute(process.env.TESTKIT_EXECUTABLE_PATH))
      throw new Error('Use an absolute TESTKIT_EXECUTABLE_PATH when overriding the isolated local CLI runner.');
    directory = mkdtempSync(join(tmpdir(), 'flow-version-read-only-nut-'));
    priorPluginDir = Cache.getInstance().get('pluginDir');
    Cache.getInstance().set('pluginDir', pluginRoot);
    configured = true;
    const org = await Org.create({ aliasOrUsername: settings.targetOrg });
    observer = new ConnectFlowVersionListClient(org.getConnection(settings.apiVersion));
    const initial = await observer.list({ flowName: settings.flowApiName });
    expect(initial.catalogComplete).to.equal(true);
    beforeIds = identities(initial);
    for (const version of settings.versions)
      expect(
        initial.flows[0].versions.some((row) => row.versionNumber === version),
        'each requested NUT version must exist'
      ).to.equal(true);
  });

  afterEach(async () => {
    if (configured && beforeIds)
      expect(
        identities(await observer.list({ flowName: settings.flowApiName })),
        'read-only CLI commands must preserve every fixture version and definition ID'
      ).to.deep.equal(beforeIds);
  });

  after(() => {
    if (configured) {
      if (priorPluginDir === undefined) Cache.getInstance().delete('pluginDir');
      else Cache.getInstance().set('pluginDir', priorPluginDir);
    }
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('lists the dedicated Flow through the real compiled CLI', () => {
    const report = list();
    expect(report.flows[0].versions!.map((row) => row.versionNumber).sort((a, b) => a - b)).to.deep.equal(
      beforeIds.map((identity) => Number(identity.split(':')[2])).sort((a, b) => a - b)
    );
  });

  it('includes the dedicated Flow in the org-wide list without inventing eligibility', () => {
    const envelope = execute<FlowVersionListCommandResult>([
      'flow',
      'version',
      'list',
      '--target-org',
      settings.targetOrg,
      '--api-version',
      settings.apiVersion,
      '--json',
    ]);
    expect(listSchema(envelope.result)).to.equal(true);
    expect(envelope.result.flows.some((flow) => flow.flow === settings.flowApiName)).to.equal(true);
    for (const flow of envelope.result.flows) {
      expect(flow).not.to.have.property('versions');
      expect(flow.deletableCount === null || Number.isSafeInteger(flow.deletableCount)).to.equal(true);
    }
  });

  it('assesses repeated selected versions with explicit dry-run and preserves their exact IDs', () => {
    assertSelection(preview(['flow', 'version', 'delete', ...scope(), ...selection(), '--dry-run', '--json']));
  });

  it('implicitly previews normal JSON deletion when approval is absent', () => {
    assertSelection(preview(['flow', 'version', 'delete', ...scope(), ...selection(), '--json']));
  });

  it('implicitly previews normal nonterminal deletion without JSON or approval', () => {
    const execution = execCmd(['flow', 'version', 'delete', ...scope(), ...selection()].join(' '), {
      cwd: directory!,
      cli: 'inherit',
      ensureExitCode: 0,
      timeout: 120_000,
      env: { ...process.env, SF_DISABLE_LOG_FILE: 'true', SF_AUTOUPDATE_DISABLE: 'true' },
    });
    expect(execution.shellOutput.stdout).to.include('Nothing was deleted.');
    expect(execution.shellOutput.stdout).not.to.include('Process deletion for these');
  });

  it('defaults prune to preview using real catalog versions and an explicit retention policy', () => {
    const report = preview(
      ['flow', 'version', 'prune', ...scope(), '--keep-latest', '1', '--older-than', '0d', '--json'],
      true
    );
    expect(report.rule).to.deep.equal({ keepLatest: 1, olderThan: '0d' });
    expect(report.results.map((row) => row.versionNumber).sort((a, b) => a - b)).to.deep.equal(
      beforeIds.map((identity) => Number(identity.split(':')[2])).sort((a, b) => a - b)
    );
    const latest = Math.max(...report.results.map((row) => row.versionNumber));
    expect(report.results.find((row) => row.versionNumber === latest)?.action).to.equal('keep');
  });

  it('previews prune --execute in JSON without explicit approval', () => {
    preview(
      ['flow', 'version', 'prune', ...scope(), '--keep-latest', '1', '--older-than', '0d', '--execute', '--json'],
      true
    );
  });

  for (const previewFlags of [['--dry-run'], []]) {
    it(`lists async prune without submitting a job ${
      previewFlags.length ? 'with explicit dry-run' : 'with unapproved JSON'
    }`, () => {
      const envelope = execute<FlowVersionAsyncPruneCommandResult>([
        'flow',
        'version',
        'prune',
        ...scope(),
        '--async',
        ...previewFlags,
        '--json',
      ]);
      const report = envelope.result;
      expect(envelope.status).to.equal(0);
      expect(pruneSchema(report), JSON.stringify(pruneSchema.errors)).to.equal(true);
      expect(report).to.include({
        mode: 'ASYNC_PRUNE',
        outcome: 'previewed',
        dryRun: true,
        confirmed: false,
        submission: 'not_submitted',
        jobId: null,
        status: null,
      });
      expect(report.rule).to.deep.equal({ keepLatest: 5, olderThan: '90d' });
      expect(report.serverPolicy).to.deep.equal({ keepLatest: null, olderThanDays: 90, ageBasis: 'CREATED_DATE' });
      expect(report.versions).to.equal(null);
      expect(report).not.to.have.property('preview');
      expect(report.summary.succeeded).to.equal(0);
      expect(report.results.every((row) => row.outcome === undefined)).to.equal(true);
      expect(report.results.map((row) => row.versionNumber).sort((a, b) => a - b)).to.deep.equal(
        beforeIds.map((identity) => Number(identity.split(':')[2])).sort((a, b) => a - b)
      );
    });
  }

  it('rejects force JSON as usage 2, including a dry-run request', () => {
    const response = execute<never>([
      'flow',
      'version',
      'delete',
      ...scope(),
      '--versions',
      String(settings.versions[0]),
      '--force',
      '--dry-run',
      '--json',
    ]);
    expect(response.status).to.equal(2);
    expect(response.message).to.match(/json/i);
  });

  it('rejects force nonterminal use as usage 2 without executing a force preview', () => {
    const execution = execCmd(
      [
        'flow',
        'version',
        'delete',
        ...scope(),
        '--versions',
        String(settings.versions[0]),
        '--force',
        '--dry-run',
      ].join(' '),
      {
        cwd: directory!,
        cli: 'inherit',
        ensureExitCode: 2,
        timeout: 120_000,
        env: { ...process.env, SF_DISABLE_LOG_FILE: 'true', SF_AUTOUPDATE_DISABLE: 'true' },
      }
    );
    expect(execution.shellOutput.stderr).to.match(/interactive/i);
    expect(execution.shellOutput.stdout).not.to.include('Flow version force deletion');
  });
});
