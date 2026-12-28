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
import { FlowDependenciesService, type FlowDependenciesResult } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { readError, terminalText } from '../../../flowRead.js';

export type { FlowDependenciesResult } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.dependencies.list');

export default class FlowDependenciesList extends SfCommand<FlowDependenciesResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ required: true, summary: messages.getMessage('flags.flow.summary') }),
    direction: Flags.string({
      helpValue: 'Callers|Callees',
      summary: messages.getMessage('flags.direction.summary'),
    }),
  };

  public async run(): Promise<FlowDependenciesResult> {
    const { flags } = await this.parse(FlowDependenciesList);
    // The installed sf parser returns exit 1 for an invalid option. This is a usage error.
    if (flags.direction !== undefined && flags.direction !== 'Callers' && flags.direction !== 'Callees') {
      throw messages.createError('error.invalidDirection', [], [], 2);
    }
    const org = flags['target-org'];
    const service = new FlowDependenciesService(org.getConnection(flags['api-version']));
    const result = await service.list(flags.flow, flags.direction).catch((error: unknown) => {
      throw readError(error);
    });
    if (!this.jsonEnabled()) {
      const heading = result.inspectedVersionStatus === 'Active' ? 'heading.active' : 'heading.latest';
      this.log(
        messages.getMessage(heading, [
          terminalText(result.flow),
          result.inspectedVersionNumber,
          terminalText(org.getUsername() ?? org.getOrgId()),
        ])
      );
      if (result.callees !== null) this.showSection(messages.getMessage('callees'), result.callees);
      if (result.callers !== null) this.showSection(messages.getMessage('callers'), result.callers);
    }
    return result;
  }

  private showSection(heading: string, items: ReadonlyArray<{ type: string; name: string }>): void {
    this.log(heading);
    if (items.length === 0) {
      this.log(messages.getMessage('none'));
      return;
    }
    this.table({
      data: items.map(({ type, name }) => ({ type: terminalText(type), name: terminalText(name) })),
      columns: [
        { key: 'type', name: messages.getMessage('columns.type') },
        { key: 'name', name: messages.getMessage('columns.name') },
      ],
      overflow: 'wrap',
    });
  }
}
