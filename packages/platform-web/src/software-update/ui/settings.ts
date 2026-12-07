// The software update slice's admin registry card (epic #1228, story #1233).
// DATA, not a new registry: the app declares every card in its own
// `ADMIN_SECTIONS` and spreads this one where it belongs (Operations). No page
// component is referenced here, so importing the card never pulls the page
// into the app's main chunk.
//
// `software_update:read` is the exact string every read route of the packaged
// `/api/admin/software-update` controller enforces
// (`SOFTWARE_UPDATE_PERMISSIONS` of `@marinoscar/platform-api/software-update`);
// writes (`software_update:write`: check, start, cancel) are gated inside the
// page. No `feature`.

import SystemUpdateAltOutlinedIcon from '@mui/icons-material/SystemUpdateAltOutlined';

import type { PlatformSettingsPage } from '../../core/index.js';
import { SOFTWARE_UPDATE_PAGE_DESCRIPTION, SOFTWARE_UPDATE_PAGE_PATH, SOFTWARE_UPDATE_PAGE_TITLE } from './copy.js';

/**
 * The software update registry card: the `PlatformSettingsPage` card shape
 * plus its icon, structurally a `SettingsCardDef` of the reference app.
 *
 * @stability experimental
 */
export type SoftwareUpdateSettingsCard = PlatformSettingsPage<never>['card'] & {
  /** The card and rail icon (an MUI SvgIcon). */
  Icon: PlatformSettingsPage['Icon'];
};

/**
 * The software update admin card, by the admin section it belongs to:
 *
 * - `operations`: `Software update` (`/admin/settings/software-update`,
 *   `software_update:read`). Route it to `<SoftwareUpdatePage />`.
 *
 * @example
 * ```tsx
 * // apps/web/src/config/adminSections.tsx, the Operations section (appended)
 * cards: [...webhooksAdminSections.operations, ...softwareUpdateAdminSections.operations],
 * ```
 *
 * @extensionPoint component
 * @stability experimental
 */
export const softwareUpdateAdminSections: {
  /** The Operations section's card. */
  readonly operations: readonly SoftwareUpdateSettingsCard[];
} = Object.freeze({
  operations: Object.freeze([
    {
      title: SOFTWARE_UPDATE_PAGE_TITLE,
      description: SOFTWARE_UPDATE_PAGE_DESCRIPTION,
      Icon: SystemUpdateAltOutlinedIcon,
      path: SOFTWARE_UPDATE_PAGE_PATH,
      permission: 'software_update:read',
    },
  ]),
});
