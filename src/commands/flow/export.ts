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

import { link, lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Messages } from '@salesforce/core';
import { FlowExportService, type FlowExport } from '@salesforce/flow-node';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { readError, terminalText } from '../../flowRead.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.export');

export type FlowExportResult = {
  flow: string;
  versionNumber: number;
  versionStatus: 'Active' | 'Inactive';
  file: string;
  overwritten: boolean;
};

// Stage in the destination filesystem. Linking is an atomic create-if-absent,
// so a concurrent writer cannot be overwritten without --overwrite.
const save = async (
  directory: string,
  data: FlowExport,
  overwrite: boolean,
  warn: (message: string) => void
): Promise<FlowExportResult> => {
  const { flow, versionNumber, versionStatus, xml } = data;
  const file = join(directory, flow + '.flow-meta.xml');
  let staging: string | undefined;
  let overwritten = false;
  try {
    await mkdir(directory, { recursive: true });
    staging = await mkdtemp(join(directory, '.sf-flow-'));
    const temp = join(staging, 'source');
    await writeFile(temp, xml, { flag: 'wx', mode: 0o600 });
    try {
      await link(temp, file);
    } catch (error) {
      if (!overwrite || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Refuse to replace a directory, device, or symbolic link.
      if (!(await lstat(file)).isFile()) throw error;
      await rename(temp, file);
      overwritten = true;
    }
  } catch (error) {
    if (staging && !overwrite && (error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw messages.createError('error.exists', [terminalText(file)]);
    }
    throw messages.createError('error.write', [terminalText(directory)]);
  } finally {
    if (staging) {
      const tempDir = staging;
      await rm(tempDir, { recursive: true, force: true }).catch(() => {
        warn(messages.getMessage('warning.cleanup', [terminalText(tempDir)]));
      });
    }
  }
  return { flow, versionNumber, versionStatus, file, overwritten };
};

export default class Export extends SfCommand<FlowExportResult> {
  public static readonly summary = messages.getMessage('summary');
  public static readonly description = messages.getMessage('description');
  public static readonly examples = messages.getMessages('examples');
  public static readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    flow: Flags.string({ required: true, summary: messages.getMessage('flags.flow.summary') }),
    // The default depends on the org's active version at invocation time.
    // eslint-disable-next-line sf-plugin/flag-min-max-default
    'version-number': Flags.integer({
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
      summary: messages.getMessage('flags.version-number.summary'),
    }),
    'output-dir': Flags.directory({
      char: 'd',
      default: '.',
      summary: messages.getMessage('flags.output-dir.summary'),
    }),
    overwrite: Flags.boolean({ summary: messages.getMessage('flags.overwrite.summary') }),
  };

  public async run(): Promise<FlowExportResult> {
    const { flags } = await this.parse(Export);
    const org = flags['target-org'];
    const service = new FlowExportService(org.getConnection(flags['api-version']));
    const data = await service.retrieve(flags.flow, flags['version-number']).catch((error: unknown) => {
      throw readError(error);
    });
    const result = await save(flags['output-dir'], data, flags.overwrite, (warning) => this.warn(warning));
    if (!this.jsonEnabled()) {
      const key =
        flags['version-number'] !== undefined ? 'explicit' : data.versionStatus === 'Active' ? 'active' : 'latest';
      this.log(
        messages.getMessage(key, [
          terminalText(result.flow),
          result.versionNumber,
          terminalText(org.getUsername() ?? org.getOrgId()),
          terminalText(result.file),
        ])
      );
    }
    return result;
  }
}
