import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { OVERDUE_SOURCE_STATUSES, REMINDER_STATUSES } from '@auth/installation/domain/installation-order';
import { onlineAfterHours } from '@auth/installation/domain/installer-preferences';
import { lagosDate, lagosToday, nextCalendarDay } from '@shared/devices';
import { InstallerAssignmentService, rejectersByOrder } from '../services/installer-assignment.service';
import { InstallerNotifier, assignedNotice } from '../services/installer-notifier.service';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';

const BATCH_SIZE = 100;

/**
 * Gives waiting orders an installer, marks jobs whose Lagos day has passed as
 * overdue, and reminds installers of tomorrow's jobs, and of being online after
 * their hours, once. Every write is conditional on the status it read, so
 * several replicas sweeping at once cannot assign one order twice. The whole
 * queue is read page by page, so orders nobody can take never hide the rest.
 * An order is never offered again to an installer who rejected it.
 */
@Injectable()
export class SweepInstallationOrdersUseCase {
  private readonly logger = new Logger(SweepInstallationOrdersUseCase.name);

  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(InstallerAssignmentService) private readonly assignment: InstallerAssignmentService,
    @Inject(InstallerNotifier) private readonly notifier: InstallerNotifier,
    @Optional() @Inject(PlatformAlertPublisher) private readonly alerts?: PlatformAlertPublisher,
  ) {}

  async run(now: Date = new Date()): Promise<{ assigned: number; overdue: number; reminded: number }> {
    const assigned = await this.assignWaiting(now);
    const overdue = await this.flagOverdue(now);
    const reminded = await this.remind(now);
    await this.remindStillOnline(now);
    if (assigned > 0 || overdue > 0 || reminded > 0) {
      this.logger.log(`installation_sweep:assigned=${assigned}:overdue=${overdue}:reminded=${reminded}`);
    }
    return { assigned, overdue, reminded };
  }

  /** Jobs past their day that nobody started: the installer is told, and so are the platform admins. */
  private async flagOverdue(now: Date): Promise<number> {
    const moved = await this.orders.markOverdue(OVERDUE_SOURCE_STATUSES, lagosToday(now), now);
    for (const order of moved) {
      await this.notifier.notify({ type: 'job_overdue', order, stamp: 'overdue' }, now);
      await this.alerts?.raise({
        alertType: 'installation_issues',
        severity: 'high',
        subject: `Installation ${order.orderNumber} is overdue`,
        body: `${order.orderNumber} was booked for ${order.scheduledDate.toISOString().slice(0, 10)} and was not started. Reschedule it or follow up with the installer.`,
        context: { orderId: order.id, orderNumber: order.orderNumber, installerId: order.installerId, tenantId: order.tenantId },
      });
    }
    return moved.length;
  }

  /** The stamp is written before the notice, so replicas sweeping together remind once. */
  private async remind(now: Date): Promise<number> {
    const due = await this.orders.claimReminders(REMINDER_STATUSES, nextCalendarDay(lagosToday(now)), now);
    for (const order of due) {
      await this.notifier.notify({ type: 'job_reminder', order, stamp: (order.reminderSentAt ?? now).toISOString() }, now);
    }
    return due.length;
  }

  /** Changes nothing: going offline is the installer's own action. The notice's key keeps it to one a day. */
  private async remindStillOnline(now: Date): Promise<void> {
    for (const installer of await this.assignment.candidates()) {
      if (onlineAfterHours(installer, now)) await this.notifier.remindStillOnline(installer, lagosDate(now), now);
    }
  }

  private async assignWaiting(now: Date): Promise<number> {
    let page = await this.orders.findUnassigned(BATCH_SIZE);
    if (page.length === 0) return 0;

    const assign = await this.assignment.assigner();
    const today = lagosToday(now);
    let assigned = 0;
    while (page.length > 0) {
      const rejecters = rejectersByOrder(await this.orders.findOfferRejections(page.map((order) => order.id)));
      for (const order of page) {
        if (order.scheduledDate < today) continue;
        const assignment = await assign(order, now, rejecters.get(order.id));
        if (!assignment) continue;
        assigned += 1;
        await this.notifier.notify(assignedNotice(assignment.order, now), now);
      }
      page = page.length < BATCH_SIZE ? [] : await this.orders.findUnassigned(BATCH_SIZE, last(page));
    }
    return assigned;
  }
}

function last(page: StoredInstallationOrder[]): StoredInstallationOrder {
  return page[page.length - 1];
}
