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
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Org } from '@salesforce/core';
import { FlowExportService, FlowReadError, type FlowExport } from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { expect } from 'chai';
import sinon from 'sinon';
import Export from '../../../src/commands/flow/export.js';

describe('flow export command', () => {
  const sandbox = sinon.createSandbox();
  const active: FlowExport = {
    flow: 'Route_Orders',
    versionNumber: 5,
    versionStatus: 'Active',
    xml: '<Flow xmlns="http://soap.sforce.com/2006/04/metadata">\n  <label>Café &amp; Tea</label>\n</Flow>\n',
  };
  const args = ['--target-org', 'qa', '--flow', active.flow];
  const filename = active.flow + '.flow-meta.xml';
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let listeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  let exitCode: typeof process.exitCode;
  let ux: ReturnType<typeof stubSfCommandUx>;
  let getConnection: sinon.SinonStub;
  let retrieve: sinon.SinonStub;
  let directory: string;
  let file: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'flow-export-'));
    file = join(directory, filename);
    exitCode = process.exitCode;
    process.exitCode = undefined;
    listeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    ux = stubSfCommandUx(sandbox);
    getConnection = sandbox.stub().returns({ getApiVersion: () => '69.0' });
    sandbox.stub(Org, 'create').resolves({ getConnection, getUsername: () => 'test@example.com' } as unknown as Org);
    retrieve = sandbox.stub(FlowExportService.prototype, 'retrieve').resolves(active);
  });

  afterEach(async () => {
    sandbox.restore();
    process.exitCode = exitCode;
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!listeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
    await rm(directory, { recursive: true, force: true });
  });

  it('exports the active version to the current directory without a project or manifest', async () => {
    const previous = process.cwd();
    try {
      process.chdir(directory);
      await Export.run(args);
    } finally {
      process.chdir(previous);
    }
    expect(retrieve.calledOnceWithExactly(active.flow, undefined)).to.equal(true);
    expect(await readdir(directory)).to.deep.equal([filename]);
    expect(await readFile(file, 'utf8')).to.equal(active.xml);
    expect(ux.log.firstCall.args[0]).to.equal(
      'Route_Orders (active version 5) exported from test@example.com to Route_Orders.flow-meta.xml.'
    );
  });

  it('identifies a latest-version fallback when there is no active version', async () => {
    retrieve.resolves({ ...active, versionNumber: 8, versionStatus: 'Inactive' });
    await Export.run([...args, '-d', directory]);
    expect(ux.log.firstCall.args[0]).to.include('(latest version 8)').and.include('no active version');
  });

  it('labels an explicitly requested older version without calling it the latest', async () => {
    retrieve.resolves({ ...active, versionNumber: 2, versionStatus: 'Inactive' });
    await Export.run([...args, '--output-dir', directory, '--version-number', '2']);
    expect(retrieve.calledOnceWithExactly(active.flow, 2)).to.equal(true);
    expect(ux.log.firstCall.args[0]).to.equal(`Route_Orders (version 2) exported from test@example.com to ${file}.`);
  });

  it('creates missing directories and returns just the export details in JSON', async () => {
    const nested = join(directory, 'new directory', 'flows');
    const destination = join(nested, filename);
    await Export.run([...args, '-d', nested, '--overwrite', '--api-version', '69.0', '--json']);
    expect(getConnection.calledWithExactly('69.0')).to.equal(true);
    expect(
      ux.logJson.calledOnceWithExactly({
        status: 0,
        result: { flow: active.flow, versionNumber: 5, versionStatus: 'Active', file: destination, overwritten: false },
        warnings: [],
      })
    ).to.equal(true);
    expect(ux.log.called || ux.table.called).to.equal(false);
    expect(await readFile(destination, 'utf8')).to.equal(active.xml);
    expect(await readdir(nested)).to.deep.equal([filename]);
  });

  it('refuses to overwrite a file by default and leaves no staged files', async () => {
    await writeFile(file, 'keep this');
    await rejects(Export.run([...args, '-d', directory, '--json']), { exitCode: 1, message: /already exists/ });
    expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
    expect(JSON.stringify(ux.logJson.firstCall.args[0])).to.include('--overwrite');
    expect(await readFile(file, 'utf8')).to.equal('keep this');
    expect(await readdir(directory)).to.deep.equal([filename]);
  });

  it('replaces a regular file with --overwrite and reports the replacement', async () => {
    await writeFile(file, 'old content');
    await Export.run([...args, '-d', directory, '--overwrite', '--json']);
    expect(
      ux.logJson.calledOnceWithExactly({
        status: 0,
        result: { flow: active.flow, versionNumber: 5, versionStatus: 'Active', file, overwritten: true },
        warnings: [],
      })
    ).to.equal(true);
    expect(await readFile(file, 'utf8')).to.equal(active.xml);
    expect(await readdir(directory)).to.deep.equal([filename]);
  });

  it('refuses to follow or replace a symbolic link even with --overwrite', async () => {
    const original = join(directory, 'original');
    await writeFile(original, 'keep this');
    await symlink(original, file);
    await rejects(Export.run([...args, '-d', directory, '--overwrite']), { exitCode: 1 });
    expect(await readlink(file)).to.equal(original);
    expect(await readFile(original, 'utf8')).to.equal('keep this');
    expect(await readdir(directory)).to.have.members([filename, 'original']);
  });

  it('preserves a directory at the destination path and removes its own staging area', async () => {
    await mkdir(file);
    await writeFile(join(file, 'keep'), 'content');
    await rejects(Export.run([...args, '-d', directory, '--overwrite']), { exitCode: 1 });
    expect(await readFile(join(file, 'keep'), 'utf8')).to.equal('content');
    expect(await readdir(directory)).to.deep.equal([filename]);
  });

  it('reports a write failure when the requested output directory is a file', async () => {
    await writeFile(file, 'original');
    await rejects(Export.run([...args, '-d', file, '--json']), { exitCode: 1, message: /write/ });
    expect(await readFile(file, 'utf8')).to.equal('original');
    expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
  });

  it('does not touch the destination when the SDK cannot verify the requested version', async () => {
    await writeFile(file, 'original');
    retrieve.rejects(new FlowReadError('INVALID_FLOW_EXPORT', 'Could not verify the flow.'));
    await rejects(Export.run([...args, '-d', directory, '--overwrite', '--json']), { exitCode: 1 });
    expect(ux.logJson.firstCall.args[0]).to.include({ name: 'INVALID_FLOW_EXPORT', status: 1 });
    expect(await readFile(file, 'utf8')).to.equal('original');
    expect(await readdir(directory)).to.deep.equal([filename]);
  });

  for (const [code, hint] of [
    ['FLOW_NOT_FOUND', 'sf flow list'],
    ['VERSION_NOT_FOUND', 'sf flow version list'],
  ]) {
    it(`gives the appropriate recovery hint for ${code} without creating a directory`, async () => {
      retrieve.rejects(new FlowReadError(code, 'Not found.'));
      await rejects(Export.run([...args, '--version-number', '99', '-d', join(directory, 'missing'), '--json']), {
        exitCode: 1,
      });
      expect(JSON.stringify(ux.logJson.firstCall.args[0])).to.include(hint);
      expect(await readdir(directory)).to.deep.equal([]);
    });
  }

  for (const value of ['0', '-1', '1.5', 'abc', '9007199254740992']) {
    it(`rejects version ${value} before reading metadata`, async () => {
      await rejects(Export.run([...args, '--version-number', value, '-d', directory, '--json']), { exitCode: 2 });
      expect(retrieve.called).to.equal(false);
      expect(await readdir(directory)).to.deep.equal([]);
    });
  }

  it('requires a flow name', async () => {
    await rejects(Export.run(['-o', 'qa', '-d', directory, '--json']), { exitCode: 2 });
    expect(retrieve.called).to.equal(false);
  });
});
