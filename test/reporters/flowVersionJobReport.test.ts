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
import {
  formatFlowVersionJobReport,
  parseFlowVersionJobResult,
  type FlowVersionJobReport,
} from '../../src/reporters/flowVersionJobReport.js';

const firstVersion = '301000000000001';
const secondVersion = '301000000000002AAA';
const thirdVersion = '301000000000003';
const fourthVersion = '301000000000004AAA';

const report = (overrides: Partial<FlowVersionJobReport> = {}): FlowVersionJobReport => ({
  jobId: '08P000000000001',
  status: 'Complete',
  targetOrg: 'job-report-unit@example.invalid',
  apiVersion: '69.0',
  ...overrides,
});

describe('Flow version job stored result parser', () => {
  it('preserves the order and exact 15/18-character IDs of named prune outcomes', () => {
    const result = parseFlowVersionJobResult(
      [
        `Account_Onboarding ${firstVersion} DELETED`,
        `Account_Onboarding ${secondVersion} BLOCKED HAS_INTERVIEWS`,
        `Other_Flow ${thirdVersion} FAILED DELETE_ERROR`,
        `Other_Flow ${fourthVersion} NOT ASSESSED OPERATIONAL`,
      ].join('\n')
    );
    expect(result).to.deep.equal({
      truncated: false,
      versions: [
        { flowApiName: 'Account_Onboarding', versionId: firstVersion, outcome: 'DELETED', reason: null },
        {
          flowApiName: 'Account_Onboarding',
          versionId: secondVersion,
          outcome: 'BLOCKED',
          reason: 'HAS_INTERVIEWS',
        },
        { flowApiName: 'Other_Flow', versionId: thirdVersion, outcome: 'FAILED', reason: 'DELETE_ERROR' },
        { flowApiName: 'Other_Flow', versionId: fourthVersion, outcome: 'NOT ASSESSED', reason: 'OPERATIONAL' },
      ],
      warnings: [],
      notes: [],
    });
  });

  it('parses normal DELETE outcomes and preserves complete free-text reasons', () => {
    const result = parseFlowVersionJobResult(
      [
        `DELETE ${firstVersion} DELETED`,
        `DELETE ${secondVersion} BLOCKED This is the active version.`,
        `DELETE ${thirdVersion} FAILED Database request failed: try again later.  `,
      ].join('\n')
    );
    expect(result.versions).to.deep.equal([
      { flowApiName: null, versionId: firstVersion, outcome: 'DELETED', reason: null },
      {
        flowApiName: null,
        versionId: secondVersion,
        outcome: 'BLOCKED',
        reason: 'This is the active version.',
      },
      {
        flowApiName: null,
        versionId: thirdVersion,
        outcome: 'FAILED',
        reason: 'Database request failed: try again later.  ',
      },
    ]);
    expect(result.warnings).to.deep.equal([]);
  });

  it('always reports BULK_DELETE as failed while preserving the complete supplied reason', () => {
    for (const prefix of ['FAILED ', 'BLOCKED ', 'DELETED ', 'ERROR ', '']) {
      const result = parseFlowVersionJobResult(`BULK_DELETE ${secondVersion} ${prefix}Flow version was not found.`);
      expect(result.versions).to.deep.equal([
        { flowApiName: null, versionId: secondVersion, outcome: 'FAILED', reason: 'Flow version was not found.' },
      ]);
      expect(result.warnings).to.deep.equal([]);
    }
    expect(
      parseFlowVersionJobResult(`BULK_DELETE ${firstVersion} ERROR_DETAIL extra context`).versions[0].reason
    ).to.equal('ERROR_DETAIL extra context');
  });

  it('does not invent a BULK_DELETE reason when none was supplied', () => {
    for (const suffix of ['', ' FAILED', ' BLOCKED', ' DELETED', ' ERROR', '   ']) {
      expect(parseFlowVersionJobResult(`BULK_DELETE ${firstVersion}${suffix}`).versions).to.deep.equal([
        { flowApiName: null, versionId: firstVersion, outcome: 'FAILED', reason: null },
      ]);
    }
  });

  it('expands a grouped DELETE failure into ordered rows with the same complete reason', () => {
    const result = parseFlowVersionJobResult(
      [
        `DELETE ${thirdVersion} DELETED`,
        `DELETE ${firstVersion},${secondVersion} FAILED Unable to delete either selected version.`,
        `DELETE ${fourthVersion} BLOCKED Active version`,
      ].join('\r\n')
    );
    expect(result.versions).to.deep.equal([
      { flowApiName: null, versionId: thirdVersion, outcome: 'DELETED', reason: null },
      {
        flowApiName: null,
        versionId: firstVersion,
        outcome: 'FAILED',
        reason: 'Unable to delete either selected version.',
      },
      {
        flowApiName: null,
        versionId: secondVersion,
        outcome: 'FAILED',
        reason: 'Unable to delete either selected version.',
      },
      { flowApiName: null, versionId: fourthVersion, outcome: 'BLOCKED', reason: 'Active version' },
    ]);
    expect(result.warnings).to.deep.equal([]);
  });

  it('preserves an absent reason as null for every outcome', () => {
    for (const outcome of ['DELETED', 'BLOCKED', 'FAILED', 'NOT ASSESSED']) {
      const result = parseFlowVersionJobResult(`My_Flow ${firstVersion} ${outcome}`);
      expect(result.versions).to.deep.equal([
        { flowApiName: 'My_Flow', versionId: firstVersion, outcome, reason: null },
      ]);
    }
  });

  it('keeps every supplied reason code without replacing it with client eligibility rules', () => {
    for (const reason of [
      'NOT_FOUND',
      'INSUFFICIENT_PERMISSION',
      'DIFFERENT_FLOW',
      'ACTIVE_VERSION',
      'STATUS_NOT_DELETABLE',
      'PACKAGED_VERSION',
      'HAS_INTERVIEWS',
      'HAS_WAIT_CONDITIONS',
      'LAST_VERSION',
      'DELETE_ERROR',
    ]) {
      expect(parseFlowVersionJobResult(`My_Flow ${firstVersion} BLOCKED ${reason}`).versions[0].reason).to.equal(
        reason
      );
    }
  });

  it('retains free-text reasons for legacy PRUNE outcomes', () => {
    const reason = 'Request could not finish because the server is busy.';
    expect(parseFlowVersionJobResult(`My_Flow ${firstVersion} NOT ASSESSED ${reason}`).versions).to.deep.equal([
      { flowApiName: 'My_Flow', versionId: firstVersion, outcome: 'NOT ASSESSED', reason },
    ]);
  });

  it('parses CRLF results and trailing blank lines without introducing empty versions', () => {
    const result = parseFlowVersionJobResult(`My_Flow ${firstVersion} DELETED\r\n\r\n`);
    expect(result.versions).to.have.length(1);
    expect(result.versions[0].versionId).to.equal(firstVersion);
    expect(result.warnings).to.deep.equal([]);
  });

  it('represents selection and rerun notices as warnings rather than version rows', () => {
    const warningLines = [
      'PRUNE selection stopped before every version was read',
      'PRUNE stopped after 500 versions; run the job again for the rest',
    ];
    const result = parseFlowVersionJobResult(
      [warningLines[0], `My_Flow ${firstVersion} DELETED`, warningLines[1]].join('\n')
    );
    expect(result.versions).to.have.length(1);
    expect(result.warnings).to.deep.equal(warningLines);
    expect(result.truncated).to.equal(false);
  });

  it('retains the explicit no-selection fact without inventing a deleted row', () => {
    const result = parseFlowVersionJobResult('PRUNE selected no versions');
    expect(result).to.deep.equal({
      truncated: false,
      versions: [],
      warnings: [],
      notes: ['PRUNE selected no versions'],
    });
  });

  it('marks a trailing truncation marker and preserves confirmed rows before an incomplete line', () => {
    const result = parseFlowVersionJobResult(
      [`My_Flow ${firstVersion} DELETED`, `My_Flow ${secondVersion} BLOC`, 'result truncated'].join('\n')
    );
    expect(result.truncated).to.equal(true);
    expect(result.versions).to.deep.equal([
      { flowApiName: 'My_Flow', versionId: firstVersion, outcome: 'DELETED', reason: null },
    ]);
    expect(result.warnings).to.have.length(2);
    expect(result.warnings[0]).to.include(`My_Flow ${secondVersion} BLOC`);
    expect(result.warnings[1]).to.equal('result truncated');
  });

  it('does not mark the result truncated when the marker is not the final fact', () => {
    const result = parseFlowVersionJobResult(`result truncated\nMy_Flow ${firstVersion} DELETED`);
    expect(result.truncated).to.equal(false);
    expect(result.versions).to.have.length(1);
  });

  it('preserves every syntactically complete row before a truncation marker, including unknown reasons', () => {
    const result = parseFlowVersionJobResult(
      `My_Flow ${firstVersion} DELETED\nDELETE ${secondVersion} BLOCKED New reason with more context\nresult truncated`
    );
    expect(result.truncated).to.equal(true);
    expect(result.versions).to.deep.equal([
      { flowApiName: 'My_Flow', versionId: firstVersion, outcome: 'DELETED', reason: null },
      {
        flowApiName: null,
        versionId: secondVersion,
        outcome: 'BLOCKED',
        reason: 'New reason with more context',
      },
    ]);
    expect(result.warnings).to.deep.equal(['result truncated']);
  });

  it('does not guess whether the final legacy reason text was shortened', () => {
    expect(
      parseFlowVersionJobResult(`My_Flow ${firstVersion} NOT ASSESSED OPERA\nresult truncated`).versions
    ).to.deep.equal([{ flowApiName: 'My_Flow', versionId: firstVersion, outcome: 'NOT ASSESSED', reason: 'OPERA' }]);
    expect(
      parseFlowVersionJobResult(`My_Flow ${firstVersion} BLOCKED HAS_INTERVIEWS\nresult truncated`).versions
    ).to.deep.equal([
      { flowApiName: 'My_Flow', versionId: firstVersion, outcome: 'BLOCKED', reason: 'HAS_INTERVIEWS' },
    ]);
  });

  it('preserves future reason codes in every valid row of a truncated result', () => {
    const line = `My_Flow ${firstVersion} NOT ASSESSED FUTURE_REASON`;
    expect(parseFlowVersionJobResult(line).versions[0].reason).to.equal('FUTURE_REASON');
    const result = parseFlowVersionJobResult(`${line}\nMy_Flow ${secondVersion} BLOCKED HAS_INTERV\nresult truncated`);
    expect(result.versions[0].reason).to.equal('FUTURE_REASON');
    expect(result.versions).to.have.length(2);
    expect(result.versions[1].reason).to.equal('HAS_INTERV');
  });

  it('preserves malformed lines without fabricating outcomes', () => {
    const lines = [
      'My_Flow 301short DELETED',
      `My_Flow ${firstVersion} UNKNOWN`,
      'DELETE FAILED',
      `DELETE ${firstVersion} NOT ASSESSED Unsupported normal outcome`,
      `DELETE ${firstVersion},${secondVersion} DELETED Unsupported grouped outcome`,
      `DELETE ${firstVersion},${secondVersion} BLOCKED Unsupported grouped outcome`,
      `DELETE ${firstVersion},301short FAILED Partial group`,
      `DELETE ${firstVersion}, FAILED Partial group`,
      `DELETE ${firstVersion},,${secondVersion} FAILED Empty member`,
      `BULK_DELETE ${firstVersion},${secondVersion} FAILED Unsupported group`,
    ];
    const result = parseFlowVersionJobResult(lines.join('\n'));
    expect(result.versions).to.deep.equal([]);
    expect(result.warnings).to.have.length(lines.length);
    for (const [index, line] of lines.entries()) expect(result.warnings[index]).to.include(line);
  });

  for (const empty of [null, '', '\n\r\n', '  \r\n\t']) {
    it(`returns no invented outcomes for an empty stored result: ${JSON.stringify(empty)}`, () => {
      expect(parseFlowVersionJobResult(empty)).to.deep.equal({
        truncated: false,
        versions: [],
        warnings: [],
        notes: [],
      });
    });
    for (const status of ['Complete', 'Error'] as const) {
      it(`explains no stored version lines for ${status} and ${JSON.stringify(empty)}`, () => {
        expect(parseFlowVersionJobResult(empty, status)).to.deep.equal({
          truncated: false,
          versions: [],
          warnings: [],
          notes: ['The job stored no per-version lines.'],
        });
      });
    }
  }
  for (const status of ['Scheduled', 'Running'] as const) {
    it(`shows neither partial outcomes nor a no-lines note for ${status}`, () => {
      for (const result of [null, '', `DELETE ${firstVersion} DELETED`]) {
        expect(parseFlowVersionJobResult(result, status)).to.deep.equal({
          truncated: false,
          versions: [],
          warnings: [],
          notes: [],
        });
      }
    });
  }
});

describe('Flow version job report console renderer', () => {
  for (const status of ['Scheduled', 'Running', 'Complete', 'Error'] as const) {
    it(`renders only the job identity, ${status} status, target org and API version`, () => {
      const input = report({ status });
      const before = structuredClone(input);
      const output = formatFlowVersionJobReport(input);
      expect(output).to.include('Job ID: 08P000000000001').and.include(`Status: ${status}`);
      expect(output).to.include('Target org: job-report-unit@example.invalid | API: 69.0');
      expect(output).not.to.match(/Version ID|Outcome|Reason|Warning:|MASKED|DELETED|BLOCKED|FAILED|Job error:/);
      expect(output.startsWith('\n') && output.endsWith('\n')).to.equal(true);
      expect(input).to.deep.equal(before);
    });
  }

  it('does not read result or per-version data when rendering a completed job', () => {
    const input = Object.defineProperties(report(), {
      result: {
        get: () => {
          throw new Error('Must not read result.');
        },
      },
      versions: {
        get: () => {
          throw new Error('Must not read version outcomes.');
        },
      },
      warnings: {
        get: () => {
          throw new Error('Must not read result warnings.');
        },
      },
    });
    expect(formatFlowVersionJobReport(input)).to.include('Status: Complete');
  });

  it('removes terminal controls from displayed identity fields without mutating JSON facts', () => {
    const input = report({
      jobId: '08P000000000001\u001b[31m\u0007\u202e',
      targetOrg: 'unit\u001b[31m@example.invalid\nsecond',
      apiVersion: '69.0\u001b[31m\u0007\u202e',
    });
    const before = structuredClone(input);
    const output = formatFlowVersionJobReport(input);
    for (const control of ['\u001b[31m', '\u0007', '\u202e', '\r']) expect(output).not.to.include(control);
    expect(output).not.to.include('\nsecond');
    expect(output).to.include('unit@example.invalid second');
    expect(input).to.deep.equal(before);
  });
});
