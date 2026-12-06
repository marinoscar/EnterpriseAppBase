import { SoftwareUpdateModule as PlatformSoftwareUpdateModule } from '@marinoscar/platform-api/software-update';

import { JobsModule } from '../jobs/jobs.config';
import { SoftwareUpdateHostModule } from './software-update-host.module';

// =============================================================================
// The reference app's software update slice (epic #1228, story #1232)
// =============================================================================
//
// `/api/admin/software-update`, `software_update.prepare` and
// `software_update.reconcile`, from `@marinoscar/platform-api/software-update`.
// The spool directory and the shared secret come from `UPDATE_SPOOL_DIR` and
// `UPDATE_RUNNER_SECRET` (compose wiring written by the CLI); the CLI name is
// the app's `appctl`.
// =============================================================================

export const softwareUpdateModule = PlatformSoftwareUpdateModule.forRoot({
  imports: [JobsModule, SoftwareUpdateHostModule],
});
