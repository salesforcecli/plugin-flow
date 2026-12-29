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

import { Messages, SfError } from '@salesforce/core';
import { FlowDeleteError, FlowDeleteService, type FlowDeleteResult } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { terminalText } from '../../flowRead.js';
import { ConfirmationPrompt } from '../../ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../ux/confirmationTimeout.js';

export type { FlowDeleteResult } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.delete');

const scope = (flow: string, count: number, org: string): string =>
  messages.getMessage(count === 1 ? 'scope.single' : 'scope.multiple', [terminalText(flow), count, org]);

const deleteError = (error: unknown, flow: string, org: string): SfError => {
  if (error instanceof ConfirmationTimeoutError) return messages.createError('error.timeout', [], [], 69);
  // Never print an unexpected transport error, which can contain credentials or the request.
  if (!(error instanceof FlowDeleteError)) return messages.createError('error.unexpected');

  const { code, activeVersionNumber } = error;
  if (code === 'FLOW_ACTIVE' && activeVersionNumber !== undefined) {
    return new SfError(messages.getMessage('error.active', [flow, activeVersionNumber, org]), code, [
      messages.getMessage('hint.active', [activeVersionNumber]),
    ]);
  }
  if (code === 'FLOW_NOT_FOUND') {
    return new SfError(messages.getMessage('error.missing', [flow, org]), code, [
      messages.getMessage('hint.missing', [org]),
    ]);
  }
  if (code === 'DELETE_CANCELED') return new SfError(messages.getMessage('error.canceled'), code);
  if (code === 'DELETE_UNCONFIRMED') {
    return new SfError(messages.getMessage('error.unconfirmed', [flow, org]), code, [
      messages.getMessage('hint.unconfirmed', [org, flow]),
    ]);
  }
  const usage = code === 'INVALID_FLOW_NAME' || code === 'UNSUPPORTED_API_VERSION';
  return new SfError(terminalText(error.message), code, undefined, usage ? 2 : 1);
};

export default class FlowDelete extends SfCommand<FlowDeleteResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ required: true, summary: messages.getMessage('flags.flow.summary') }),
    'no-prompt': Flags.boolean({ char: 'p', summary: messages.getMessage('flags.no-prompt.summary') }),
  };

  public async run(): Promise<FlowDeleteResult> {
    const { flags } = await this.parse(FlowDelete);
    const json = this.jsonEnabled();
    if (!flags['no-prompt'] && (json || !process.stdin.isTTY || !process.stdout.isTTY)) {
      throw messages.createError('error.cannotPrompt', [], [], 2);
    }

    const org = flags['target-org'];
    const target = terminalText(org.getUsername() ?? org.getOrgId());
    let result: FlowDeleteResult;
    try {
      const service = new FlowDeleteService(org.getConnection(flags['api-version']));
      result = await service.delete(
        flags.flow,
        async ({ flow, versionCount }) =>
          flags['no-prompt'] ||
          new ConfirmationPrompt().confirm({
            message: messages.getMessage('confirm', [scope(flow, versionCount, target)]),
            defaultAnswer: false,
            ms: 60_000,
          })
      );
    } catch (error) {
      throw deleteError(error, terminalText(flags.flow), target);
    }

    if (!json) this.log(messages.getMessage('success', [scope(result.flow, result.versionsDeleted, target)]));
    return result;
  }
}
