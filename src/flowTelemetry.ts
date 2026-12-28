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

import childProcess from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SfConfigProperties, type Org } from '@salesforce/core';
import { toBoolean } from '@salesforce/kit';
import type { SfCommand } from '@salesforce/sf-plugins-core';

const authoring = 'aJCEE0000000Gft4AE';
const debuggingAndTesting = 'aJCEE0000000mBf4AI';
// Use Authoring until Flow Version Management has its own feature record.
const versionManagement = authoring;

// The CLI's package-level O11y switch would also publish every command under a single ID.
const features = new Map([
  ['flow:run:test', debuggingAndTesting],
  ['flow:get:test', debuggingAndTesting],
  ['flow:version:list', versionManagement],
  ['flow:version:delete', versionManagement],
  ['flow:version:prune', versionManagement],
  ['flow:version:job:report', versionManagement],
  ['flow:dependencies', authoring],
  ['flow:get:log', authoring],
]);

export type FlowUsage = { commandId: string; productFeatureId: string; username: string };

export function recordFlowCommand(
  command: Pick<SfCommand<unknown>, 'id' | 'config' | 'configAggregator'>,
  org: Org
): void {
  try {
    const commandId = command.id;
    if (!commandId || !command.config.plugins.has('@salesforce/plugin-telemetry')) return;
    const productFeatureId = features.get(commandId);
    if (!productFeatureId || toBoolean(process.env.SF_TELEMETRY_DEBUG)) return;
    if (toBoolean(command.configAggregator.getPropertyValue(SfConfigProperties.DISABLE_TELEMETRY))) return;

    // Buffer the local org lookup key on stdin so it stays out of argv and survives a slow worker startup.
    const username = org.getUsername();
    if (!username) return;
    const worker = fileURLToPath(new URL('./uploadFlowUsage.js', import.meta.url));
    const uploader = childProcess.spawn(process.execPath, [worker], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    uploader.on('error', () => undefined);
    uploader.stdin.on('error', () => undefined);
    uploader.stdin.end(JSON.stringify({ commandId, productFeatureId, username } satisfies FlowUsage));
    uploader.unref();
  } catch {
    // A telemetry failure must never affect the command or its exit code.
  }
}
