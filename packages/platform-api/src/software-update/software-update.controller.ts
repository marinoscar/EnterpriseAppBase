// =============================================================================
// /api/admin/software-update (epic #1228, story #1232)
// =============================================================================
//
// Eight routes, system `admin` role plus `software_update:read` or `:write`:
//
//   GET  /                         status: runner, deployed revision, check, active run
//   GET  /form                     the update form's defaults, options and steps
//   GET  /runs                     runs, newest first
//   POST /check                    202 { runId }: asks the runner to check for updates
//   POST /runs                     202 { run, links }: starts an update
//   GET  /runs/:id                 one run, reconciled first
//   GET  /runs/:id/events          the runner's events after a cursor
//   POST /runs/:id/cancel          cancels a run
//
// MOUNTED UNDER `admin/` and open to a personal access token with the right
// permission, so an API client can start an update and poll it. Every GET
// (and the cancel) is `@AllowDuringMaintenance()`: an update commonly runs
// with maintenance mode on, and its progress must stay readable.
//
// Every literal route is declared above every parameterised one.
// =============================================================================

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';

import { AllowDuringMaintenance, ApiDataResponse, ErrorDto } from '../core/index';
import { Auth, AuthCredential, CurrentUser, type AuthCredentialInfo } from '../identity/index';
import {
  SoftwareUpdateCheckRequestDto,
  SoftwareUpdateCheckStartedDto,
  SoftwareUpdateEventsQueryDto,
  SoftwareUpdateEventsResponseDto,
  SoftwareUpdateFormDto,
  SoftwareUpdateRunDto,
  SoftwareUpdateRunListQueryDto,
  SoftwareUpdateStartedDto,
  type SoftwareUpdateStarted,
  SoftwareUpdateStatusDto,
  StartSoftwareUpdateDto,
} from './dto/software-update.dto';
import { PERMISSIONS, ROLES } from './software-update.constants';
import { SoftwareUpdateService, type SoftwareUpdateActor } from './software-update.service';

const RUN_ID = { name: 'id', type: String, format: 'uuid' } as const;
const CONFLICT = { status: 409, description: 'NOT_CONFIGURED, RUNNER_NOT_INSTALLED or SOFTWARE_UPDATE_ACTIVE (`details.activeRunId`)', type: ErrorDto } as const;

function actorOf(userId: string, credential: AuthCredentialInfo | null): SoftwareUpdateActor {
  const credentialKind = credential?.kind === 'pat' ? 'pat' : credential?.kind === 'oauth' ? 'oauth' : 'session';
  return { userId, credentialKind };
}

/**
 * The `/api/admin/software-update` routes.
 *
 * @stability experimental
 */
@ApiTags('Software Update')
@Controller('admin/software-update')
export class SoftwareUpdateController {
  constructor(private readonly updates: SoftwareUpdateService) {}

  /** `GET /`: the page header. */
  @Get()
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_READ] })
  @ApiOperation({
    summary: 'Software update status (Admin)',
    description:
      'The deployed version, commit and ref; whether the host update runner is installed; the latest check; the active run (reconciled first); whether a pre-update backup can be taken; and whether this API is configured for updates at all.',
  })
  @ApiDataResponse(SoftwareUpdateStatusDto, { description: 'The status' })
  getStatus() {
    return this.updates.getStatus();
  }

  /** `GET /form`: defaults for the update form. */
  @Get('form')
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_READ] })
  @ApiOperation({
    summary: 'The update form (Admin)',
    description: 'Defaults (ref, suggested version, whether to back up first), the options the web may set and the ordered update steps.',
  })
  @ApiDataResponse(SoftwareUpdateFormDto, { description: 'The form' })
  getForm() {
    return this.updates.getForm();
  }

  /** `GET /runs`: history. */
  @Get('runs')
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_READ] })
  @ApiOperation({ summary: 'List update runs (Admin)', description: 'Newest first, paginated. Active runs are reconciled with the host runner first.' })
  @ApiDataResponse(SoftwareUpdateRunDto, { pagination: 'flat', description: 'Paginated runs' })
  listRuns(@Query() query: SoftwareUpdateRunListQueryDto) {
    return this.updates.listRuns(query);
  }

  /** `POST /check`: ask the runner to check for updates. */
  @Post('check')
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Check for updates (Admin)',
    description:
      'Writes a signed `check` request for the host runner (git fetch, commits behind, latest tags, the version a new release must be above). The body is optional: `ref` checks a ref other than the deployed one. Returns at once; read the result from `lastCheck` of `GET /`.',
  })
  @ApiBody({ type: SoftwareUpdateCheckRequestDto, required: false })
  @ApiDataResponse(SoftwareUpdateCheckStartedDto, { status: 202, description: 'The check was requested' })
  @ApiResponse({ status: 400, description: 'A bad ref or an unknown key', type: ErrorDto })
  @ApiResponse(CONFLICT)
  startCheck(
    @Body() body: SoftwareUpdateCheckRequestDto,
    @CurrentUser('id') userId: string,
    @AuthCredential() credential: AuthCredentialInfo | null,
  ) {
    return this.updates.startCheck(actorOf(userId, credential), body);
  }

  /** `POST /runs`: start an update. */
  @Post('runs')
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a software update (Admin)',
    description:
      'Requires `confirmation: "UPDATE"`. Records a run and queues its preparation (optional backup, then a signed request to the host runner). Returns at once with the run and the links to poll; the update itself runs on the host and replaces the API container partway through, so poll `links.self` and `links.events`. `400` for a wrong confirmation, a bad ref or version, or `SOFTWARE_UPDATE_VERSION_NOT_NEWER` when `appVersion` is not above the deployed version and the one the latest check of that ref found (`details.floor`, `details.suggestedVersion`); `409` `SOFTWARE_UPDATE_ACTIVE`, `RUNNER_NOT_INSTALLED` or `NOT_CONFIGURED`.',
  })
  @ApiDataResponse(SoftwareUpdateStartedDto, { status: 202, description: 'The run was accepted' })
  @ApiResponse({ status: 400, description: 'Wrong confirmation, bad ref or version, both appVersion and noVersionBump, or SOFTWARE_UPDATE_VERSION_NOT_NEWER', type: ErrorDto })
  @ApiResponse(CONFLICT)
  async startRun(
    @Body() body: StartSoftwareUpdateDto,
    @CurrentUser('id') userId: string,
    @AuthCredential() credential: AuthCredentialInfo | null,
  ) {
    const run = await this.updates.startRun(body, actorOf(userId, credential));
    const self = `/api/admin/software-update/runs/${run.id}`;
    const started: SoftwareUpdateStarted = { run, links: { self, events: `${self}/events` } };
    return started;
  }

  /** `GET /runs/:id/events`. Declared above `GET /runs/:id`. */
  @Get('runs/:id/events')
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_READ] })
  @ApiOperation({
    summary: 'Events of an update run (Admin)',
    description: 'The runner\'s events with `seq` greater than `after`, at most `limit` (max 500). Poll with `after = nextAfter` until `done`.',
  })
  @ApiParam(RUN_ID)
  @ApiDataResponse(SoftwareUpdateEventsResponseDto, { description: 'The events' })
  @ApiResponse({ status: 404, description: 'No such run', type: ErrorDto })
  getEvents(@Param('id', ParseUUIDPipe) id: string, @Query() query: SoftwareUpdateEventsQueryDto) {
    return this.updates.getEvents(id, query.after, query.limit);
  }

  /** `POST /runs/:id/cancel`. */
  @Post('runs/:id/cancel')
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_WRITE] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel an update run (Admin)',
    description:
      'Before hand-off the run is cancelled at once. After hand-off the runner is asked to abort: the run stays `running` until the runner reports `cancelled`. `409` when the run has already finished.',
  })
  @ApiParam(RUN_ID)
  @ApiDataResponse(SoftwareUpdateRunDto, { description: 'The run' })
  @ApiResponse({ status: 404, description: 'No such run', type: ErrorDto })
  @ApiResponse({ status: 409, description: 'The run has already finished', type: ErrorDto })
  cancelRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
    @AuthCredential() credential: AuthCredentialInfo | null,
  ) {
    return this.updates.cancelRun(id, actorOf(userId, credential));
  }

  /** `GET /runs/:id`. */
  @Get('runs/:id')
  @AllowDuringMaintenance()
  @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SOFTWARE_UPDATE_READ] })
  @ApiOperation({ summary: 'Get an update run (Admin)', description: 'The run, reconciled with the host runner first.' })
  @ApiParam(RUN_ID)
  @ApiDataResponse(SoftwareUpdateRunDto, { description: 'The run' })
  @ApiResponse({ status: 404, description: 'No such run', type: ErrorDto })
  getRun(@Param('id', ParseUUIDPipe) id: string) {
    return this.updates.getRun(id);
  }
}
