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
import { FlowDetailsService, type FlowDisplayResult } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { readError, terminalText } from '../../flowRead.js';

export type { FlowDisplayResult } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.display');
const none = messages.getMessage('none');
const modes = new Map([
  ['SystemModeWithSharing', messages.getMessage('modes.withSharing')],
  ['SystemModeWithoutSharing', messages.getMessage('modes.withoutSharing')],
  ['DefaultMode', messages.getMessage('modes.default')],
  ['UserMode', messages.getMessage('modes.user')],
]);
const triggers = new Map([
  ['RecordBeforeSave', messages.getMessage('triggers.beforeSave')],
  ['RecordAfterSave', messages.getMessage('triggers.afterSave')],
  ['RecordBeforeDelete', messages.getMessage('triggers.beforeDelete')],
  ['RecordAfterDelete', messages.getMessage('triggers.afterDelete')],
]);

const triggerLabel = ({ triggerType, triggerObject }: FlowDisplayResult): string => {
  if (!triggerType) return none;
  const name = triggers.get(triggerType) ?? terminalText(triggerType);
  return triggerObject ? messages.getMessage('triggers.object', [name, terminalText(triggerObject)]) : name;
};

export default class FlowDisplay extends SfCommand<FlowDisplayResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ required: true, summary: messages.getMessage('flags.flow.summary') }),
  };

  public async run(): Promise<FlowDisplayResult> {
    const { flags } = await this.parse(FlowDisplay);
    const org = flags['target-org'];
    const service = new FlowDetailsService(org.getConnection(flags['api-version']));
    const result = await service.display(flags.flow).catch((error: unknown) => {
      throw readError(error);
    });
    if (!this.jsonEnabled()) {
      this.log(
        messages.getMessage('heading', [terminalText(result.flow), terminalText(org.getUsername() ?? org.getOrgId())])
      );
      const inspected = result.inspectedVersionStatus === 'Active' ? 'inspected.active' : 'inspected.latest';
      this.styledObject({
        [messages.getMessage('fields.inspected')]: messages.getMessage(inspected, [result.inspectedVersionNumber]),
        [messages.getMessage('fields.label')]: terminalText(result.label),
        [messages.getMessage('fields.description')]: terminalText(result.description ?? none),
        [messages.getMessage('fields.processType')]: terminalText(result.processType),
        [messages.getMessage('fields.trigger')]: triggerLabel(result),
        [messages.getMessage('fields.apiVersion')]: terminalText(result.apiVersion ?? none),
        [messages.getMessage('fields.runInMode')]: result.runInMode
          ? modes.get(result.runInMode) ?? terminalText(result.runInMode)
          : none,
        [messages.getMessage('fields.active')]: result.activeVersionNumber ?? none,
        [messages.getMessage('fields.latest')]: result.latestVersionNumber,
        [messages.getMessage('fields.versions')]: messages.getMessage('capacity', [
          result.versionCount,
          result.versionLimit,
        ]),
        [messages.getMessage('fields.modified')]: messages.getMessage('modified', [
          terminalText(result.lastModifiedDate.slice(0, 10)),
          terminalText(result.lastModifiedBy),
        ]),
      });
    }
    return result;
  }
}
