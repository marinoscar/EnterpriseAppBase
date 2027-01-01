import { Module, type DynamicModule, type Provider, type Type } from '@nestjs/common';

import { SoftwareUpdatePrepareHandler } from './handlers/software-update-prepare.handler';
import { SoftwareUpdateReconcileHandler } from './handlers/software-update-reconcile.handler';
import { resolveSoftwareUpdateModuleOptions, type SoftwareUpdateModuleOptions } from './options';
import { SOFTWARE_UPDATE_OPTIONS } from './software-update.constants';
import { SoftwareUpdateController } from './software-update.controller';
import { registerSoftwareUpdateErrorCodes } from './software-update.errors';
import { SoftwareUpdateService } from './software-update.service';
import { SoftwareUpdateReconciler } from './software-update-reconciler.service';
import { SoftwareUpdateRunStore } from './software-update-runs.store';
import { SoftwareUpdateSpool } from './software-update-spool.service';
import { SoftwareUpdateReconcileTask } from './tasks/software-update-reconcile.task';

/**
 * The software update slice: the admin routes under
 * `/api/admin/software-update`, the signed spool requests a host runner
 * executes, the reconciler that follows the runner's progress, and the two job
 * types `software_update.prepare` and `software_update.reconcile`.
 *
 * @stability experimental
 */
@Module({})
export class SoftwareUpdateModule {
  /**
   * The slice for one app. Requires the core `PlatformHostModule`
   * (`PLATFORM_PRISMA`, `AUDIT_SINK`), the global notifications module, the
   * jobs module (in `imports`, with the module binding the optional
   * `SOFTWARE_UPDATE_BACKUP` port), the composed `software-update` fragment, and
   * `registerNotifications(SOFTWARE_UPDATE_NOTIFICATIONS)` in the app's
   * notification manifest.
   *
   * @param options - see {@link SoftwareUpdateModuleOptions}.
   * @returns the dynamic module. It exports the service and the reconciler.
   *
   * @example
   * ```ts
   * export const softwareUpdateModule = SoftwareUpdateModule.forRoot({ cliName: 'myappctl', imports: [JobsModule, SoftwareUpdateHostModule] });
   * ```
   *
   * @extensionPoint option
   * @stability experimental
   */
  static forRoot(options: SoftwareUpdateModuleOptions = {}): DynamicModule {
    const resolved = resolveSoftwareUpdateModuleOptions(options);
    registerSoftwareUpdateErrorCodes();
    const tasks: Type<unknown>[] = resolved.reconcileTask ? [SoftwareUpdateReconcileTask] : [];
    const providers: Provider[] = [
      { provide: SOFTWARE_UPDATE_OPTIONS, useValue: resolved },
      SoftwareUpdateSpool,
      SoftwareUpdateRunStore,
      SoftwareUpdateReconciler,
      SoftwareUpdateService,
      SoftwareUpdatePrepareHandler,
      SoftwareUpdateReconcileHandler,
      ...tasks,
    ];
    return {
      module: SoftwareUpdateModule,
      imports: [...resolved.imports],
      controllers: [SoftwareUpdateController],
      providers,
      exports: [SOFTWARE_UPDATE_OPTIONS, SoftwareUpdateService, SoftwareUpdateReconciler],
    };
  }
}
