// =============================================================================
// Software update wire DTOs (epic #1228, story #1232)
// =============================================================================
//
// Every body, query and response is the contract's Zod schema wrapped with
// `createZodDto`; the global `ZodValidationPipe` parses requests and the
// OpenAPI document is generated from the same schemas. Only the two shapes the
// contract does not define (`{ runId }` and the run-start answer, and the
// events query) are declared here.
// =============================================================================

import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  EVENTS_PAGE_MAX,
  softwareUpdateCheckRequestSchema,
  softwareUpdateEventsResponseSchema,
  softwareUpdateFormSchema,
  softwareUpdateRunListQuerySchema,
  softwareUpdateRunSchema,
  softwareUpdateStatusSchema,
  startSoftwareUpdateRequestSchema,
  type SoftwareUpdateCheckRequest,
  type SoftwareUpdateRun,
} from '@marinoscar/platform-contract/software-update';

/** `POST /runs` body. @stability experimental */
export class StartSoftwareUpdateDto extends createZodDto(startSoftwareUpdateRequestSchema) {}

/** `POST /check` body; no body at all means the tracked ref. @stability experimental */
export class SoftwareUpdateCheckRequestDto extends createZodDto(
  softwareUpdateCheckRequestSchema.default({}) as unknown as z.ZodType<SoftwareUpdateCheckRequest>,
) {}

/** `GET /runs` query. @stability experimental */
export class SoftwareUpdateRunListQueryDto extends createZodDto(softwareUpdateRunListQuerySchema) {}

/** `GET /runs/:id/events` query schema. @stability experimental */
export const softwareUpdateEventsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(EVENTS_PAGE_MAX).default(100),
});

/** The parsed `GET /runs/:id/events` query. @stability experimental */
export interface SoftwareUpdateEventsQuery {
  /** Return events after this sequence number. */
  after: number;
  /** The most events to return. */
  limit: number;
}

/** `GET /runs/:id/events` query. @stability experimental */
export class SoftwareUpdateEventsQueryDto extends createZodDto(
  softwareUpdateEventsQuerySchema as unknown as z.ZodType<SoftwareUpdateEventsQuery>,
) {}

/** `GET /` response. @stability experimental */
export class SoftwareUpdateStatusDto extends createZodDto(softwareUpdateStatusSchema) {}

/** `GET /form` response. @stability experimental */
export class SoftwareUpdateFormDto extends createZodDto(softwareUpdateFormSchema) {}

/** A run, on the wire. @stability experimental */
export class SoftwareUpdateRunDto extends createZodDto(softwareUpdateRunSchema) {}

/** `GET /runs/:id/events` response. @stability experimental */
export class SoftwareUpdateEventsResponseDto extends createZodDto(softwareUpdateEventsResponseSchema) {}

/** The `POST /check` answer. @stability experimental */
export interface SoftwareUpdateCheckStarted {
  /** The id of the check request; the result appears in `GET /`. */
  runId: string;
}

/** `POST /check` response. @stability experimental */
export class SoftwareUpdateCheckStartedDto extends createZodDto(
  z.object({ runId: z.string().uuid() }) as unknown as z.ZodType<SoftwareUpdateCheckStarted>,
) {}

/** The `POST /runs` answer. @stability experimental */
export interface SoftwareUpdateStarted {
  /** The recorded run. */
  run: SoftwareUpdateRun;
  /** Where to poll. */
  links: {
    /** `GET` the run. */
    self: string;
    /** `GET` its events. */
    events: string;
  };
}

/** `POST /runs` response. @stability experimental */
export class SoftwareUpdateStartedDto extends createZodDto(
  z.object({
    run: softwareUpdateRunSchema,
    links: z.object({ self: z.string(), events: z.string() }),
  }) as unknown as z.ZodType<SoftwareUpdateStarted>,
) {}
