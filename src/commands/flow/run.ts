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

import { readFile } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { Messages, SfError } from '@salesforce/core';
import { FlowRunError, FlowRunService, type FlowRunResult } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { ConfirmationPrompt } from '../../ux/confirmation.js';
import { ConfirmationTimeoutError } from '../../ux/confirmationTimeout.js';

export type { FlowRunResult } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.run');
const hints = new Map([
  ['INVALID_FLOW_INPUT', messages.getMessage('hint.input')],
  ['INVALID_FLOW_NAME', messages.getMessage('hint.name')],
  ['FLOW_NOT_FOUND', messages.getMessage('hint.name')],
  ['NO_ACTIVE_VERSION', messages.getMessage('hint.inactive')],
  ['ACTIVE_VERSION_CHANGED', messages.getMessage('hint.changed')],
  ['FLOW_NOT_RUNNABLE', messages.getMessage('hint.type')],
  ['RUN_UNCONFIRMED', messages.getMessage('hint.unconfirmed')],
]);

const terminalText = (text: string): string =>
  stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

const readInputs = async (input?: string, file?: string): Promise<Record<string, unknown>> => {
  if (input === undefined && file === undefined) return {};
  const raw =
    file === undefined
      ? input
      : await readFile(file, 'utf8').catch(() => {
          throw messages.createError('error.readInputFile', [terminalText(file)], [], 2);
        });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? '');
  } catch {
    // A parser error can include sensitive fragments of the input.
    throw messages.createError('error.invalidInput', [], [], 2);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw messages.createError('error.invalidInput', [], [], 2);
  }
  return parsed as Record<string, unknown>;
};

export default class Run extends SfCommand<FlowRunResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ required: true, summary: messages.getMessage('flags.flow.summary') }),
    // oclif echoes the excluded flag's value. Keep the inline JSON out of conflict errors.
    input: Flags.string({ exclusive: ['input-file'], summary: messages.getMessage('flags.input.summary') }),
    'input-file': Flags.string({ summary: messages.getMessage('flags.input-file.summary') }),
    'no-prompt': Flags.boolean({ char: 'p', summary: messages.getMessage('flags.no-prompt.summary') }),
  };

  public async run(): Promise<FlowRunResult> {
    const { flags } = await this.parse(Run);
    const json = this.jsonEnabled();
    if (!flags['no-prompt'] && (json || !process.stdin.isTTY || !process.stdout.isTTY)) {
      throw messages.createError('error.cannotPrompt', [], [], 2);
    }
    const inputs = await readInputs(flags.input, flags['input-file']);
    const org = flags['target-org'];
    const targetOrg = terminalText(org.getUsername() ?? org.getOrgId());
    const service = new FlowRunService(org.getConnection(flags['api-version']));
    const result = await service
      .run(
        flags.flow,
        inputs,
        async ({ flow, versionNumber }) =>
          flags['no-prompt'] ||
          new ConfirmationPrompt().confirm({
            message: messages.getMessage('confirm', [terminalText(flow), versionNumber, targetOrg]),
            defaultAnswer: false,
            ms: 60_000,
          })
      )
      .catch((error: unknown) => {
        if (error instanceof ConfirmationTimeoutError) throw messages.createError('error.timeout', [], [], 69);
        if (!(error instanceof FlowRunError)) throw error;
        const usage = error.code === 'INVALID_FLOW_INPUT' || error.code === 'INVALID_FLOW_NAME';
        const hint = hints.get(error.code);
        throw new SfError(terminalText(error.message), error.code, hint ? [hint] : undefined, usage ? 2 : 1);
      });
    process.exitCode = result.outcome === 'Faulted' ? 1 : 0;
    if (!json) this.showResult(result, targetOrg);
    return result;
  }

  private showResult(result: FlowRunResult, targetOrg: string): void {
    const flow = terminalText(result.flow);
    if (result.fault) {
      this.logToStderr(
        messages.getMessage('fault', [flow, result.versionNumber, targetOrg, terminalText(result.fault.message)])
      );
      return;
    }
    this.log(messages.getMessage('success', [flow, result.versionNumber, targetOrg]));
    const data = Object.entries(result.outputs).map(([name, value]) => ({
      name: terminalText(name),
      value: terminalText(typeof value === 'string' ? value : JSON.stringify(value)),
    }));
    if (data.length > 0) {
      this.table({
        data,
        columns: [
          { key: 'name', name: messages.getMessage('columns.variable') },
          { key: 'value', name: messages.getMessage('columns.value') },
        ],
        overflow: 'wrap',
      });
    }
  }
}
