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

import { json } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { Org } from '@salesforce/core';
import { O11yService } from '@salesforce/o11y-reporter';
// @ts-expect-error o11y_schema exports the PDP schema without TypeScript declarations.
import { pdpEventSchema } from 'o11y_schema/sf_pdp';
import type { FlowUsage } from './flowTelemetry.js';

const project = 'salesforce-cli';
const endpoint = 'https://794testsite.my.site.com/byolwr/webruntime/log/metrics';

export async function uploadFlowUsage({ commandId, productFeatureId, username }: FlowUsage): Promise<void> {
  const org = await Org.create({ aliasOrUsername: username });
  const reporter = O11yService.getInstance(project);
  await reporter.initialize(project, endpoint, () => Promise.resolve(org.getConnection()));
  reporter.logEventWithSchema(
    {
      eventName: 'salesforceCli.executed',
      componentId: `@salesforce/plugin-flow.${commandId}`,
      productFeatureId,
      contextName: 'orgId::devhubId',
      contextValue: `${org.getOrgId()}::`,
    },
    pdpEventSchema
  );
  await reporter.forceFlush();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void json(process.stdin)
    .then((usage) => uploadFlowUsage(usage as FlowUsage))
    .catch(() => undefined);
}
