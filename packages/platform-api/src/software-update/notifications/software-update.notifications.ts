// =============================================================================
// Software update notifications (epic #1228, story #1232)
// =============================================================================
//
// Two browser-channel events, raised to the user who started the update once
// the run is final: `software_update.succeeded`, and `software_update.failed`
// (which covers a failure, a cancel and a lost runner). The app registers them
// in its notification manifest: `registerNotifications(SOFTWARE_UPDATE_NOTIFICATIONS)`.
// =============================================================================

import type {
  BrowserNotificationContent,
  BrowserNotificationTemplate,
  NotificationRegistration,
} from '../../notifications/index';
import { SOFTWARE_UPDATE_NOTIFICATION_EVENTS } from '../software-update.constants';
import type { SoftwareUpdateNotificationData } from '../software-update-runs.store';

const PAGE = '/admin/settings/software-update';

/**
 * The browser/push rendering of `software_update.succeeded`.
 *
 * @stability experimental
 */
export const softwareUpdateSucceededBrowserTemplate: BrowserNotificationTemplate = (data: never): BrowserNotificationContent => {
  const d = data as SoftwareUpdateNotificationData;
  const body =
    d.changed === false
      ? 'The update finished and the application was already up to date.'
      : `The application was updated${d.toVersion !== null ? ` to ${d.toVersion}` : ''}${d.toSha !== null ? ` (${d.toSha.slice(0, 7)})` : ''}.`;
  return { title: 'Software update finished', body, link: PAGE };
};

/**
 * The browser/push rendering of `software_update.failed`.
 *
 * @stability experimental
 */
export const softwareUpdateFailedBrowserTemplate: BrowserNotificationTemplate = (data: never): BrowserNotificationContent => {
  const d = data as SoftwareUpdateNotificationData;
  const what = d.status === 'cancelled' ? 'was cancelled' : d.status === 'lost' ? 'lost contact with the update runner' : 'failed';
  const reason = d.errorMessage !== null ? `: ${d.errorMessage}` : '.';
  return { title: 'Software update did not finish', body: `The software update ${what}${reason}`, link: PAGE };
};

/**
 * The slice's notification registrations. Browser channel only.
 *
 * @example
 * ```ts
 * registerNotifications(SOFTWARE_UPDATE_NOTIFICATIONS);
 * ```
 *
 * @stability experimental
 */
export const SOFTWARE_UPDATE_NOTIFICATIONS: readonly NotificationRegistration[] = [
  {
    event: {
      key: SOFTWARE_UPDATE_NOTIFICATION_EVENTS.SUCCEEDED,
      label: 'Software update succeeded',
      description: 'Sent to the administrator who started a software update when it finishes successfully.',
      channels: ['browser'],
      defaultEnabled: true,
    },
    browserTemplate: softwareUpdateSucceededBrowserTemplate,
  },
  {
    event: {
      key: SOFTWARE_UPDATE_NOTIFICATION_EVENTS.FAILED,
      label: 'Software update failed',
      description: 'Sent to the administrator who started a software update when it fails, is cancelled or loses its runner.',
      channels: ['browser'],
      defaultEnabled: true,
    },
    browserTemplate: softwareUpdateFailedBrowserTemplate,
  },
];
