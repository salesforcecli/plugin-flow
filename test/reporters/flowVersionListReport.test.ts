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

import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { expect } from 'chai';
import type { ConnectFlowVersionListReport, ConnectFlowVersionListVersion } from '@salesforce/flow-node';
import { projectVersionList, formatVersionListResult } from '../../src/reporters/flowVersionListReport.js';

const version = (number: number): ConnectFlowVersionListVersion => ({
  versionId: `30100000000000${number}AAA`,
  versionNumber: number,
  versionName: `Version ${number}`,
  status: 'Draft',
  createdDate: '2025-01-01T00:00:00.000Z',
  ageDays: 400,
  createdById: '005000000000001AAA',
  createdByName: 'Flow Author',
  lastModifiedDate: '2026-10-01T00:00:00.000Z',
  referenceCount: null,
  pausedInterviewCount: 0,
  failedInterviewCount: 0,
  autosavedInterviewCount: 0,
  savedInterviewCount: 0,
  runInMode: 'DefaultMode',
  apiVersion: '69.0',
  capacityCategory: 'HighScale',
  areMetricsLoggedToDataCloud: false,
  deletable: true,
  outcome: 'PASS',
  reasonCode: null,
  message: null,
});
const fixture = (): ConnectFlowVersionListReport => ({
  contractVersion: '1',
  orgId: '00D000000000001EAA',
  generatedAt: '2026-11-12T12:00:00.000Z',
  scope: { all: false, flowName: 'Invoice', namespace: null, allNamespaces: false },
  filters: { status: null, olderThan: null, minPercent: null, deletable: false },
  versionLimit: 50,
  returnedVersionCount: 3,
  candidateVersionCount: 3,
  listTruncated: false,
  catalogComplete: true,
  nextOffset: null,
  flows: [
    {
      definitionId: '300000000000001AAA',
      apiName: 'Invoice',
      label: 'Invoice',
      versionCount: 3,
      limitPercent: 6,
      versions: [version(1), version(3), version(2)],
    },
  ],
});

const detailBlocks = (output: string): string[] => stripVTControlCharacters(output).trimEnd().split('\n\n').slice(1);
const blockFacts = (block: string): Record<string, string> =>
  Object.fromEntries(
    stripVTControlCharacters(block)
      .split('\n')
      .flatMap((line) => line.trimStart().split(' | '))
      .map((text) => {
        const heading = /^─+ Version (\d+) ─+$/u.exec(text);
        if (heading) return ['Version', heading[1]];
        const fact = text.replace(/^[✔!✖] /u, '');
        const separator = fact.indexOf(':');
        expect(separator, fact).to.be.greaterThan(-1);
        return [fact.slice(0, separator), fact.slice(separator + 1).trimStart()];
      })
  );
const styledReport = (): ReturnType<typeof projectVersionList> => {
  const raw = fixture();
  Object.assign(raw.flows[0].versions[0], {
    outcome: 'ERROR',
    deletable: false,
    reasonCode: 'OPERATIONAL',
    pausedInterviewCount: null,
    failedInterviewCount: null,
    autosavedInterviewCount: null,
    savedInterviewCount: null,
  });
  Object.assign(raw.flows[0].versions[2], {
    outcome: 'BLOCKED',
    deletable: false,
    reasonCode: 'HAS_INTERVIEWS',
    savedInterviewCount: 7,
  });
  return projectVersionList(raw, { flowName: 'Invoice' });
};
const renderInChild = (report: ReturnType<typeof projectVersionList>, noColor: boolean): string => {
  const env: NodeJS.ProcessEnv = { ...process.env, SF_DISABLE_LOG_FILE: 'true', FORCE_COLOR: '1' };
  if (noColor) env.NO_COLOR = '1';
  else delete env.NO_COLOR;
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { formatVersionListResult } from ${JSON.stringify(
        new URL('../../lib/reporters/flowVersionListReport.js', import.meta.url).href
      )};
process.stdout.write(formatVersionListResult(${JSON.stringify(report)}, 'prod', 'Invoice'));`,
    ],
    { encoding: 'utf8', env, timeout: 10_000 }
  );
  expect(result.error).to.equal(undefined);
  expect(result.status, result.stderr).to.equal(0);
  return result.stdout;
};

describe('approved C1 customer projection', () => {
  const tableEnvironmentKeys = [
    'OCLIF_TABLE_COLUMN_OVERRIDE',
    'SF_NO_TABLE_STYLE',
    'SF_TABLE_BORDER_STYLE',
    'SF_TABLE_OVERFLOW',
  ];
  let tableEnvironment: Record<string, string | undefined>;
  beforeEach(() => {
    tableEnvironment = Object.fromEntries(tableEnvironmentKeys.map((key) => [key, process.env[key]]));
    process.env.OCLIF_TABLE_COLUMN_OVERRIDE = '120';
    process.env.SF_NO_TABLE_STYLE = 'false';
    process.env.SF_TABLE_BORDER_STYLE = 'vertical-with-outline';
    delete process.env.SF_TABLE_OVERFLOW;
  });
  afterEach(() => {
    for (const key of tableEnvironmentKeys) {
      if (tableEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = tableEnvironment[key];
    }
  });

  it('returns a sorted org summary without internal fields or version arrays', () => {
    const raw = fixture();
    raw.flows.push({
      ...raw.flows[0],
      apiName: 'More_Versions',
      definitionId: '300000000000002AAA',
      versionCount: 4,
      versions: [version(1), version(2), version(3), version(4)],
    });
    const output = projectVersionList(raw);
    expect(output).to.deep.equal({
      flows: [
        { flow: 'More_Versions', versionCount: 4, versionLimit: 50, deletableCount: 4 },
        { flow: 'Invoice', versionCount: 3, versionLimit: 50, deletableCount: 3 },
      ],
    });
  });
  it('counts a complete utilization-filtered Flow independently of the org catalog', () => {
    const raw = fixture();
    raw.catalogComplete = false;
    raw.filters.minPercent = 80;
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'ACTIVE_VERSION',
      message: 'Active.',
    });
    raw.flows.push({
      ...structuredClone(raw.flows[0]),
      apiName: 'Partial_Flow',
      definitionId: '300000000000002AAA',
      versionCount: 4,
    });

    const summary = projectVersionList(raw);
    expect(summary.flows.find((flow) => flow.flow === 'Invoice')!.deletableCount).to.equal(2);
    expect(summary.flows.find((flow) => flow.flow === 'Partial_Flow')!.deletableCount).to.equal(null);
    const detail = projectVersionList(raw, { flowName: 'Invoice' });
    expect(detail.flows.find((flow) => flow.flow === 'Invoice')!.deletableCount).to.equal(2);
    expect(raw.catalogComplete).to.equal(false);
  });
  it('preserves a zero deletable count in a complete filtered Flow', () => {
    const raw = fixture();
    raw.catalogComplete = false;
    raw.filters.minPercent = 80;
    for (const row of raw.flows[0].versions)
      Object.assign(row, {
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'PACKAGED_VERSION',
        message: 'Packaged.',
      });
    expect(projectVersionList(raw).flows[0].deletableCount).to.equal(0);
  });
  for (const versionCount of [null, 4]) {
    it(`leaves a filtered Flow count unavailable when versionCount is ${String(versionCount)}`, () => {
      const raw = fixture();
      raw.catalogComplete = false;
      raw.filters.minPercent = 80;
      raw.flows[0].versionCount = versionCount;
      expect(projectVersionList(raw).flows[0].deletableCount).to.equal(null);
    });
  }
  it('does not certify a filtered Flow count when one version eligibility failed', () => {
    const raw = fixture();
    raw.catalogComplete = false;
    raw.filters.minPercent = 80;
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'ERROR',
      deletable: false,
      reasonCode: 'OPERATIONAL',
      message: null,
      pausedInterviewCount: null,
      failedInterviewCount: null,
      autosavedInterviewCount: null,
      savedInterviewCount: null,
    });
    expect(projectVersionList(raw).flows[0].deletableCount).to.equal(null);
  });
  it('sorts detailed versions newest first without mutating SDK facts', () => {
    const raw = fixture();
    const original = structuredClone(raw);
    const output = projectVersionList(raw, { flowName: 'Invoice' });
    expect(output.flows[0].versions!.map((row) => row.versionNumber)).to.deep.equal([3, 2, 1]);
    expect(raw).to.deep.equal(original);
    expect(output.flows[0].versions![0]).to.have.all.keys(
      'versionNumber',
      'status',
      'versionName',
      'createdDate',
      'lastModifiedDate',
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
      'outcome',
      'reasonCode',
      'message',
      'deletable',
      'blockingReasons'
    );
  });
  it('uses Last Modified Date and keeps the exact age cutoff excluded', () => {
    const raw = fixture();
    raw.flows[0].versions[0].lastModifiedDate = '2026-08-13T23:59:59.999Z';
    raw.flows[0].versions[1].lastModifiedDate = '2026-08-14T00:00:00.000Z';
    raw.flows[0].versions[2].lastModifiedDate = '2026-11-01T00:00:00.000Z';
    const output = projectVersionList(raw, {
      flowName: 'Invoice',
      olderThanDays: 90,
      now: Date.parse('2026-11-12T00:00:00.000Z'),
    });
    expect(output.flows[0].versions!.map((row) => row.versionNumber)).to.deep.equal([1]);
    expect(output.flows[0].versionCount).to.equal(3);
    expect(output.flows[0].deletableCount).to.equal(3);
  });
  it('does not classify missing Last Modified Date as old', () => {
    const raw = fixture();
    raw.flows[0].versions[0].lastModifiedDate = null;
    const output = projectVersionList(raw, {
      flowName: 'Invoice',
      olderThanDays: 0,
      now: Date.parse('2026-11-12T00:00:00.000Z'),
    });
    expect(output.flows[0].versions!.map((row) => row.versionNumber)).to.deep.equal([3, 2]);
  });
  it('returns only actual PASS rows for --deletable and preserves unfiltered totals', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'ACTIVE_VERSION',
      message: 'Active.',
    });
    const output = projectVersionList(raw, { flowName: 'Invoice', deletable: true });
    expect(output.flows[0].versions!.map((row) => row.versionNumber)).to.deep.equal([3, 2]);
    expect(output.flows[0].deletableCount).to.equal(2);
    expect(output.flows[0].versionCount).to.equal(3);
  });
  it('preserves the authoritative saved total instead of summing the categories', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'HAS_INTERVIEWS',
      message: 'Saved interviews.',
      pausedInterviewCount: 2,
      failedInterviewCount: 3,
      autosavedInterviewCount: 4,
      savedInterviewCount: 17,
    });
    const output = projectVersionList(raw, { flowName: 'Invoice' });
    expect(output.flows[0].versions!.at(-1)!.blockingReasons).to.deep.equal([
      { code: 'INTERVIEWS', message: 'Saved interviews.', count: 17 },
    ]);
  });
  it('counts a recovered catalog after an earlier truncated page without counting blocked rows', () => {
    const raw = fixture();
    raw.listTruncated = true;
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'ACTIVE_VERSION',
      message: 'Active.',
    });
    expect(projectVersionList(raw).flows[0].deletableCount).to.equal(2);
  });
  it('leaves totals unavailable for unrecovered truncation or assessment errors', () => {
    const raw = fixture();
    raw.listTruncated = true;
    raw.catalogComplete = false;
    expect(projectVersionList(raw).flows[0].deletableCount).to.equal(null);
    raw.listTruncated = false;
    raw.catalogComplete = false;
    raw.flows[0].versionCount = 4;
    expect(projectVersionList(raw).flows[0].deletableCount).to.equal(null);
    raw.catalogComplete = true;
    raw.flows[0].versionCount = raw.flows[0].versions.length;
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'ERROR',
      deletable: false,
      reasonCode: 'OPERATIONAL',
      message: null,
    });
    const output = projectVersionList(raw, { flowName: 'Invoice' });
    expect(output.flows[0].deletableCount).to.equal(null);
    expect(output.flows[0].versions!.at(-1)).to.include({
      deletable: false,
      outcome: 'ERROR',
      reasonCode: 'OPERATIONAL',
      message: null,
      error: 'OPERATIONAL',
    });
    expect(output.flows[0].versions!.at(-1)!.blockingReasons).to.deep.equal([]);
  });
  it('preserves actual statuses and future legitimate backend reason codes', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      status: 'UnderReview',
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'STATUS_NOT_DELETABLE',
      message: 'Under review.',
    });
    const output = projectVersionList(raw, { flowName: 'Invoice' });
    expect(output.flows[0].versions!.at(-1)).to.include({ status: 'UnderReview', deletable: false });
    expect(output.flows[0].versions!.at(-1)!.blockingReasons[0].code).to.equal('STATUS_NOT_DELETABLE');
  });
  it('keeps the native org summary table and uses labeled blocks for one-Flow details', () => {
    const raw = fixture();
    const summary = formatVersionListResult(projectVersionList(raw), 'prod');
    expect(summary).to.include('Flows in prod by version count');
    expect(summary).not.to.include('Flow Version Name');
    expect(summary).to.include('│');
    expect(summary).to.include('Deletable');
    const detail = formatVersionListResult(projectVersionList(raw, { flowName: 'Invoice' }), 'prod', 'Invoice');
    expect(detailBlocks(detail)).to.have.length(3);
    expect(detail).not.to.match(/[│┌┐└┘├┤┬┴┼]/u);
    expect(stripVTControlCharacters(detail)).to.include('Invoice in prod has 3 of 50 versions.');
    expect(detail).not.to.include('Referenced By');
  });
  it('includes raw API metadata, zero and false values in JSON without old aliases', () => {
    const raw = fixture();
    raw.flows[0].versions[0].ageDays = 0;
    const output = projectVersionList(raw, { flowName: 'Invoice' }).flows[0].versions!.at(-1)!;
    expect(output).to.include({
      versionName: 'Version 1',
      createdByName: 'Flow Author',
      ageDays: 0,
      runInMode: 'DefaultMode',
      apiVersion: '69.0',
      capacityCategory: 'HighScale',
      areMetricsLoggedToDataCloud: false,
      pausedInterviewCount: 0,
      failedInterviewCount: 0,
      autosavedInterviewCount: 0,
      savedInterviewCount: 0,
      reasonCode: null,
      message: null,
    });
    for (const key of ['referenceCount', 'flowVersionName', 'createdBy']) expect(output).not.to.have.property(key);
  });
  it('preserves null and omitted optional fields without inventing zero values', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      status: null,
      createdDate: null,
      lastModifiedDate: null,
      createdByName: null,
      ageDays: null,
      versionName: null,
      runInMode: null,
      apiVersion: null,
      capacityCategory: null,
      areMetricsLoggedToDataCloud: null,
      pausedInterviewCount: null,
      failedInterviewCount: null,
      autosavedInterviewCount: null,
      savedInterviewCount: null,
      outcome: 'ERROR',
      deletable: false,
      reasonCode: 'OPERATIONAL',
      message: null,
    });
    const row = projectVersionList(raw, { flowName: 'Invoice' }).flows[0].versions!.at(-1)!;
    expect(row).to.include({
      status: null,
      createdDate: null,
      lastModifiedDate: null,
      createdByName: null,
      versionName: null,
      ageDays: null,
      runInMode: null,
      apiVersion: null,
      capacityCategory: null,
      areMetricsLoggedToDataCloud: null,
      pausedInterviewCount: null,
      failedInterviewCount: null,
      autosavedInterviewCount: null,
      savedInterviewCount: null,
      reasonCode: 'OPERATIONAL',
      message: null,
      outcome: 'ERROR',
      deletable: false,
    });
    delete raw.flows[0].versions[0].autosavedInterviewCount;
    delete raw.flows[0].versions[0].savedInterviewCount;
    delete raw.flows[0].versions[0].runInMode;
    expect(projectVersionList(raw, { flowName: 'Invoice' }).flows[0].versions!.at(-1)).to.include({
      autosavedInterviewCount: null,
      savedInterviewCount: null,
      runInMode: null,
    });
  });
  it('prints INTERVIEWS (0) for a real blocker outside the saved categories', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'HAS_INTERVIEWS',
      message: 'A running interview blocks deletion.',
      savedInterviewCount: 0,
    });
    const report = projectVersionList(raw, { flowName: 'Invoice' });
    expect(report.flows[0].versions!.at(-1)).to.include({ reasonCode: 'HAS_INTERVIEWS', savedInterviewCount: 0 });
    const text = stripVTControlCharacters(formatVersionListResult(report, 'prod', 'Invoice'));
    expect(text).to.include('INTERVIEWS (0)');
    expect(text).not.to.include('count unavailable');
  });
  it('leaves non-interview API reason codes unchanged in JSON and the Reason field', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      outcome: 'BLOCKED',
      deletable: false,
      reasonCode: 'LATEST_PACKAGED_VERSION',
      message: 'Keep the raw server explanation.',
    });
    const report = projectVersionList(raw, { flowName: 'Invoice' });
    expect(report.flows[0].versions!.at(-1)).to.include({
      reasonCode: 'LATEST_PACKAGED_VERSION',
      message: 'Keep the raw server explanation.',
    });
    expect(stripVTControlCharacters(formatVersionListResult(report, 'prod', 'Invoice'))).to.include(
      'LATEST_PACKAGED_VERSION'
    );
  });
  it('leaves ERROR count fields blank while keeping known zero counts visible', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      versionName: 'Error_Row',
      outcome: 'ERROR',
      deletable: false,
      reasonCode: 'OPERATIONAL',
      message: null,
      pausedInterviewCount: null,
      failedInterviewCount: null,
      autosavedInterviewCount: null,
      savedInterviewCount: null,
    });
    const output = stripVTControlCharacters(
      formatVersionListResult(projectVersionList(raw, { flowName: 'Invoice' }), 'prod', 'Invoice')
    );
    const blocks = detailBlocks(output).map(blockFacts);
    expect(blocks.find((block) => block.Version === '1')).to.include({
      'Flow Version Name': 'Error_Row',
      Deletable: 'Error',
      Reason: 'OPERATIONAL',
      'Saved Interviews': '',
      Paused: '',
      Failed: '',
      Autosaved: '',
    });
    expect(blocks.find((block) => block.Version === '3')).to.include({
      'Saved Interviews': '0',
      Paused: '0',
      Failed: '0',
      Autosaved: '0',
    });
  });

  for (const width of [80, 120, 200]) {
    it(`keeps all 17 fields together in 49 descending version blocks at a ${width}-column terminal setting`, () => {
      const raw = fixture();
      raw.flows[0].versionCount = 49;
      raw.flows[0].versions = Array.from({ length: 49 }, (_, index) => ({
        ...version(index + 1),
        ageDays: index + 1,
        createdByName: `Author ${index + 1}`,
        pausedInterviewCount: index + 1,
        failedInterviewCount: index + 11,
        autosavedInterviewCount: index + 21,
        savedInterviewCount: index + 41,
        areMetricsLoggedToDataCloud: index % 2 === 0,
      }));
      raw.returnedVersionCount = 49;
      raw.candidateVersionCount = 49;
      process.env.OCLIF_TABLE_COLUMN_OVERRIDE = String(width);
      const output = stripVTControlCharacters(
        formatVersionListResult(projectVersionList(raw, { flowName: 'Invoice' }), 'prod', 'Invoice')
      );
      expect(output).to.include('Invoice in prod has 49 of 50 versions.');
      expect(output).not.to.match(/[│┌┐└┘├┤┬┴┼]/u);
      const blocks = detailBlocks(output);
      const facts = blocks.map(blockFacts);
      expect(facts.map((block) => block.Version)).to.deep.equal(
        Array.from({ length: 49 }, (_, index) => String(49 - index))
      );
      facts.forEach((block, index) => {
        const number = 49 - index;
        expect(block, `Version ${number}`).to.deep.equal({
          Version: String(number),
          Status: 'Draft',
          Deletable: 'Yes',
          'Flow Version Name': `Version ${number}`,
          Created: '2025-01-01',
          'Last Modified': '2026-10-01',
          Age: `${number}d`,
          'Created By': `Author ${number}`,
          'Run in Mode': 'DefaultMode',
          'API Version': '69.0',
          'Capacity Category': 'HighScale',
          'Log Metrics to Data Cloud': number % 2 === 1 ? 'Yes' : 'No',
          'Saved Interviews': String(number + 40),
          Paused: String(number),
          Failed: String(number + 10),
          Autosaved: String(number + 20),
          Reason: '',
        });
      });
      for (const block of blocks) expect(block.split('\n')).to.have.length(11);
      expect(output).not.to.include('…');
    });

    it(`retains full literal metadata and reasons at a ${width}-column terminal setting despite table truncation settings`, () => {
      const raw = fixture();
      const value = raw.flows[0].versions[0];
      Object.assign(value, {
        versionName: 'Long_Version_Name_'.repeat(8),
        createdByName: 'Flow Author With A Long Name '.repeat(6).trim(),
        runInMode: 'SystemModeWithSharing_'.repeat(5),
        capacityCategory: 'Large_Capacity_'.repeat(6),
        outcome: 'BLOCKED',
        deletable: false,
        reasonCode: 'FUTURE_POLICY_'.repeat(8),
        message: 'The reason code is authoritative.',
      });
      raw.flows[0].versions = [value];
      process.env.OCLIF_TABLE_COLUMN_OVERRIDE = String(width);
      process.env.SF_TABLE_OVERFLOW = 'truncate';
      const output = stripVTControlCharacters(
        formatVersionListResult(projectVersionList(raw, { flowName: 'Invoice' }), 'prod', 'Invoice')
      );
      const blocks = detailBlocks(output);
      expect(blocks).to.have.length(1);
      expect(blockFacts(blocks[0])).to.include({
        Version: '1',
        Deletable: 'No',
        'Flow Version Name': value.versionName,
        'Created By': value.createdByName,
        'Run in Mode': value.runInMode,
        'Capacity Category': value.capacityCategory,
        Reason: value.reasonCode,
      });
      for (const literal of [
        value.versionName,
        value.createdByName,
        value.runInMode,
        value.capacityCategory,
        value.reasonCode,
      ])
        expect(output).to.include(literal);
      expect(output).not.to.match(/…|\.{3}/u);
      expect(output).not.to.match(/[│┌┐└┘├┤┬┴┼]/u);
    });
  }

  it('keeps version blocks identical regardless of table styling settings', () => {
    const report = projectVersionList(fixture(), { flowName: 'Invoice' });
    const expected = formatVersionListResult(report, 'prod', 'Invoice');
    process.env.SF_NO_TABLE_STYLE = 'true';
    process.env.SF_TABLE_BORDER_STYLE = 'all';
    process.env.SF_TABLE_OVERFLOW = 'truncate';
    const output = formatVersionListResult(report, 'prod', 'Invoice');
    expect(output).to.equal(expected);
    expect(output).not.to.match(/[│┌┐└┘├┤┬┴┼]/u);
  });
  it('styles ruled headings, important values, eligibility, and blockers with semantic colors', () => {
    const output = renderInChild(styledReport(), false);
    expect(output).to.include('\u001B[2m────────────── \u001B[22m');
    expect(output).to.include('\u001B[1mVersion 3\u001B[22m');
    expect(output).to.include('\u001B[1mInvoice in prod has 3 of 50 versions.\u001B[22m');
    expect(output).to.include('\u001B[1mDraft\u001B[22m');
    expect(output).to.include('\u001B[36m\u001B[1mVersion 3\u001B[22m\u001B[39m');
    expect(output).to.include('\u001B[32m✔ Deletable: Yes\u001B[39m');
    expect(output).to.include('\u001B[33m! Deletable: No\u001B[39m');
    expect(output).to.include('\u001B[31m✖ Deletable: Error\u001B[39m');
    expect(output).to.include('\u001B[33mINTERVIEWS (7)\u001B[39m');
    expect(output).to.include('Saved Interviews: \u001B[1m\u001B[33m7\u001B[39m\u001B[22m');
    expect(output).to.include('\u001B[31mOPERATIONAL\u001B[39m');
    const lines = detailBlocks(output)[1].split('\n');
    expect(lines.slice(0, 6)).to.deep.equal([
      '────────────── Version 2 ──────────────',
      '  Status: Draft',
      '  ! Deletable: No',
      '  Reason: INTERVIEWS (7)',
      '  Saved Interviews: 7 | Paused: 0 | Failed: 0 | Autosaved: 0',
      '  Flow Version Name: Version 2',
    ]);
  });
  it('honors NO_COLOR without losing headings, eligibility markers, or version facts', () => {
    const report = styledReport();
    const output = renderInChild(report, true);
    expect(output).to.equal(stripVTControlCharacters(output));
    expect(output).to.equal(stripVTControlCharacters(formatVersionListResult(report, 'prod', 'Invoice')));
    expect(output).to.include('✔ Deletable: Yes');
    expect(output).to.include('! Deletable: No');
    expect(output).to.include('✖ Deletable: Error');
    expect(detailBlocks(output).map(blockFacts)).to.have.length(3);
  });
  it('keeps missing metadata blank while retaining every explicit label', () => {
    const raw = fixture();
    Object.assign(raw.flows[0].versions[0], {
      status: null,
      versionName: null,
      createdDate: null,
      lastModifiedDate: null,
      ageDays: null,
      createdByName: null,
      runInMode: null,
      apiVersion: null,
      capacityCategory: null,
      areMetricsLoggedToDataCloud: null,
      pausedInterviewCount: null,
      failedInterviewCount: null,
      autosavedInterviewCount: null,
      savedInterviewCount: null,
    });
    const output = formatVersionListResult(projectVersionList(raw, { flowName: 'Invoice' }), 'prod', 'Invoice');
    expect(blockFacts(detailBlocks(output).at(-1)!)).to.deep.equal({
      Version: '1',
      Status: '',
      Deletable: 'Yes',
      'Flow Version Name': '',
      Created: '',
      'Last Modified': '',
      Age: '',
      'Created By': '',
      'Run in Mode': '',
      'API Version': '',
      'Capacity Category': '',
      'Log Metrics to Data Cloud': '',
      'Saved Interviews': '',
      Paused: '',
      Failed: '',
      Autosaved: '',
      Reason: '',
    });
  });
  it('sanitizes terminal text while keeping the original JSON values', () => {
    const raw = fixture();
    raw.flows[0].apiName = 'Invoice\nFORGED';
    const result = projectVersionList(raw);
    const text = formatVersionListResult(result, 'prod\nFORGED');
    expect(text).not.to.include('\nFORGED');
    expect(result.flows[0].flow).to.equal('Invoice\nFORGED');
  });
});
