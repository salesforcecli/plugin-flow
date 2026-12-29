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
import { fileURLToPath } from 'node:url';
import { Config } from '@oclif/core';
import { Org } from '@salesforce/core';
import {
  FlowDependenciesService,
  FlowDetailsService,
  FlowInventoryService,
  FlowReadError,
  FlowVersionError,
  type FlowDependenciesResult,
  type FlowDisplayResult,
  type FlowListResult,
} from '@salesforce/flow-node';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { expect } from 'chai';
import sinon from 'sinon';
import FlowDependenciesList from '../../../src/commands/flow/dependencies/list.js';
import FlowDisplay from '../../../src/commands/flow/display.js';
import FlowList from '../../../src/commands/flow/list.js';

const summary: FlowListResult['flows'][number] = {
  flow: 'Route_Account',
  processType: 'AutoLaunchedFlow',
  activeVersionNumber: 7,
  latestVersionNumber: 9,
  lastModifiedDate: '2026-11-02T01:02:03.000Z',
};
const details: FlowDisplayResult = {
  ...summary,
  label: 'Route Account',
  description: 'Assign the designated owner.',
  triggerType: 'RecordAfterSave',
  triggerObject: 'Account',
  apiVersion: '64.0',
  runInMode: 'SystemModeWithoutSharing',
  inspectedVersionNumber: 7,
  inspectedVersionStatus: 'Active',
  versionCount: 4,
  versionLimit: 88,
  lastModifiedDate: '2026-10-12T09:10:11.000Z',
  lastModifiedBy: 'owner@example.com',
};
const report: FlowDependenciesResult = {
  flow: summary.flow,
  inspectedVersionNumber: 7,
  inspectedVersionStatus: 'Active',
  requestedDirections: ['Callees', 'Callers'],
  callees: [
    { type: 'Subflow', name: 'Get_Region' },
    { type: 'ApexAction', name: 'RegionalVPLookup' },
  ],
  callers: [{ type: 'Flow', name: 'New_Account' }],
};

describe('flow read commands', () => {
  const sandbox = sinon.createSandbox();
  const target = ['--target-org', 'qa'];
  const args = [...target, '--flow', summary.flow];
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
  let listeners: Map<(typeof signals)[number], NodeJS.SignalsListener[]>;
  let exitCode: typeof process.exitCode;
  let ux: ReturnType<typeof stubSfCommandUx>;
  let getConnection: sinon.SinonStub;
  let list: sinon.SinonStub;
  let display: sinon.SinonStub;
  let dependencies: sinon.SinonStub;

  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    listeners = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    ux = stubSfCommandUx(sandbox);
    getConnection = sandbox.stub().returns({ getApiVersion: () => '69.0' });
    sandbox.stub(Org, 'create').resolves({ getConnection, getUsername: () => 'test@example.com' } as unknown as Org);
    list = sandbox.stub(FlowInventoryService.prototype, 'list').resolves({ flows: [summary] });
    display = sandbox.stub(FlowDetailsService.prototype, 'display').resolves(details);
    dependencies = sandbox.stub(FlowDependenciesService.prototype, 'list').resolves(report);
  });

  afterEach(() => {
    sandbox.restore();
    process.exitCode = exitCode;
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!listeners.get(signal)?.includes(listener)) process.removeListener(signal, listener);
  });

  const expectJson = (result: FlowListResult | FlowDisplayResult | FlowDependenciesResult): void => {
    expect(ux.logJson.calledOnceWithExactly({ status: 0, result, warnings: [] })).to.equal(true);
    expect(ux.log.called || ux.table.called || ux.styledObject.called).to.equal(false);
  };

  it('registers the Flow Basics commands alongside flow tests', async () => {
    const config = await Config.load(fileURLToPath(new URL('../../../package.json', import.meta.url)));
    expect(config.commandIDs).to.include.members([
      'flow:list',
      'flow:delete',
      'flow:display',
      'flow:export',
      'flow:run',
      'flow:run:test',
      'flow:dependencies:list',
    ]);
  });

  describe('flow list', () => {
    it('forwards filters and API version and preserves the complete JSON result', async () => {
      await FlowList.run([
        ...target,
        '--active',
        '--process-type',
        'AutoLaunchedFlow',
        '--api-version',
        '69.0',
        '--json',
      ]);
      expect(getConnection.calledWithExactly('69.0')).to.equal(true);
      expect(list.calledOnceWithExactly({ active: true, processType: 'AutoLaunchedFlow' })).to.equal(true);
      expectJson({ flows: [summary] });
    });

    it('shows active and latest separately and uses None for a flow without an active version', async () => {
      const draft = { ...summary, flow: 'Draft_Only', activeVersionNumber: null };
      list.resolves({ flows: [summary, draft] });
      await FlowList.run(target);
      expect(ux.log.calledWith('Flows in test@example.com')).to.equal(true);
      expect(ux.table.firstCall.args[0].data).to.deep.equal([
        { flow: summary.flow, processType: summary.processType, active: 7, latest: 9, lastModified: '2026-11-02' },
        { flow: draft.flow, processType: draft.processType, active: 'None', latest: 9, lastModified: '2026-11-02' },
      ]);
      expect(draft.activeVersionNumber).to.equal(null);
    });

    it('reports a successful empty filtered list without an empty table', async () => {
      list.resolves({ flows: [] });
      await FlowList.run([...target, '--active']);
      expect(ux.log.args.flat().join(' ')).to.include('No flows');
      expect(ux.table.called).to.equal(false);
    });

    it('returns an empty JSON array for a successful empty inventory', async () => {
      list.resolves({ flows: [] });
      await FlowList.run([...target, '--json']);
      expectJson({ flows: [] });
    });

    it('reports an invalid process type as invalid usage', async () => {
      list.rejects(new FlowReadError('INVALID_PROCESS_TYPE', 'Invalid process type.'));
      await rejects(FlowList.run([...target, '--process-type', 'a/b', '--json']), { exitCode: 2 });
      expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
    });
  });

  describe('flow display', () => {
    it('shows the inspected version, trigger, actual capacity, and last modifier', async () => {
      await FlowDisplay.run(args);
      expect(display.calledOnceWithExactly(summary.flow)).to.equal(true);
      expect(ux.log.calledWith('Route_Account in test@example.com')).to.equal(true);
      expect(ux.styledObject.firstCall.args[0]).to.deep.equal({
        Inspected: 'Version 7 (active)',
        Label: details.label,
        Description: details.description,
        'Process Type': details.processType,
        Trigger: 'Record-triggered, after save, on Account',
        'API Version': '64.0',
        'Run in Mode': 'System context without sharing',
        'Active Version': 7,
        'Latest Version': 9,
        Versions: '4 of 88',
        'Last Modified': '2026-10-12 by owner@example.com',
      });
    });

    it('labels the latest version when none is active and sanitizes user-controlled text', async () => {
      display.resolves({
        ...details,
        activeVersionNumber: null,
        inspectedVersionNumber: 9,
        inspectedVersionStatus: 'Inactive',
        triggerType: null,
        triggerObject: null,
        description: 'First\u001b[2J\nSecond',
        runInMode: null,
      });
      await FlowDisplay.run(args);
      expect(ux.styledObject.firstCall.args[0]).to.include({
        Inspected: 'Version 9 (latest, no active version)',
        'Active Version': 'None',
        Description: 'First Second',
        Trigger: 'None',
        'Run in Mode': 'None',
      });
    });

    it('keeps the API values and timestamp intact in JSON', async () => {
      await FlowDisplay.run([...args, '--json']);
      expectJson(details);
    });

    it('shows the list hint on a missing flow and omits the result', async () => {
      display.rejects(new FlowReadError('FLOW_NOT_FOUND', 'No such flow.'));
      await rejects(FlowDisplay.run([...args, '--json']), { exitCode: 1 });
      const error = ux.logJson.firstCall.args[0];
      expect(error).to.include({ name: 'FLOW_NOT_FOUND', status: 1 });
      expect((error as { result?: unknown }).result).to.equal(undefined);
      expect(JSON.stringify(error)).to.include('sf flow list');
    });

    it('uses safe fallbacks for missing fields and renders unfamiliar API values as text', async () => {
      display.resolves({
        ...details,
        description: null,
        apiVersion: null,
        triggerType: 'New\nTrigger',
        triggerObject: null,
        runInMode: 'Custom\nMode',
      });
      await FlowDisplay.run(args);
      expect(ux.styledObject.firstCall.args[0]).to.include({
        Description: 'None',
        'API Version': 'None',
        Trigger: 'New Trigger',
        'Run in Mode': 'Custom Mode',
      });
    });

    it('keeps the capacity error code without exposing server diagnostics', async () => {
      display.rejects(new FlowVersionError('NO_ACCESS', 'private server diagnostics'));
      await rejects(FlowDisplay.run([...args, '--json']), { exitCode: 1 });
      const output = ux.logJson.firstCall.args[0];
      expect(output).to.include({ name: 'NO_ACCESS', status: 1 });
      expect(JSON.stringify(output)).to.include('permission to list flow versions').and.not.include('private server');
    });

    it('redacts synchronous connection failures before a request is made', async () => {
      getConnection.throws(new Error('private connection details'));
      await rejects(FlowDisplay.run([...args, '--json']), { exitCode: 1 });
      expect(display.called).to.equal(false);
      expect(JSON.stringify(ux.logJson.args)).not.to.include('private connection');
    });

    it('cannot display incomplete results when capacity is unavailable', async () => {
      display.rejects(new FlowVersionError('INVALID_LIST_RESPONSE', 'private diagnostics'));
      await rejects(FlowDisplay.run(args), { exitCode: 1, message: /flow version limit/ });
      expect(ux.styledObject.called).to.equal(false);
    });
  });

  describe('flow dependencies list', () => {
    it('shows both directions for the active version by default', async () => {
      await FlowDependenciesList.run(args);
      expect(dependencies.calledOnceWithExactly(summary.flow, undefined)).to.equal(true);
      expect(ux.log.args.flat()).to.deep.equal([
        'Dependencies of Route_Account (active version 7) in test@example.com',
        'Calls',
        'Called by',
      ]);
      expect(ux.table.firstCall.args[0].data).to.deep.equal(report.callees);
      expect(ux.table.secondCall.args[0].data).to.deep.equal(report.callers);
    });

    it('shows None only for a requested direction with no matches', async () => {
      dependencies.resolves({
        ...report,
        inspectedVersionStatus: 'Inactive',
        inspectedVersionNumber: 9,
        requestedDirections: ['Callees'],
        callees: [],
        callers: null,
      });
      await FlowDependenciesList.run([...args, '--direction', 'Callees']);
      expect(dependencies.calledOnceWithExactly(summary.flow, 'Callees')).to.equal(true);
      expect(ux.log.args.flat()).to.deep.equal([
        'Dependencies of Route_Account (latest version 9) in test@example.com',
        'Calls',
        'None',
      ]);
      expect(ux.table.called).to.equal(false);
    });

    it('preserves null for an unrequested direction and [] for an empty search in JSON', async () => {
      const result: FlowDependenciesResult = {
        ...report,
        requestedDirections: ['Callers'],
        callers: [],
        callees: null,
      };
      dependencies.resolves(result);
      await FlowDependenciesList.run([...args, '--direction', 'Callers', '--json']);
      expect(dependencies.calledOnceWithExactly(summary.flow, 'Callers')).to.equal(true);
      expectJson(result);
    });

    it('rejects an invalid direction before invoking the SDK', async () => {
      await rejects(FlowDependenciesList.run([...args, '--direction', 'callers', '--json']), { exitCode: 2 });
      expect(dependencies.called).to.equal(false);
    });

    it('does not return a partial result or a misleading None on read failure', async () => {
      dependencies.rejects(new FlowReadError('INCOMPLETE_READ', 'Incomplete caller scan.'));
      await rejects(FlowDependenciesList.run([...args, '--json']), { exitCode: 1 });
      expect(ux.log.called || ux.table.called).to.equal(false);
      expect((ux.logJson.firstCall.args[0] as { result?: unknown }).result).to.equal(undefined);
    });
  });

  it('does not expose raw transport errors in CLI output', async () => {
    list.rejects(new Error('request with private data'));
    await rejects(FlowList.run([...target, '--json']), { exitCode: 1 });
    expect(JSON.stringify(ux.logJson.args)).not.to.include('private data');
  });
});
