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
import { Messages, SfError, type Connection, type Org } from '@salesforce/core';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.version.connection');

const versionNumber = (value: string): number | undefined => {
  const parsed = /^\d+\.\d+$/.test(value) ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

const discoveryError = (error: unknown, username: string): SfError => {
  const value = error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const code = typeof value.errorCode === 'string' ? value.errorCode : value.code;
  const name = typeof value.name === 'string' ? value.name : '';
  const status = value.statusCode;
  const target = stripVTControlCharacters(username).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
  if (
    ['INVALID_SESSION_ID', 'INVALID_LOGIN', 'AUTHENTICATION_FAILURE'].includes(String(code)) ||
    ['RefreshTokenAuthError', 'NamedOrgNotFoundError'].includes(name) ||
    status === 401 ||
    status === 403
  ) {
    return new SfError(messages.getMessage('error.authentication', [target]), 'FLOW_ORG_AUTHENTICATION_FAILED');
  }
  if (
    ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(String(code)) ||
    ['AbortError', 'TimeoutError'].includes(name) ||
    status === 408 ||
    status === 504
  ) {
    return new SfError(messages.getMessage('error.timeout', [target]), 'FLOW_ORG_CONNECTION_TIMEOUT');
  }
  return new SfError(messages.getMessage('error.connection', [target]), 'FLOW_ORG_CONNECTION_FAILED');
};

/** Surface failed discovery instead of mistaking Core's fallback API for an unsupported org. */
export const getFlowVersionConnection = async (
  org: Org,
  requestedApiVersion?: string,
  minimumApiVersion = 67
): Promise<Connection> => {
  const connection = org.getConnection(requestedApiVersion);
  const effective = versionNumber(connection.getApiVersion());
  // orgApiVersion flags include configured defaults. An explicit/configured old API
  // must retain the normal unsupported-version error rather than being overridden.
  if (requestedApiVersion !== undefined || effective === undefined || effective >= minimumApiVersion) {
    return connection;
  }

  let discovered: string;
  try {
    // useLatestApiVersion() suppresses non-DNS errors and leaves its old default.
    // This strict read is needed only when that default cannot serve this command.
    discovered = await connection.retrieveMaxApiVersion();
    if (versionNumber(discovered) === undefined) throw new Error('Invalid API discovery response.');
  } catch (error) {
    throw discoveryError(error, org.getUsername() ?? 'the selected org');
  }
  return org.getConnection(discovered);
};
