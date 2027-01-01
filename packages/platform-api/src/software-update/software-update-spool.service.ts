// =============================================================================
// The configured spool, as an injectable (epic #1228, story #1232)
// =============================================================================

import { Inject, Injectable } from '@nestjs/common';

import { SOFTWARE_UPDATE_OPTIONS, MIN_RUNNER_SECRET_LENGTH } from './software-update.constants';
import type { ResolvedSoftwareUpdateModuleOptions } from './options';
import { spoolExists, spoolLayout, type SpoolLayout } from './spool';

/**
 * Where the spool is and whether the API can use it.
 *
 * @stability experimental
 */
@Injectable()
export class SoftwareUpdateSpool {
  constructor(@Inject(SOFTWARE_UPDATE_OPTIONS) private readonly options: ResolvedSoftwareUpdateModuleOptions) {}

  /** The layout, or `undefined` when no spool directory is configured and present. */
  layout(): SpoolLayout | undefined {
    const dir = this.options.spoolDir;
    return dir !== undefined && spoolExists(dir) ? spoolLayout(dir) : undefined;
  }

  /** The shared secret, or `undefined` when it is missing or too short. */
  secret(): string | undefined {
    const secret = this.options.runnerSecret();
    return secret !== undefined && secret.length >= MIN_RUNNER_SECRET_LENGTH ? secret : undefined;
  }

  /** Spool directory present and secret long enough. */
  configured(): boolean {
    return this.layout() !== undefined && this.secret() !== undefined;
  }

  /** The CLI name for hints. */
  cliName(): string {
    return this.options.cliName;
  }
}
