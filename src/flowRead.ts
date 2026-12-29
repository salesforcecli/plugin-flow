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

import { stripVTControlCharacters } from 'node:util';
import { Messages, SfError } from '@salesforce/core';
import { FlowReadError, FlowVersionError } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.read');
const usageErrors = new Set([
  'INVALID_FLOW_NAME',
  'INVALID_PROCESS_TYPE',
  'INVALID_VERSION_NUMBER',
  'INVALID_DIRECTION',
]);
const hints = new Map([
  ['FLOW_NOT_FOUND', messages.getMessage('hint.flow')],
  ['VERSION_NOT_FOUND', messages.getMessage('hint.version')],
]);

/** Keep control sequences out of human output without changing the JSON result. */
export const terminalText = (value: string): string =>
  stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

const readError = (error: unknown): Error => {
  if (error instanceof FlowVersionError) {
    // Display reads the org limit separately. Never surface a version-service response body.
    return new SfError(messages.getMessage('error.capacity'), error.code);
  }
  if (!(error instanceof FlowReadError)) {
    // A raw transport error can include the full request.
    return messages.createError('error.readFailed');
  }
  const hint = hints.get(error.code);
  return new SfError(
    terminalText(error.message),
    error.code,
    hint ? [hint] : undefined,
    usageErrors.has(error.code) ? 2 : 1
  );
};

/** Include connection setup and synchronous validation in the same boundary as the request. */
export const readFlow = async <T>(request: () => Promise<T>): Promise<T> => {
  try {
    return await request();
  } catch (error) {
    throw readError(error);
  }
};
