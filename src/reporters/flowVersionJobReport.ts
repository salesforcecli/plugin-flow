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
import { Messages } from '@salesforce/core';
import type { FlowVersionPruneJobStatus } from '@salesforce/flow-node';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-flow', 'flow.version.job.report');

export type FlowVersionJobVersionResult = {
  flowApiName: string | null;
  versionId: string;
  outcome: 'DELETED' | 'BLOCKED' | 'FAILED' | 'NOT ASSESSED';
  reason: string | null;
};

export type ParsedFlowVersionJobResult = {
  truncated: boolean;
  versions: FlowVersionJobVersionResult[];
  warnings: string[];
  notes: string[];
};

export type FlowVersionJobReport = {
  jobId: string;
  status: FlowVersionPruneJobStatus;
  targetOrg: string;
  apiVersion: string;
};

const versionIdPattern = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
const pruneVersionLine = new RegExp(`^(\\S+) (${versionIdPattern}) (NOT ASSESSED|DELETED|BLOCKED|FAILED)(?: (.*))?$`);
const deleteVersionLine = new RegExp(
  `^(DELETE) (${versionIdPattern}(?:,${versionIdPattern})*) (DELETED|BLOCKED|FAILED)(?: (.*))?$`
);
const bulkDeleteLine = new RegExp(`^BULK_DELETE (${versionIdPattern})(?: (.*))?$`);
const selectionWarning = 'PRUNE selection stopped before every version was read';
const selectionLimitWarning = 'PRUNE stopped after 500 versions; run the job again for the rest';
const noVersions = 'PRUNE selected no versions';
const truncationMarker = 'result truncated';
const text = (value: string): string => stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
const reasonText = (value: string | undefined): string | null => (value?.trim() ? value : null);

const parseVersionLine = (line: string): FlowVersionJobVersionResult[] | undefined => {
  if (line.startsWith('BULK_DELETE ')) {
    const match = bulkDeleteLine.exec(line);
    if (!match) return undefined;
    return [
      {
        flowApiName: null,
        versionId: match[1],
        outcome: 'FAILED',
        reason: reasonText(match[2]?.replace(/^(?:FAILED|BLOCKED|DELETED|ERROR)(?: |$)/, '')),
      },
    ];
  }
  const match = (line.startsWith('DELETE ') ? deleteVersionLine : pruneVersionLine).exec(line);
  if (!match) return undefined;
  const [, source, versionIds, outcome, reason] = match;
  const versionIdsList = versionIds.split(',');
  if (versionIdsList.length > 1 && outcome !== 'FAILED') return undefined;
  return versionIdsList.map((versionId) => ({
    flowApiName: source === 'DELETE' ? null : source,
    versionId,
    outcome: outcome as FlowVersionJobVersionResult['outcome'],
    reason: reasonText(reason),
  }));
};

/** Parse only explicit Core facts. Job completion never supplies a missing version outcome. */
export const parseFlowVersionJobResult = (
  result: string | null,
  status?: FlowVersionPruneJobStatus
): ParsedFlowVersionJobResult => {
  const parsed: ParsedFlowVersionJobResult = { truncated: false, versions: [], warnings: [], notes: [] };
  if (status === 'Scheduled' || status === 'Running') return parsed;
  const lines = (result ?? '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0 && (status === 'Complete' || status === 'Error'))
    parsed.notes.push(messages.getMessage('noVersionLines'));
  parsed.truncated = lines.at(-1) === truncationMarker;
  for (const line of lines) {
    if (line === selectionWarning || line === selectionLimitWarning || line === truncationMarker) {
      parsed.warnings.push(line);
      continue;
    }
    if (line === noVersions) {
      parsed.notes.push(line);
      continue;
    }
    const versions = parseVersionLine(line);
    if (!versions) {
      // Core can truncate within a line. Keep that text visible without fabricating a version result.
      parsed.warnings.push(messages.getMessage('unrecognizedResultLine', [line]));
      continue;
    }
    parsed.versions.push(...versions);
  }
  return parsed;
};

/** Completion describes the job, not the outcome of any selected version. */
export const formatFlowVersionJobReport = (report: FlowVersionJobReport): string => {
  const lines = [
    messages.getMessage('title'),
    messages.getMessage('job', [text(report.jobId)]),
    messages.getMessage('status', [report.status]),
    messages.getMessage('target', [text(report.targetOrg), text(report.apiVersion)]),
  ];
  return `\n${lines.join('\n')}\n`;
};
