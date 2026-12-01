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
import { SfError, type Connection, type Org } from '@salesforce/core';
import { getFlowVersionConnection } from '../src/flowVersionConnection.js';

describe('Flow version connection discovery', () => {
  const setup = (
    effective = '50.0'
  ): {
    org: Org;
    connection: Connection;
    getConnection: sinon.SinonStub;
    discover: sinon.SinonStub;
    request: sinon.SinonStub;
  } => {
    const discover = sinon.stub().resolves('69.0');
    const request = sinon.stub().rejects(new Error('No Flow API request should be made.'));
    const connection = {
      getApiVersion: () => effective,
      retrieveMaxApiVersion: discover,
      request,
    } as unknown as Connection;
    const getConnection = sinon.stub().returns(connection);
    const org = { getConnection, getUsername: () => 'test@example.com' } as unknown as Org;
    return { org, connection, getConnection, discover, request };
  };

  it('does not add discovery to an adequate connection', async () => {
    const { org, connection, getConnection, discover, request } = setup('69.0');
    expect(await getFlowVersionConnection(org)).to.equal(connection);
    expect(getConnection.args).to.deep.equal([[undefined]]);
    expect(discover.called || request.called).to.equal(false);
  });

  for (const configured of ['50.0', '66.0', '69.0']) {
    it(`preserves explicit or configured API ${configured} without discovery`, async () => {
      const { org, connection, getConnection, discover, request } = setup(configured);
      expect(await getFlowVersionConnection(org, configured)).to.equal(connection);
      expect(getConnection.args).to.deep.equal([[configured]]);
      expect(discover.called || request.called).to.equal(false);
    });
  }

  it('uses the server-discovered version after an inadequate default', async () => {
    const { org, getConnection, discover, request } = setup();
    const discoveredConnection = { getApiVersion: () => '69.0' } as unknown as Connection;
    getConnection.withArgs('69.0').returns(discoveredConnection);
    expect(await getFlowVersionConnection(org)).to.equal(discoveredConnection);
    expect(discover.calledOnceWithExactly()).to.equal(true);
    expect(getConnection.args).to.deep.equal([[undefined], ['69.0']]);
    expect(request.called).to.equal(false);
  });

  it('preserves a genuinely old server version for the normal unsupported-version validation', async () => {
    const { org, connection, getConnection, discover, request } = setup();
    discover.resolves('66.0');
    expect(await getFlowVersionConnection(org)).to.equal(connection);
    expect(getConnection.args).to.deep.equal([[undefined], ['66.0']]);
    expect(discover.calledOnce).to.equal(true);
    expect(request.called).to.equal(false);
  });

  it('supports a command with a higher minimum without forcing a hardcoded API', async () => {
    const { org, getConnection, discover } = setup('67.0');
    discover.resolves('70.0');
    await getFlowVersionConnection(org, undefined, 69);
    expect(getConnection.lastCall.args).to.deep.equal(['70.0']);
  });

  for (const [failure, code, fragment] of [
    [
      { statusCode: 503, message: 'https://secret.example/?sid=private' },
      'FLOW_ORG_CONNECTION_FAILED',
      'Could not connect',
    ],
    [{ name: 'AbortError', code: 20, message: 'Bearer private' }, 'FLOW_ORG_CONNECTION_TIMEOUT', 'timed out'],
    [{ code: 'ETIMEDOUT', message: 'access_token=private' }, 'FLOW_ORG_CONNECTION_TIMEOUT', 'timed out'],
    [
      { errorCode: 'INVALID_SESSION_ID', message: 'sid=private' },
      'FLOW_ORG_AUTHENTICATION_FAILED',
      'Could not authenticate',
    ],
    [
      { name: 'RefreshTokenAuthError', message: 'password=private' },
      'FLOW_ORG_AUTHENTICATION_FAILED',
      'Could not authenticate',
    ],
  ] as const) {
    it(`reports ${code} without an unsupported-version claim or sensitive diagnostics`, async () => {
      const { org, discover, getConnection, request } = setup();
      discover.rejects(failure);
      let caught: unknown;
      try {
        await getFlowVersionConnection(org);
      } catch (error) {
        caught = error;
      }
      expect(caught).to.be.instanceOf(SfError);
      expect((caught as SfError).name).to.equal(code);
      expect((caught as SfError).message)
        .to.include(fragment)
        .and.include('test@example.com')
        .and.include('--target-org');
      expect((caught as SfError).message).not.to.match(/private|secret\.example|requires API/);
      expect((caught as SfError).message).to.include('No deletion was requested.');
      expect(getConnection.calledOnce).to.equal(true);
      expect(discover.calledOnce).to.equal(true);
      expect(request.called).to.equal(false);
    });
  }

  it('rejects a malformed discovery response without choosing an arbitrary API', async () => {
    const { org, discover, getConnection } = setup();
    discover.resolves('not-a-version');
    let caught: unknown;
    try {
      await getFlowVersionConnection(org);
    } catch (error) {
      caught = error;
    }
    expect((caught as SfError).name).to.equal('FLOW_ORG_CONNECTION_FAILED');
    expect(getConnection.calledOnce).to.equal(true);
  });
});
