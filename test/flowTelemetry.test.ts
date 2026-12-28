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

import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import sinon from 'sinon';
import { Org, SfConfigProperties } from '@salesforce/core';
import { O11yService } from '@salesforce/o11y-reporter';
import { recordFlowCommand } from '../src/flowTelemetry.js';
import { uploadFlowUsage } from '../src/uploadFlowUsage.js';

describe('Flow command usage', () => {
  const sandbox = sinon.createSandbox();
  const username = 'test@example.invalid';
  const org = { getUsername: () => username } as Org;
  const config = { plugins: new Map([['@salesforce/plugin-telemetry', {}]]) };
  const getPropertyValue = sandbox.stub();
  const command = (id: string): Parameters<typeof recordFlowCommand>[0] =>
    ({ id, config, configAggregator: { getPropertyValue } } as unknown as Parameters<typeof recordFlowCommand>[0]);
  let spawn: sinon.SinonStub;
  const child = {
    on: sandbox.stub(),
    stdin: { on: sandbox.stub(), end: sandbox.stub() },
    unref: sandbox.stub(),
  };

  beforeEach(() => {
    sandbox.replace(process, 'env', { ...process.env, SF_TELEMETRY_DEBUG: 'false' });
    getPropertyValue.reset();
    child.stdin.end.reset();
    child.unref.reset();
    spawn = sandbox.stub(childProcess, 'spawn').returns(child as unknown as childProcess.ChildProcess);
  });
  afterEach(() => sandbox.restore());

  for (const [id, feature] of [
    ['flow:run:test', 'aJCEE0000000mBf4AI'],
    ['flow:get:test', 'aJCEE0000000mBf4AI'],
    ['flow:version:list', 'aJCEE0000000Gft4AE'],
    ['flow:version:delete', 'aJCEE0000000Gft4AE'],
    ['flow:version:prune', 'aJCEE0000000Gft4AE'],
    ['flow:version:job:report', 'aJCEE0000000Gft4AE'],
    ['flow:get:log', 'aJCEE0000000Gft4AE'],
    ['flow:dependencies', 'aJCEE0000000Gft4AE'],
  ]) {
    it(`routes ${id} once without forwarding command arguments`, () => {
      recordFlowCommand(command(id), org);
      expect(spawn.calledOnce).to.equal(true);
      expect(spawn.firstCall.args[1]).to.deep.equal([
        fileURLToPath(new URL('../src/uploadFlowUsage.js', import.meta.url)),
      ]);
      expect(child.stdin.end.args).to.deep.equal([
        [JSON.stringify({ commandId: id, productFeatureId: feature, username })],
      ]);
      expect(child.unref.calledOnce).to.equal(true);
    });
  }

  it('leaves the standard plugin-wide O11y event disabled to prevent duplicate counts', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      enableO11y?: boolean;
    };
    expect(manifest.enableO11y).to.be.undefined;
  });

  it('honors telemetry opt-out before accessing the org', () => {
    const getUsername = sandbox.stub().returns(username);
    for (const disabled of ['true', true, 'TRUE', '1']) {
      getPropertyValue.withArgs(SfConfigProperties.DISABLE_TELEMETRY).returns(disabled);
      recordFlowCommand(command('flow:version:delete'), { getUsername } as unknown as Org);
    }
    expect(getUsername.called || spawn.called).to.equal(false);
  });

  it('skips unregistered commands, standalone runs and telemetry debug mode', () => {
    recordFlowCommand(command('flow:other'), org);
    const standalone = command('flow:run:test');
    standalone.config = { plugins: new Map() } as typeof standalone.config;
    recordFlowCommand(standalone, org);
    for (const debug of ['true', 'TRUE', 'True', '1']) {
      process.env.SF_TELEMETRY_DEBUG = debug;
      recordFlowCommand(command('flow:run:test'), org);
    }
    expect(spawn.called).to.equal(false);
  });

  it('does not fail the command when the uploader cannot start', () => {
    spawn.throws(new Error('Cannot start uploader'));
    expect(() => recordFlowCommand(command('flow:run:test'), org)).not.to.throw();
  });

  it('preserves the CLI PDP schema, component and org context without uploading the username', async () => {
    const connection = {};
    const fakeOrg = { getConnection: () => connection, getOrgId: () => '00D000000000001' } as unknown as Org;
    const create = sandbox.stub(Org, 'create').resolves(fakeOrg);
    const reporter = {
      initialize: sandbox.stub().resolves(),
      logEventWithSchema: sandbox.stub(),
      forceFlush: sandbox.stub().resolves(),
    };
    sandbox.stub(O11yService, 'getInstance').returns(reporter as unknown as O11yService);
    await uploadFlowUsage({ commandId: 'flow:run:test', productFeatureId: 'aJCEE0000000mBf4AI', username });
    expect(create.calledOnceWithExactly({ aliasOrUsername: username })).to.equal(true);
    expect(reporter.initialize.firstCall.args[1]).to.equal(
      'https://794testsite.my.site.com/byolwr/webruntime/log/metrics'
    );
    const getConnection = reporter.initialize.firstCall.args[2] as () => Promise<unknown>;
    expect(await getConnection()).to.equal(connection);
    expect(reporter.logEventWithSchema.calledOnce).to.equal(true);
    expect(reporter.logEventWithSchema.firstCall.args[0]).to.deep.equal({
      eventName: 'salesforceCli.executed',
      componentId: '@salesforce/plugin-flow.flow:run:test',
      productFeatureId: 'aJCEE0000000mBf4AI',
      contextName: 'orgId::devhubId',
      contextValue: '00D000000000001::',
    });
    expect(reporter.logEventWithSchema.firstCall.args[1]).to.include({ namespace: 'sf.pdp', name: 'PdpEvent' });
    expect(reporter.forceFlush.calledOnce).to.equal(true);
  });
});
