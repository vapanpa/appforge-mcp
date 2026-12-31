import { ascCallTool } from './api/call.js';
import { ascDescribeTool } from './api/describe.js';
import { ascSearchTool } from './api/search.js';
import { ascUploadTool } from './api/upload.js';
import type { Tool } from './core/tool.js';
import { iconTools } from './icons/tools.js';
import { accountTools } from './jobs/accounts.js';
import { buildTools } from './jobs/builds.js';
import { iconInstallTools } from './jobs/icon-install.js';
import { listingTools } from './jobs/listing.js';
import { profileTools } from './jobs/profile.js';
import { releaseTools } from './jobs/release.js';
import { reviewTools } from './jobs/review.js';
import { screenshotTools } from './jobs/screenshots.js';
import { reportTools } from './jobs/reports.js';
import { shipTools } from './jobs/ship.js';
import { submitItemsTools } from './jobs/submit-items.js';
import { testflightTools } from './jobs/testflight.js';

/** Every tool the server offers. */
export const allTools: Tool[] = [
  ...shipTools,
  ...releaseTools,
  ...reviewTools,
  ...submitItemsTools,
  ...testflightTools,
  ...listingTools,
  ...screenshotTools,
  ...buildTools,
  ...reportTools,
  ...profileTools,
  ...accountTools,
  ...iconTools,
  ...iconInstallTools,
  ascSearchTool,
  ascDescribeTool,
  ascCallTool,
  ascUploadTool,
];
