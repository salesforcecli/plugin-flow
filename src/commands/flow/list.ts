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

import { Messages } from '@salesforce/core';
import { FlowInventoryService, type FlowListResult } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { readError, terminalText } from '../../flowRead.js';

export type { FlowListResult } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.list');

export default class FlowList extends SfCommand<FlowListResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    active: Flags.boolean({ summary: messages.getMessage('flags.active.summary') }),
    'process-type': Flags.string({ summary: messages.getMessage('flags.process-type.summary') }),
  };

  public async run(): Promise<FlowListResult> {
    const { flags } = await this.parse(FlowList);
    const org = flags['target-org'];
    const service = new FlowInventoryService(org.getConnection(flags['api-version']));
    const result = await service
      .list({ active: flags.active, processType: flags['process-type'] })
      .catch((error: unknown) => {
        throw readError(error);
      });
    if (!this.jsonEnabled()) {
      this.log(messages.getMessage('heading', [terminalText(org.getUsername() ?? org.getOrgId())]));
      if (result.flows.length === 0) {
        this.log(messages.getMessage('empty'));
      } else {
        this.table({
          data: result.flows.map((row) => ({
            flow: terminalText(row.flow),
            processType: terminalText(row.processType),
            active: row.activeVersionNumber ?? messages.getMessage('none'),
            latest: row.latestVersionNumber,
            lastModified: terminalText(row.lastModifiedDate.slice(0, 10)),
          })),
          columns: [
            { key: 'flow', name: messages.getMessage('columns.flow') },
            { key: 'processType', name: messages.getMessage('columns.processType') },
            { key: 'active', name: messages.getMessage('columns.active') },
            { key: 'latest', name: messages.getMessage('columns.latest') },
            { key: 'lastModified', name: messages.getMessage('columns.lastModified') },
          ],
          overflow: 'wrap',
        });
      }
    }
    return result;
  }
}
