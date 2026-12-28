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

import inquirerInput from '@inquirer/input';
import { ConfirmationTimeoutError } from './confirmationTimeout.js';

export type ForceDeleteInputPrompt = (
  config: { message: string },
  context: { signal: AbortSignal; clearPromptOnDone: true; output: NodeJS.WriteStream }
) => Promise<string>;

export type ForceDeleteConfirmationOptions = {
  flowApiName: string;
  flowNameMessage: string;
  /** Interactive stream used by the typed confirmation prompt. */
  output?: NodeJS.WriteStream;
  /** Deadline for the typed confirmation prompt. */
  ms?: number;
};

const requireInteractiveTerminal = (output: NodeJS.WriteStream): void => {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true || output.isTTY !== true) {
    throw new TypeError('Force deletion requires interactive stdin, stdout and prompt output.');
  }
};

const validateConfirmationValues = ({
  flowApiName,
  flowNameMessage,
  ms,
}: Required<Omit<ForceDeleteConfirmationOptions, 'output'>>): void => {
  if (typeof flowApiName !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,254}$/.test(flowApiName))
    throw new TypeError('Confirmation requires a valid Flow API name.');
  if (typeof flowNameMessage !== 'string' || !flowNameMessage)
    throw new TypeError('A confirmation prompt message is required.');
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2_147_483_647)
    throw new TypeError('The confirmation deadline must be a positive supported number of milliseconds.');
};

/** One exact typed Flow API name, without a default, persisted answer or non-interactive bypass. */
export class ForceDeleteConfirmationPrompt {
  public constructor(private readonly prompt: ForceDeleteInputPrompt = inquirerInput) {}

  public async confirm({
    flowApiName,
    flowNameMessage,
    output = process.stdout,
    ms = 120_000,
  }: ForceDeleteConfirmationOptions): Promise<boolean> {
    requireInteractiveTerminal(output);
    validateConfirmationValues({ flowApiName, flowNameMessage, ms });

    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), ms);
    const context = { signal: controller.signal, clearPromptOnDone: true as const, output };
    try {
      const flowName = await this.prompt({ message: flowNameMessage }, context);
      requireInteractiveTerminal(output);
      if (controller.signal.aborted) throw new ConfirmationTimeoutError();
      return flowName === flowApiName;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortPromptError' && controller.signal.aborted)
        throw new ConfirmationTimeoutError();
      if (error instanceof Error && error.name === 'ExitPromptError') return false;
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  }
}
