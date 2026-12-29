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

// Loaded only in the CLI child. Keep the real flag parser, Flow Node services
// and jsforce request dispatcher, with no login or reachable org.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { Connection, Org } from '@salesforce/core';

const username = 'test@example.invalid';
const orgId = '00D000000000001EAA';
const active = '301000000000001AAA';
const processType = 'AutoLaunchedFlow';
const modified = '2026-01-01T00:00:00.000Z';
const definitions = [
  {
    Id: '300000000000001AAA',
    DeveloperName: 'Example',
    ActiveVersionId: active,
    LatestVersionId: '301000000000002AAA',
  },
  { Id: '300000000000002AAA', DeveloperName: 'Draft', ActiveVersionId: null, LatestVersionId: '301000000000004AAA' },
].map((definition) => ({
  ...definition,
  NamespacePrefix: null,
  ActiveVersion: definition.ActiveVersionId ? { VersionNumber: 1 } : null,
  LatestVersion: { VersionNumber: 2, ProcessType: processType, LastModifiedDate: modified },
}));

const page = (records) => ({ records, done: true, totalSize: records.length });
const toolingQuery = async (soql) => {
  if (soql.includes('FROM FlowDefinition ')) {
    const name = /DeveloperName = '([^']+)'/.exec(soql)?.[1];
    return page(definitions.filter((def) => !name || def.DeveloperName === name));
  }
  if (soql.includes(`WHERE Id = '${active}'`)) {
    return page([
      {
        Id: active,
        DefinitionId: definitions[0].Id,
        VersionNumber: 1,
        Status: 'Active',
        ProcessType: processType,
        LastModifiedDate: modified,
        LastModifiedBy: { Username: username },
        Metadata: { label: 'Example', apiVersion: 69, subflows: [{ flowName: 'Child' }] },
      },
    ]);
  }
  const def = definitions.find(({ Id }) => soql.includes(`DefinitionId = '${Id}'`));
  assert.ok(def, soql);
  return page([
    {
      Id: def.ActiveVersionId ?? '301000000000003AAA',
      DefinitionId: def.Id,
      VersionNumber: 1,
      Status: def.ActiveVersionId ? 'Active' : 'Draft',
    },
    { Id: def.LatestVersionId, DefinitionId: def.Id, VersionNumber: 2, Status: 'Draft' },
  ]);
};

// A single-file Metadata API ZIP with flows/Example-1.flow (XML asserted in the test).
const zipFile =
  'UEsDBAoAAAAAAAAAIVxRD4q2VAAAAFQAAAAUAAAAZmxvd3MvRXhhbXBsZS0xLmZsb3c8RmxvdyB4bWxucz0iaHR0cDovL3NvYXAuc2ZvcmNlLmNvbS8yMDA2LzA0L21ldGFkYXRhIj48c3RhdHVzPkFjdGl2ZTwvc3RhdHVzPjwvRmxvdz5QSwECFAAKAAAAAAAAACFcUQ+KtlQAAABUAAAAFAAAAAAAAAAAAAAAAAAAAAAAZmxvd3MvRXhhbXBsZS0xLmZsb3dQSwUGAAAAAAEAAQBCAAAAhgAAAAAA';

// Each invocation has its own process. Reprice activates version 2 immediately
// after the first describe, changing the price input from double to integer.
let activeVersion = 1;

function respond({ url, method, body }) {
  const { pathname, search } = new URL(url);
  const path = pathname + search;
  const payload = method === 'POST' ? JSON.parse(body) : undefined;
  if (method === 'POST') appendFileSync('posts.jsonl', JSON.stringify({ path, body: payload }) + '\n');
  switch (`${method} ${path}`) {
    case 'POST /services/data/v69.0/connect/interaction/flow-versions/list':
      return { contractVersion: '1', versionLimit: 50 };
    case 'POST /services/data/v69.0/connect/interaction/flows/delete':
      return { flowDefinitionId: definitions[1].Id, flow: 'Draft', versionsDeleted: 2 };
    case 'GET /services/data/v69.0/actions/custom/flow/Example':
      return { name: 'Example', inputs: [{ name: 'price', type: 'DOUBLE', required: true, maxOccurs: 1 }] };
    case 'GET /services/data/v69.0/actions/custom/flow/Reprice': {
      const type = activeVersion === 1 ? 'DOUBLE' : 'INTEGER';
      appendFileSync('describes.log', type + '\n');
      activeVersion = 2;
      return { name: 'Reprice', inputs: [{ name: 'price', type, required: true, maxOccurs: 1 }] };
    }
    case 'POST /services/data/v69.0/actions/custom/flow/Reprice':
    case 'POST /services/data/v69.0/actions/custom/flow/Example':
      if (payload.inputs[0].price < 0) {
        return [
          {
            actionName: path.split('/').at(-1),
            isSuccess: false,
            errors: [{ statusCode: 'FLOW_ELEMENT_ERROR', message: 'sensitive record value' }],
            outputValues: { Flow__InterviewStatus: 'Error', total: -1 },
          },
        ];
      }
      return [
        {
          actionName: path.split('/').at(-1),
          isSuccess: true,
          errors: null,
          outputValues: { Flow__InterviewStatus: 'Finished', total: 42 },
        },
      ];
    default:
      throw new Error(`Unexpected request: ${method} ${path}`);
  }
}

Org.create = async ({ aliasOrUsername }) => {
  assert.equal(aliasOrUsername, username);
  const connection = await Connection.create({
    connectionOptions: { version: '69.0' },
    authInfo: {
      getUsername: () => username,
      getFields: () => ({ orgId }),
      getConnectionOptions: () => ({ instanceUrl: 'https://example.invalid', accessToken: 'offline' }),
    },
  });
  connection.tooling.query = toolingQuery;
  connection.query = async (soql) => {
    const flow = /FROM FlowDefinitionView WHERE ApiName = '(Example|Reprice)'/.exec(soql)?.[1];
    assert.ok(flow, soql);
    return page([
      {
        ApiName: flow,
        NamespacePrefix: null,
        ActiveVersionId: activeVersion === 1 ? active : definitions[0].LatestVersionId,
        VersionNumber: activeVersion,
        ProcessType: processType,
        TriggerType: null,
      },
    ]);
  };
  connection.metadata.retrieve = ({ unpackaged }) => ({
    complete: async () => {
      assert.deepEqual(unpackaged.types, [{ name: 'Flow', members: ['Example-1'] }]);
      return {
        done: true,
        success: true,
        status: 'Succeeded',
        messages: [],
        zipFile,
        fileProperties: [{ type: 'Flow', fullName: 'Example-1', fileName: 'flows/Example-1.flow', id: active }],
      };
    },
  });
  connection._transport = {
    httpRequest: (request) => {
      const result = Promise.resolve({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(respond(request)),
      });
      result.stream = () => new PassThrough();
      return result;
    },
  };
  return { getUsername: () => username, getOrgId: () => orgId, getConnection: () => connection };
};
