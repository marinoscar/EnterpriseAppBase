// `@marinoscar/platform-web/software-update/ui`: the
// `/admin/settings/software-update` page, its update wizard and run view, and
// the admin registry entry as data (epic #1228, story #1233). The page is the
// default and a named export, so the app keeps
// `lazy(() => import('@marinoscar/platform-web/software-update/ui'))` and the
// page stays in a chunk of its own. Built on `/software-update/headless`.
// Documented in ../README.md. Explicit named exports only.

export { default, SoftwareUpdatePage } from './SoftwareUpdatePage.js';
/** @stability experimental */
export type { SoftwareUpdatePageProps, SoftwareUpdatePageSlots } from './SoftwareUpdatePage.js';
export { SoftwareUpdateRunView } from './SoftwareUpdateRunView.js';
/** @stability experimental */
export type { SoftwareUpdateRunViewProps } from './SoftwareUpdateRunView.js';
export { SoftwareUpdateWizard } from './SoftwareUpdateWizard.js';
/** @stability experimental */
export type { SoftwareUpdateVersionCheckInput, SoftwareUpdateWizardInitial, SoftwareUpdateWizardProps } from './SoftwareUpdateWizard.js';
export { softwareUpdateAdminSections } from './settings.js';
/** @stability experimental */
export type { SoftwareUpdateSettingsCard } from './settings.js';
export { SOFTWARE_UPDATE_PAGE_DESCRIPTION, SOFTWARE_UPDATE_PAGE_PATH, SOFTWARE_UPDATE_PAGE_TITLE } from './copy.js';
