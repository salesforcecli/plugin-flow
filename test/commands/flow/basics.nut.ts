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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonOutput } from '@salesforce/cli-plugins-testkit';
import { expect } from 'chai';

const executable = fileURLToPath(new URL('../../../bin/run.js', import.meta.url));
const fixture = new URL('../../fixtures/flow-org.mjs', import.meta.url).href;

describe('Flow commands (offline CLI)', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sf-flow-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  // Use the local executable and an argv array on every OS. No inherited CLI
  // config, credentials, shell quoting, or TESTKIT_EXECUTABLE_PATH override.
  function invoke(args: string[], expectedStatus: number): string {
    const child = spawnSync(process.execPath, ['--import', fixture, executable, 'flow', ...args], {
      cwd: home,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        TMP: home,
        TEMP: home,
        TMPDIR: home,
        SF_DISABLE_LOG_FILE: 'true',
        SF_DISABLE_TELEMETRY: 'true',
        NO_COLOR: '1',
      },
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (child.error) throw child.error;
    expect(child.status, child.stderr + child.stdout).to.equal(expectedStatus);
    return child.stdout;
  }

  function run(args: string[], expectedStatus = 0): JsonOutput<unknown> {
    const output = invoke(
      [...args, '--target-org', 'test@example.invalid', '--api-version', '69.0', '--json'],
      expectedStatus
    );
    const json = JSON.parse(output) as JsonOutput<unknown>;
    expect(json.status).to.equal(expectedStatus);
    return json;
  }

  function posts(): unknown[] {
    const file = join(home, 'posts.jsonl');
    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as unknown)
      : [];
  }

  it('lists active flows even when the latest version is a draft', () => {
    expect(run(['list', '--active']).result).to.deep.equal({
      flows: [
        {
          flow: 'Example',
          processType: 'AutoLaunchedFlow',
          activeVersionNumber: 1,
          latestVersionNumber: 2,
          lastModifiedDate: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
  });

  it('displays the active version and org capacity', () => {
    expect(run(['display', '--flow', 'Example']).result).to.include({
      flow: 'Example',
      inspectedVersionNumber: 1,
      inspectedVersionStatus: 'Active',
      latestVersionNumber: 2,
      versionCount: 2,
      versionLimit: 50,
    });
  });

  it('limits dependency discovery to the requested direction', () => {
    expect(run(['dependencies', 'list', '--flow', 'Example', '--direction', 'Callees']).result).to.deep.include({
      requestedDirections: ['Callees'],
      callees: [{ type: 'Subflow', name: 'Child' }],
      callers: null,
    });
  });

  it('writes the active version XML and preserves an existing file without --overwrite', () => {
    const args = ['export', '--flow', 'Example', '--output-dir', 'flow files'];
    const file = join('flow files', 'Example.flow-meta.xml');
    expect(run(args).result).to.deep.equal({
      flow: 'Example',
      versionNumber: 1,
      versionStatus: 'Active',
      file,
      overwritten: false,
    });
    const path = join(home, file);
    expect(readFileSync(path, 'utf8')).to.equal(
      '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><status>Active</status></Flow>'
    );
    writeFileSync(path, 'local changes');
    expect(run(args, 1).name).to.equal('ExistsError');
    expect(readFileSync(path, 'utf8')).to.equal('local changes');
  });

  it('runs one interview with typed file input and returns only business outputs', () => {
    writeFileSync(join(home, 'input.json'), '{"price":42}');
    expect(run(['run', '--flow', 'Example', '--input-file', 'input.json', '--no-prompt']).result).to.deep.equal({
      flow: 'Example',
      versionNumber: 1,
      outcome: 'Succeeded',
      outputs: { total: 42 },
      fault: null,
    });
    expect(posts()).to.deep.equal([
      { path: '/services/data/v69.0/actions/custom/flow/Example', body: { inputs: [{ price: 42 }] } },
    ]);
  });

  it('rechecks inputs after activation and runs once by name with the last inspected version in the result', () => {
    const args = ['run', '--flow', 'Reprice', '--input', '{"price":42}', '--no-prompt'];
    expect(run(args).result).to.include({ flow: 'Reprice', versionNumber: 2, outcome: 'Succeeded' });
    expect(readFileSync(join(home, 'describes.log'), 'utf8')).to.equal('DOUBLE\nINTEGER\n');
    expect(posts()).to.deep.equal([
      { path: '/services/data/v69.0/actions/custom/flow/Reprice', body: { inputs: [{ price: 42 }] } },
    ]);
  });

  it('stops before submission when a newly active version requires an integer', () => {
    const args = ['run', '--flow', 'Reprice', '--input', '{"price":42.5}', '--no-prompt'];
    expect(run(args, 2).name).to.equal('INVALID_FLOW_INPUT');
    expect(readFileSync(join(home, 'describes.log'), 'utf8')).to.equal('DOUBLE\nINTEGER\n');
    expect(posts()).to.deep.equal([]);
  });

  it('keeps the flow run test subcommand accessible', () => {
    expect(invoke(['run', 'test', '--help'], 0))
      .to.include('sf flow run test')
      .and.include('--test-level');
  });

  it('rejects an input that would round during parsing before sending a request', () => {
    const input = '{"price":0.10000000000000001}';
    const error = run(['run', '--flow', 'Example', '--input', input, '-p'], 2);
    expect(error.name).to.equal('InexactNumberError');
    expect(JSON.stringify(error)).not.to.include('0.10000000000000001');
    expect(posts()).to.deep.equal([]);
  });

  it('exits 1 with a redacted fault result and does not repeat the interview', () => {
    const result = run(['run', '--flow', 'Example', '--input', '{"price":-1}', '-p'], 1);
    expect(result.result).to.deep.include({ flow: 'Example', outcome: 'Faulted', outputs: {} });
    expect(result.result).to.have.nested.property('fault.message').that.is.a('string').and.is.not.empty;
    expect(JSON.stringify(result)).not.to.include('sensitive record value');
    expect(posts()).to.have.length(1);
  });

  it('submits the definition and both draft IDs in a single whole-flow delete', () => {
    expect(run(['delete', '--flow', 'Draft', '-p']).result).to.deep.equal({ flow: 'Draft', versionsDeleted: 2 });
    expect(posts()).to.deep.equal([
      {
        path: '/services/data/v69.0/connect/interaction/flows/delete',
        body: {
          flowDefinitionId: '300000000000002AAA',
          expectedVersionIds: ['301000000000003AAA', '301000000000004AAA'],
        },
      },
    ]);
  });

  it('refuses to delete an active flow even with --no-prompt', () => {
    expect(run(['delete', '--flow', 'Example', '--no-prompt'], 1).name).to.equal('FLOW_ACTIVE');
    expect(posts()).to.deep.equal([]);
  });

  for (const [command, flow] of [
    ['run', 'Example'],
    ['delete', 'Draft'],
  ] as const) {
    it(`requires explicit --no-prompt for flow ${command} in JSON mode`, () => {
      expect(run([command, '--flow', flow], 2).name).to.equal('CannotPromptError');
      expect(posts()).to.deep.equal([]);
    });
  }
});
