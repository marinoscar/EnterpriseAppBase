// =============================================================================
// Software update errors (epic #1228, story #1232)
// =============================================================================
//
// Every route failure is `{ code, message }` through the platform's exception
// filter, which keeps a payload `code` only when it is registered for that
// status. The codes are registered by `registerSoftwareUpdateErrorCodes()`.
// =============================================================================

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { errorCodeRegistry, registerErrorCode } from '../core/index';
import { SOFTWARE_UPDATE_ERROR_CODES as CODES } from './software-update.constants';

const REGISTERED: ReadonlyArray<{ code: string; status: number; description: string }> = [
  { code: CODES.ACTIVE, status: 409, description: 'A software update is already queued or running.' },
  { code: CODES.VERSION_NOT_NEWER, status: 400, description: 'The requested release version is not above the current one.' },
  { code: CODES.NOT_CONFIGURED, status: 409, description: 'The update spool or its shared secret is not configured for this API.' },
  { code: CODES.RUNNER_NOT_INSTALLED, status: 409, description: 'The host update runner is not installed.' },
  { code: CODES.RUN_NOT_FOUND, status: 404, description: 'The software update run does not exist.' },
  { code: CODES.RUN_FINISHED, status: 409, description: 'The software update run has already finished.' },
];

/**
 * Registers the slice's error codes with the exception filter. Idempotent.
 *
 * @stability experimental
 */
export function registerSoftwareUpdateErrorCodes(): void {
  for (const def of REGISTERED) if (!errorCodeRegistry.has(def.code)) registerErrorCode(def);
}

/** An update is already active; `details.activeRunId` names it. @stability experimental */
export class SoftwareUpdateActiveError extends ConflictException {
  constructor(activeRunId: string | null) {
    super({
      statusCode: 409,
      code: CODES.ACTIVE,
      message: 'A software update is already in progress.',
      ...(activeRunId !== null ? { details: { activeRunId } } : {}),
    });
  }
}

/**
 * The requested release version cannot be used; `details` names the version it
 * must be above and one that works.
 *
 * @stability experimental
 */
export class SoftwareUpdateVersionNotNewerError extends BadRequestException {
  constructor(message: string, floor: string, suggestedVersion: string) {
    super({ statusCode: 400, code: CODES.VERSION_NOT_NEWER, message, details: { floor, suggestedVersion } });
  }
}

/** The spool or secret is missing. @stability experimental */
export class SoftwareUpdateNotConfiguredError extends ConflictException {
  constructor() {
    super({
      statusCode: 409,
      code: CODES.NOT_CONFIGURED,
      message: 'Software update is not configured: the update spool directory or the runner secret is missing in the API environment.',
    });
  }
}

/** The runner is not installed. @stability experimental */
export class SoftwareUpdateRunnerNotInstalledError extends ConflictException {
  constructor(cliName: string) {
    super({
      statusCode: 409,
      code: CODES.RUNNER_NOT_INSTALLED,
      message: `The host update runner is not installed. Run "${cliName} deploy runner install" on the server.`,
    });
  }
}

/** No such run. @stability experimental */
export class SoftwareUpdateRunNotFoundError extends NotFoundException {
  constructor() {
    super({ statusCode: 404, code: CODES.RUN_NOT_FOUND, message: 'Software update run not found' });
  }
}

/** The run is already final. @stability experimental */
export class SoftwareUpdateRunFinishedError extends ConflictException {
  constructor(status: string) {
    super({ statusCode: 409, code: CODES.RUN_FINISHED, message: `The software update run has already finished (${status}).` });
  }
}
